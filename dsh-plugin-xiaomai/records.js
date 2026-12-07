/** Record insertion, growth units and exact-id corrections. */
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { readCollection, writeCollection, nextId, withDatabaseLock, retainReceipts } from './storage.js'
import { modificationViolations } from './contract.js'
import { AsyncLocalStorage } from 'node:async_hooks'

const writeContext = new AsyncLocalStorage()
export const withRecordContext = (context, operation) => writeContext.run(context, operation)

/** Receipt lives in the same collection envelope and atomic replacement as the mutation. */
async function replay(dir, context) {
  if (!context?.key) return null
  for (const collection of Object.values(COLLECTION_OF_TOOL)) {
    const db = await readCollection(dir, collection)
    const receipt = retainReceipts(db._writeReceipts).find(entry => entry.key === context.key)
    if (!receipt) continue
    if (receipt.fingerprint !== context.fingerprint) throw new Error('这次调用的内容发生了变化，请先查记录确认，避免重复登记')
    return receipt.result
  }
  return null
}

function receiptFor(db, context, result) {
  if (context?.key) db._writeReceipts = retainReceipts([...(db._writeReceipts || []),
    { key: context.key, fingerprint: context.fingerprint, result, at: new Date().toISOString() }])
}

/** 四个写入类工具各自落哪个集合。 */
export const COLLECTION_OF_TOOL = {
  register_feeding: 'feedings',
  register_growth: 'growth',
  register_diaper: 'diapers',
  register_diary: 'diary',
}

/** 记录不可修改的字段。 */
const IMMUTABLE_IN_RECORD = ['id', 'deletedAt', 'deletedReason']

/**
 * 补 `register_growth` 的缺省单位。
 *
 * 契约里写着「缺省按 metric 推断：weight→kg，height/head→cm」。但这句话如果只活在
 * description 里，就是靠模型自觉——实测它会说对（"头围 41cm"）却不传 unit，落库就没有
 * 单位。和 `now` 哨兵同一类问题：把推断权从模型收回到宿主侧。
 *
 * @param {string} name 工具名。
 * @param {object} args 已归一化时间的参数。
 * @returns {object} 补齐单位后的参数。
 */
export function fillUnits(name, args) {
  if (name !== 'register_growth' || args.unit !== undefined) return args
  return { ...args, unit: args.metric === 'weight' ? 'kg' : 'cm' }
}

/**
 * 写入一条记录（`register_*`）。
 * @param {string} tool 工具名。
 * @param {object} args 参数。
 * @param {string} dir 数据库目录。
 * @returns {Promise<object>} 成功返回值。
 */
export async function insertRecord(tool, args, dir, context = writeContext.getStore()) {
  return withDatabaseLock(dir, async () => {
    const previous = await replay(dir, context)
    if (previous) return previous
    const collection = COLLECTION_OF_TOOL[tool]
    const db = await readCollection(dir, collection)
    const record = { id: nextId(collection), createdAt: new Date().toISOString(), ...args }
    db.records.push(record)
    const result = { ok: true, tool, collection, record, total: db.records.length }
    receiptFor(db, context, result)
    context?.signal?.throwIfAborted()
    await writeCollection(dir, collection, db)
    return result
  }, context)
}

/**
 * 修改一条记录（`update_record`，必须先查后改）。
 * @param {object} args 参数。
 * @param {string} dir 数据库目录。
 * @returns {Promise<object>} 成功返回值。
 */
export async function updateRecord(args, dir, context = writeContext.getStore()) {
  const patch = args.patch
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ToolArgsError(['patch must be an object'])
  }
  const forbidden = IMMUTABLE_IN_RECORD.filter(field => Object.hasOwn(patch, field))
  if (forbidden.length > 0) throw new Error(`不能修改记录标识或删除状态: ${forbidden.join(', ')}`)

  return withDatabaseLock(dir, async () => {
    const previous = await replay(dir, context)
    if (previous) return previous
    for (const [tool, collection] of Object.entries(COLLECTION_OF_TOOL)) {
      const db = await readCollection(dir, collection)
      const index = db.records.findIndex(record => record.id === args.recordId)
      if (index < 0) continue
      if (db.records[index].deletedAt) throw new Error('这条已经删了，不能改')
      const violations = modificationViolations(tool, db.records[index], patch)
      if (violations.length) throw new ToolArgsError(violations)
      db.records[index] = { ...db.records[index], ...patch, updatedAt: new Date().toISOString() }
      const result = { ok: true, tool: 'update_record', collection, record: db.records[index] }
      receiptFor(db, context, result)
      context?.signal?.throwIfAborted()
      await writeCollection(dir, collection, db)
      return result
    }
    throw new Error(`未找到 recordId: ${args.recordId}（应先 query_history 定位）`)
  }, context)
}

