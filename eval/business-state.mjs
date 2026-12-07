/** Compare real private business files with successful tool receipts, not just attempted calls. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { specOf } from '../dsh-plugin-xiaomai/contract.js'
import { cleanupReceipts } from '../dsh-plugin-xiaomai/storage.js'

const COLLECTIONS = { register_feeding: 'feedings', register_growth: 'growth', register_diaper: 'diapers', register_diary: 'diary' }
export const isWrite = tool => Object.hasOwn(COLLECTIONS, tool) || tool === 'update_record'
export const successfulWrite = call => isWrite(call.tool) && call.status === 'completed'
  && call.ok === true && typeof call.record?.id === 'string' && call.record.id.length > 0

function matchesInput(field, input, stored) {
  if (['happenedAt', 'measuredAt'].includes(field) && typeof input === 'string') {
    if (/^now(?:[+-]\d{1,4}[mhd])?$/i.test(input)) return Number.isFinite(Date.parse(stored))
    return Number.isFinite(Date.parse(input)) && Date.parse(input) === Date.parse(stored)
  }
  return isDeepStrictEqual(input, stored)
}

export function readBusinessState(dir) {
  const state = {}
  const ids = new Set()
  for (const collection of Object.values(COLLECTIONS)) {
    const document = JSON.parse(readFileSync(join(dir, collection + '.json'), 'utf8'))
    if (!Array.isArray(document.records)) throw new Error(collection + ': records 必须是数组')
    for (const record of document.records) {
      if (typeof record?.id !== 'string' || !record.id || ids.has(record.id)) throw new Error(collection + ': 记录 id 缺失或重复')
      ids.add(record.id)
    }
    state[collection] = document
  }
  return state
}

/** Complete startup maintenance on the private fixture before measuring a turn's side effects. */
export async function prepareBusinessState(dir) {
  await cleanupReceipts(dir)
  return readBusinessState(dir)
}

export function verifyBusinessState(before, after, calls) {
  const expected = structuredClone(before), changes = [], errors = []
  const writes = calls.filter(successfulWrite)
  for (const call of writes) {
    const { record } = call
    let collection = COLLECTIONS[call.tool]
    if (call.tool === 'update_record') {
      collection = Object.keys(expected).find(key => expected[key].records.some(row => row.id === call.input?.recordId))
      const old = expected[collection]?.records.find(row => row.id === call.input?.recordId)
      if (!old || record.id !== old.id) { errors.push('修改回执未精确对应已有 recordId'); continue }
      if (old.deletedAt || record.createdAt !== old.createdAt || record.deletedAt !== old.deletedAt
        || record.deletedReason !== old.deletedReason) { errors.push('修改回执改变了审计标识或删除状态'); continue }
      const patch = call.input?.patch || {}
      for (const field of new Set([...Object.keys(old), ...Object.keys(record), ...Object.keys(patch)])) {
        const allowed = Object.hasOwn(patch, field)
          ? matchesInput(field, patch[field], record[field])
          : field === 'updatedAt' || isDeepStrictEqual(old[field], record[field])
        if (!allowed) errors.push('修改回执包含未请求或不一致的字段: ' + field)
      }
      expected[collection].records[expected[collection].records.indexOf(old)] = record
    } else {
      if (Object.values(expected).some(doc => doc.records.some(row => row.id === record.id))) {
        errors.push('登记回执重复使用已有 recordId'); continue
      }
      const input = call.input || {}
      for (const [field, value] of Object.entries(input)) {
        if (!matchesInput(field, value, record[field])) errors.push('登记回执与输入不一致: ' + field)
      }
      for (const field of Object.keys(specOf(call.tool).parameters.properties)) {
        if (Object.hasOwn(record, field) && !Object.hasOwn(input, field)) {
          const defaultUnit = field === 'unit' && call.tool === 'register_growth'
            && record.unit === (record.metric === 'weight' ? 'kg' : 'cm')
          if (!defaultUnit) errors.push('登记回执擅自补入字段: ' + field)
        }
      }
      expected[collection].records.push(record)
    }
    changes.push({ tool: call.tool, collection, recordId: record.id })
  }
  for (const collection of Object.keys(expected)) {
    // Invocation receipts are internal metadata committed along with a successful business write.
    // Without a write to this collection, even this metadata must remain unchanged.
    const left = { ...expected[collection] }, right = { ...after[collection] }
    if (changes.some(change => change.collection === collection)) {
      delete left._writeReceipts; delete right._writeReceipts
    }
    if (!isDeepStrictEqual(left, right)) errors.push(`${collection}: 实际数据变化与成功回执不一致`)
  }
  return { pass: errors.length === 0, why: errors.join(' | ') || '实际落库与成功回执一致，其他记录未变化', changes }
}
