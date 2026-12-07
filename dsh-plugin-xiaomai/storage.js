/** Session-relative JSON collection storage and record IDs. */
import { mkdir, readFile, open, rename, unlink } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

/** 各集合的记录 id 前缀。 */
const ID_PREFIX = { feedings: 'fee', diapers: 'dia', growth: 'gro', diary: 'dly' }

/** `mock/db` 相对于 Session 工作目录的位置。 */
const DB_SUBDIR = ['mock', 'db']

// Bounded idempotency window, not permanent business history. Never prune records.
export const RECEIPT_RETENTION = Object.freeze({ maxEntries: 1000, ttlMs: 30 * 86400000 })
export function retainReceipts(entries = [], { now = Date.now(), ...policy } = {}) {
  const { maxEntries, ttlMs } = { ...RECEIPT_RETENTION, ...policy }
  return entries.map(entry => ({ ...entry, at: entry.at || entry.result?.record?.updatedAt
    || entry.result?.record?.createdAt || new Date(now).toISOString() }))
    .filter(entry => Number.isFinite(Date.parse(entry.at)) && now - Date.parse(entry.at) < ttlMs)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-maxEntries)
}

/** Startup maintenance shares the writer lock and atomic envelope replacement. */
export async function cleanupReceipts(dir, policy = {}) {
  return withDatabaseLock(dir, async () => {
    let removed = 0
    for (const collection of Object.keys(ID_PREFIX)) {
      const db = await readCollection(dir, collection)
      if (!db._writeReceipts) continue
      const kept = retainReceipts(db._writeReceipts, policy)
      removed += db._writeReceipts.length - kept.length
      if (JSON.stringify(kept) !== JSON.stringify(db._writeReceipts)) {
        await writeCollection(dir, collection, { ...db, _writeReceipts: kept })
      }
    }
    return { removed }
  })
}

/**
 * 解析本次调用该读写哪个目录。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 * @param {object} exec 工具执行上下文。
 * @returns {{cwd: string, dir: string}} 工作目录与数据库目录。
 */
export function dataDir(ctx, exec) {
  const cwd = exec.agent === undefined
    ? process.cwd()
    : ctx.workingDirectory.get(exec.agent.session)
  return { cwd, dir: join(cwd, ...DB_SUBDIR) }
}

/**
 * 读取一个集合；文件不存在时返回空集合。
 * @param {string} dir 数据库目录。
 * @param {string} collection 集合名。
 * @returns {Promise<{schemaVersion: number, collection: string, records: object[]}>} 集合内容。
 */
export async function readCollection(dir, collection) {
  try {
    return JSON.parse(await readFile(join(dir, `${collection}.json`), 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return { schemaVersion: 1, collection, records: [] }
    throw error
  }
}

/**
 * 写回一个集合。
 * @param {string} dir 数据库目录。
 * @param {string} collection 集合名。
 * @param {object} data 集合内容。
 * @returns {Promise<void>} 写完后 resolve。
 */
export async function writeCollection(dir, collection, data) {
  await atomicWriteJson(join(dir, `${collection}.json`), data)
}

/** Write and sync a private sibling, then replace the target. Never truncate the existing file. */
export async function atomicWriteJson(target, data) {
  const bytes = `${JSON.stringify(data, null, 2)}\n`
  await mkdir(dirname(target), { recursive: true })
  const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
  let file
  try {
    file = await open(temporary, 'wx', 0o600)
    await file.writeFile(bytes, 'utf8')
    await file.sync()
    await file.close(); file = null
    await rename(temporary, target)
  } finally {
    await file?.close()
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

/** Cross-process exclusion for the entire read/modify/replace operation, not just the write. */
export async function withDatabaseLock(dir, operation, { signal, timeoutMs = 10000 } = {}) {
  signal?.throwIfAborted()
  await mkdir(dir, { recursive: true })
  const path = join(dir, '.xiaomai-write.lock')
  const deadline = Date.now() + timeoutMs
  let lock
  while (!lock) {
    signal?.throwIfAborted()
    try { lock = await open(path, 'wx', 0o600) } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error
      if (Date.now() >= deadline) throw new Error('记录库正忙或上次写入未正常结束，请稍后重试；仍失败时请检查写入锁')
      await delay(20, undefined, { signal })
    }
  }
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
    signal?.throwIfAborted()
    return await operation()
  } finally {
    await lock.close()
    // Only this successful exclusive-open owner removes its own lock; never steal a timed-out lock.
    await unlink(path).catch(error => { if (!['ENOENT', 'EPERM'].includes(error.code)) throw error })
  }
}

/** Stable fingerprint for request/call identity; does not treat equal text as a duplicate request. */
export function fingerprint(value) {
  const sort = value => Array.isArray(value) ? value.map(sort)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value
  return createHash('sha256').update(JSON.stringify(sort(value))).digest('hex')
}

/**
 * 生成一个新记录 id。
 * @param {string} collection 集合名。
 * @returns {string} 形如 `fee_<ts>_<rand>` 的 id。
 */
export function nextId(collection) {
  const prefix = ID_PREFIX[collection]
  if (prefix === undefined) throw new Error(`未定义集合前缀: ${collection}`)
  return `${prefix}_${Date.now()}_${randomUUID()}`
}
