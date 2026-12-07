/**
 * 会话历史：BFF 自己存一份「已经渲染过的东西」，不解析 dsh 的 session 日志。
 *
 * 为什么不读 ~/.dsh/sessions：那是引擎的内部格式（zstd 压缩的 jsonl、事件流而不是
 * 消息），一旦 dsh 升级改了 v4→v5，历史就整片读不出来。页面要的是「用户说了什么 +
 * 助手回了什么 + 当时那张卡片 + 那几个来源」，所以按渲染单元存最直接，也与引擎解耦。
 * 真正的对话上下文仍由 dsh 的 sessionId 维护，这里只做「展柜」。
 */
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = join(ROOT, 'app/data/sessions')
const MAX_SESSIONS = 200

/** 文件名只能用 sessionId 的安全字符，防止 ../ 之类的东西写穿目录。 */
function safeId (id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '')
}

async function ensureDir () {
  if (!existsSync(DIR)) await mkdir(DIR, { recursive: true })
}

function pathOf (id) {
  const safe = safeId(id)
  return safe ? join(DIR, safe + '.json') : null
}

async function read (id) {
  const file = pathOf(id)
  if (!file || !existsSync(file)) return null
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null }
}

/** 一个会话一个文件，写入是整体覆盖（会话很短，几 KB，不值得做增量）。 */
export async function appendTurn ({ sessionId, userText, assistant, at }) {
  const id = safeId(sessionId)
  if (!id) return null
  await ensureDir()
  const now = at || new Date().toISOString()
  const doc = (await read(id)) || { id, createdAt: now, messages: [] }
  doc.updatedAt = now
  if (!doc.messages.length) doc.title = String(userText || '').slice(0, 24)
  doc.messages.push({ role: 'user', text: String(userText || ''), at: now })
  doc.messages.push({
    role: 'bot',
    text: assistant?.text || '',
    cards: assistant?.cards || [],
    sources: assistant?.sources || [],
    error: assistant?.error || '',
    at: now,
  })
  await writeFile(pathOf(id), JSON.stringify(doc) + '\n')
  await prune()
  return doc
}

/** 只留最近 MAX_SESSIONS 个，按 updatedAt 倒序。 */
async function prune () {
  const list = await listSessions()
  for (const item of list.slice(MAX_SESSIONS)) await deleteSession(item.id)
}

export async function listSessions () {
  if (!existsSync(DIR)) return []
  const files = (await readdir(DIR)).filter(name => name.endsWith('.json'))
  const items = []
  for (const name of files) {
    const doc = await read(name.replace(/\.json$/, ''))
    if (!doc) continue
    items.push({
      id: doc.id,
      title: doc.title || '（无标题）',
      updatedAt: doc.updatedAt || doc.createdAt || '',
      turns: doc.messages.filter(message => message.role === 'user').length,
      preview: (doc.messages.find(message => message.role === 'bot')?.text || '').slice(0, 40),
    })
  }
  return items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export async function getSession (id) {
  return await read(id)
}

export async function deleteSession (id) {
  const file = pathOf(id)
  if (!file || !existsSync(file)) return false
  await rm(file, { force: true })
  return true
}
