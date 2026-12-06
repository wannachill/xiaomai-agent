/** Session-relative JSON collection storage and record IDs. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 各集合的记录 id 前缀。 */
const ID_PREFIX = { feedings: 'fee', diapers: 'dia', growth: 'gro', diary: 'dly' }

/** `mock/db` 相对于 Session 工作目录的位置。 */
const DB_SUBDIR = ['mock', 'db']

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
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${collection}.json`), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

/**
 * 生成一个新记录 id。
 * @param {string} collection 集合名。
 * @returns {string} 形如 `fee_<ts>_<rand>` 的 id。
 */
export function nextId(collection) {
  const prefix = ID_PREFIX[collection]
  if (prefix === undefined) throw new Error(`未定义集合前缀: ${collection}`)
  return `${prefix}_${Date.now()}_${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`
}
