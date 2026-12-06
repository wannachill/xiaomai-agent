#!/usr/bin/env node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DB = join(ROOT, 'mock/db')
const SPEC = join(ROOT, 'spec/tools.json')
const TIME_FIELDS = new Set(['createdAt', 'happenedAt', 'measuredAt', 'deletedAt'])

function readContracts(specPath) {
  const spec = JSON.parse(readFileSync(specPath, 'utf8'))
  return spec.tools.filter(tool => tool.name.startsWith('register_')).map(tool => {
    const base = tool.name.slice('register_'.length)
    const collection = base === 'growth' || base === 'diary' ? base : base + 's'
    const properties = tool.parameters.properties || {}
    return { collection, required: tool.parameters.required || [], properties }
  })
}

function isIso8(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?\+08:00$/.test(value)) return false
  return Number.isFinite(Date.parse(value))
}

function validateDb(dbDir, specPath = SPEC) {
  const errors = []
  const warnings = []
  const contracts = readContracts(specPath)
  for (const contract of contracts) {
    const file = join(dbDir, contract.collection + '.json')
    let data
    try { data = JSON.parse(readFileSync(file, 'utf8')) }
    catch (error) { errors.push(contract.collection + '.json: JSON 读取失败: ' + error.message); continue }
    if (!data || typeof data !== 'object' || !Array.isArray(data.records)) {
      errors.push(contract.collection + '.json: records 必须是数组'); continue
    }
    if (data.collection !== contract.collection) errors.push(contract.collection + '.json: collection 应为 ' + contract.collection)
    if (data.records.length === 0) warnings.push(contract.collection + '.json: records 为空')
    const dates = new Map()
    data.records.forEach((record, index) => {
      const label = contract.collection + '.json records[' + index + ']'
      if (!record || typeof record !== 'object' || Array.isArray(record)) { errors.push(label + ': 必须是对象'); return }
      for (const field of contract.required) {
        if (!Object.hasOwn(record, field) || record[field] === undefined || record[field] === null) {
          errors.push(label + ': 缺少必填字段 ' + field)
        }
      }
      for (const [field, schema] of Object.entries(contract.properties)) {
        if (!Object.hasOwn(record, field)) continue
        const value = record[field]
        const actualType = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
        if (schema.type && actualType !== schema.type) {
          errors.push(label + ': ' + field + ' 类型应为 ' + schema.type + '，实际为 ' + actualType)
          continue
        }
        if (schema.enum && !schema.enum.includes(value)) errors.push(label + ': ' + field + ' 不在 spec enum 中: ' + JSON.stringify(value))
        if (schema.type === 'array' && schema.items?.type) {
          value.forEach((item, itemIndex) => {
            if (typeof item !== schema.items.type) errors.push(label + ': ' + field + '[' + itemIndex + '] 类型应为 ' + schema.items.type)
          })
        }
      }
      for (const field of TIME_FIELDS) {
        if (!Object.hasOwn(record, field)) continue
        if (!isIso8(record[field])) errors.push(label + ': ' + field + ' 必须是有效的 +08:00 ISO 8601 时间')
      }
      const occurred = record.happenedAt ?? record.measuredAt
      if (typeof occurred === 'string' && Number.isFinite(Date.parse(occurred))) {
        const day = occurred.slice(0, 10)
        dates.set(day, (dates.get(day) || 0) + 1)
      }
    })
    for (const [day, count] of dates) if (count > 30) warnings.push(contract.collection + '.json: ' + day + ' 有 ' + count + ' 条记录，可能混入跑测数据')
  }
  return { errors, warnings }
}

function sampleValue(field, schema) {
  if (TIME_FIELDS.has(field)) return '2026-12-06T12:00:00+08:00'
  if (schema.enum) return schema.enum[0]
  if (schema.type === 'number') return 1
  if (schema.type === 'array') return []
  if (schema.type === 'object') return {}
  if (schema.type === 'boolean') return false
  return 'sample'
}

function runSelfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'xiaomai-db-lint-'))
  try {
    mkdirSync(dir, { recursive: true })
    const contracts = readContracts(SPEC)
    for (const contract of contracts) {
      const record = Object.fromEntries(contract.required.map(field => [field, sampleValue(field, contract.properties[field] || {})]))
      for (const field of ['createdAt', 'id']) record[field] = field === 'createdAt' ? '2026-12-06T12:00:00+08:00' : 'sample-id'
      for (const [field, schema] of Object.entries(contract.properties)) {
        if (record[field] === undefined && schema.default !== undefined) record[field] = schema.default
      }
      writeFileSync(join(dir, contract.collection + '.json'), JSON.stringify({ schemaVersion: 1, collection: contract.collection, records: [record] }))
    }
    const feedings = JSON.parse(readFileSync(join(dir, 'feedings.json'), 'utf8'))
    feedings.records.push({ ...feedings.records[0], amountMl: '90', createdAt: '2026-12-06T04:00:00Z', kind: '__invalid_enum__' })
    writeFileSync(join(dir, 'feedings.json'), JSON.stringify(feedings))
    const result = validateDb(dir)
    const detected = {
      numericString: result.errors.some(line => line.includes('amountMl') && line.includes('number')),
      utcZ: result.errors.some(line => line.includes('createdAt') && line.includes('+08:00')),
      invalidEnum: result.errors.some(line => line.includes('kind') && line.includes('enum')),
    }
    console.log('self-test fixtures: ' + JSON.stringify(detected))
    if (Object.values(detected).some(value => !value)) { console.error('self-test failed: expected all three invalid forms to be rejected'); return 0 }
    console.log('self-test passed: numeric string, Z timestamp, and invalid enum were rejected; expected validator result exit=1')
    return 1
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

if (process.argv.includes('--self-test')) process.exitCode = runSelfTest()
else {
  const { errors, warnings } = validateDb(DB)
  for (const line of errors) console.error('error: ' + line)
  for (const line of warnings) console.warn('warn: ' + line)
  console.log('mock/db: ' + errors.length + ' error, ' + warnings.length + ' warn')
  if (errors.length) process.exitCode = 1
}
