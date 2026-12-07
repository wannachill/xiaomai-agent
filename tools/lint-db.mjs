#!/usr/bin/env node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROFILE_SPEC, normalizeBaby } from '../dsh-plugin-xiaomai/profile.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DB = join(ROOT, 'mock/db')
const SPEC = join(ROOT, 'spec/tools.json')
/**
 * 时间字段分两类，规则不同：
 * - 业务时间（happenedAt / measuredAt）：家长口述的时刻，必须带 +08:00。
 *   带 Z 会偏 8 小时，这是踩过的坑，仍然报 error。
 * - 审计时间（createdAt / deletedAt）：由 records.js 用 `new Date().toISOString()` 写入，
 *   天然是 UTC 的 Z 格式。它只用于排序与溯源，不参与「几点喂的」判断，
 *   因此只要求是可解析的 ISO 8601（Z 或 +08:00 都行）。
 * 早期版本把 createdAt 也当业务时间要求 +08:00，导致真实库 8 条记录全报错。
 */
const BUSINESS_TIME = new Set(['happenedAt', 'measuredAt'])
const AUDIT_TIME = new Set(['createdAt', 'deletedAt'])
const TIME_FIELDS = new Set([...BUSINESS_TIME, ...AUDIT_TIME])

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

/** 审计时间：接受 Z 或 +08:00，只要能被解析。 */
function isIsoAny(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|\+08:00)$/.test(value)) return false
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
      for (const field of BUSINESS_TIME) {
        if (!Object.hasOwn(record, field)) continue
        if (!isIso8(record[field])) errors.push(label + ': ' + field + ' 必须是有效的 +08:00 ISO 8601 时间')
      }
      for (const field of AUDIT_TIME) {
        if (!Object.hasOwn(record, field)) continue
        if (!isIsoAny(record[field])) errors.push(label + ': ' + field + ' 必须是可解析的 ISO 8601 时间（Z 或 +08:00）')
      }
      const occurred = record.happenedAt ?? record.measuredAt
      if (typeof occurred === 'string' && Number.isFinite(Date.parse(occurred))) {
        const day = occurred.slice(0, 10)
        dates.set(day, (dates.get(day) || 0) + 1)
      }
    })
    for (const [day, count] of dates) if (count > 30) warnings.push(contract.collection + '.json: ' + day + ' 有 ' + count + ' 条记录，可能混入跑测数据')
  }
  validateProfile(dbDir, errors, warnings)
  return { errors, warnings }
}

/**
 * 档案是单例文档（不是 records 数组），所以单独一支校验，不能套上面的集合循环。
 * 字段与枚举仍走 profile.js，避免这里和工具各写一份规则。
 */
function validateProfile(dbDir, errors, warnings) {
  const file = join(dbDir, PROFILE_SPEC.file)
  let doc
  try { doc = JSON.parse(readFileSync(file, 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT') { warnings.push(PROFILE_SPEC.file + ': 档案还没创建，read_profile 会返回全部未填'); return }
    errors.push(PROFILE_SPEC.file + ': JSON 读取失败: ' + error.message)
    return
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { errors.push(PROFILE_SPEC.file + ': 顶层必须是对象'); return }
  if (doc.doc !== PROFILE_SPEC.doc) errors.push(PROFILE_SPEC.file + ': doc 应为 ' + PROFILE_SPEC.doc)
  if (doc.updatedAt !== null && doc.updatedAt !== undefined && !isIsoAny(doc.updatedAt)) {
    errors.push(PROFILE_SPEC.file + ': updatedAt 必须是可解析的 ISO 8601 时间（Z 或 +08:00）')
  }
  if (doc.updatedBy !== null && doc.updatedBy !== undefined && typeof doc.updatedBy !== 'string') {
    errors.push(PROFILE_SPEC.file + ': updatedBy 必须是字符串')
  }
  const { errors: fieldErrors } = normalizeBaby(doc.baby)
  for (const line of fieldErrors) errors.push(PROFILE_SPEC.file + ': ' + line)
  if (doc.baby && typeof doc.baby === 'object') {
    const missing = Object.keys(PROFILE_SPEC.fields).filter(key => !Object.hasOwn(doc.baby, key))
    if (missing.length) errors.push(PROFILE_SPEC.file + ': baby 缺少字段 ' + missing.join(', ') + '（未填也要显式写 null）')
  }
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
      // 真实库的 createdAt 由 records.js 用 toISOString() 写入，是 Z 格式，必须放行。
      for (const field of ['createdAt', 'id']) record[field] = field === 'createdAt' ? '2026-12-06T04:00:00.000Z' : 'sample-id'
      for (const [field, schema] of Object.entries(contract.properties)) {
        if (record[field] === undefined && schema.default !== undefined) record[field] = schema.default
      }
      writeFileSync(join(dir, contract.collection + '.json'), JSON.stringify({ schemaVersion: 1, collection: contract.collection, records: [record] }))
    }
    const feedings = JSON.parse(readFileSync(join(dir, 'feedings.json'), 'utf8'))
    feedings.records.push({ ...feedings.records[0], amountMl: '90', happenedAt: '2026-12-06T04:00:00Z', kind: '__invalid_enum__' })
    writeFileSync(join(dir, 'feedings.json'), JSON.stringify(feedings))
    // 档案：故意多写一个 nickname，校验必须拦下来；其余四项合法，不该被误伤。
    writeFileSync(join(dir, PROFILE_SPEC.file), JSON.stringify({
      schemaVersion: 1,
      doc: PROFILE_SPEC.doc,
      baby: { name: '小麦', birthDate: '2026-10-07', sex: 'male', feedingMode: 'formula', allergies: null, nickname: 'x' },
      updatedAt: '2026-12-07T02:00:00.000Z',
      updatedBy: 'seed',
    }))
    const result = validateDb(dir)
    const detected = {
      numericString: result.errors.some(line => line.includes('amountMl') && line.includes('number')),
      utcZ: result.errors.some(line => line.includes('happenedAt') && line.includes('+08:00')),
      invalidEnum: result.errors.some(line => line.includes('kind') && line.includes('enum')),
      // 反向断言：审计时间用 Z 不该报错，否则真实库会被全量误伤。
      auditZAccepted: !result.errors.some(line => line.includes('createdAt')),
      profileFieldRejected: result.errors.some(line => line.includes(PROFILE_SPEC.file) && line.includes('nickname')),
    }
    console.log('self-test fixtures: ' + JSON.stringify(detected))
    if (Object.values(detected).some(value => !value)) { console.error('self-test failed: expected all checks to hold'); return 0 }
    console.log('self-test passed: numeric string / business-time Z / invalid enum rejected, audit-time Z accepted; expected validator result exit=1')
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
