/** Bounded durable journal; claim/finish/maintenance share a cross-process lock. */
import { readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicWriteJson, fingerprint, withDatabaseLock } from '../dsh-plugin-xiaomai/storage.js'

export const REQUEST_RETENTION = Object.freeze({ maxEntries: 1000, ttlMs: 30 * 86400000, pendingTtlMs: 15 * 60000 })
const unclear = '这次请求正在处理或可能已经记入，请先查记录，避免重复登记'

export class ChatRequests {
  constructor(dir, { clock = Date.now, ...policy } = {}) {
    this.dir = dir
    this.clock = clock
    this.policy = { ...REQUEST_RETENTION, ...policy }
    this.file = join(dir, 'requests.json')
  }

  async load() {
    try { return JSON.parse(await readFile(this.file, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      // Import old individual journals once; corrupt files fail closed.
      const entries = []
      for (const name of await readdir(this.dir)) {
        if (/^[A-Za-z0-9_-]{16,100}\.json$/.test(name)) entries.push(JSON.parse(await readFile(join(this.dir, name), 'utf8')))
      }
      return { version: 1, entries }
    }
  }

  prune(doc) {
    const now = this.clock(), { ttlMs, pendingTtlMs, maxEntries } = this.policy
    doc.entries = doc.entries.filter(entry => {
      const at = Date.parse(entry.finishedAt || entry.startedAt)
      if (!Number.isFinite(at)) throw new Error('请求回执时间损坏，请先查记录确认')
      if (entry.state === 'pending' && now - at >= pendingTtlMs) entry.state = 'expired'
      return now - at < ttlMs
    }).sort((a, b) => Date.parse(b.finishedAt || b.startedAt) - Date.parse(a.finishedAt || a.startedAt))
    // Never evict active/ambiguous work to make room for a new request.
    const protectedEntries = doc.entries.filter(e => ['pending', 'uncertain'].includes(e.state))
    const disposable = doc.entries.filter(e => !['pending', 'uncertain'].includes(e.state))
    doc.entries = [...protectedEntries, ...disposable.slice(0, Math.max(0, maxEntries - protectedEntries.length))]
  }

  async transaction(operation) {
    return withDatabaseLock(this.dir, async () => {
      const doc = await this.load()
      this.prune(doc)
      const result = await operation(doc)
      this.prune(doc)
      await atomicWriteJson(this.file, doc)
      // Retire legacy files only AFTER committing canonical journal, under the same lock.
      for (const name of await readdir(this.dir)) {
        if (/^[A-Za-z0-9_-]{16,100}\.json$/.test(name)) {
          await unlink(join(this.dir, name)).catch(error => { if (error.code !== 'ENOENT') throw error })
        }
      }
      return result
    })
  }

  async cleanup() { return this.transaction(doc => ({ count: doc.entries.length })) }

  async claim({ requestId, text, sessionId }) {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(requestId)) throw new Error('请求标识无效，请重新发送')
    const digest = fingerprint({ text, sessionId: sessionId || null })
    return this.transaction(doc => {
      const previous = doc.entries.find(entry => entry.requestId === requestId)
      if (previous?.digest !== undefined && previous.digest !== digest) throw new Error('这次重发的内容或会话已变化，请先查记录确认')
      if (previous?.state === 'completed') return { replay: previous.events }
      if (previous && previous.state !== 'expired') throw new Error(unclear)
      if (!previous && doc.entries.filter(e => ['pending', 'uncertain'].includes(e.state)).length >= this.policy.maxEntries) {
        throw new Error('尚未确认的请求过多，请先查记录确认，再发送新请求')
      }
      const ticket = { requestId, digest, generation: randomUUID(), startedAt: new Date(this.clock()).toISOString(),
        ...(previous ? { notice: '上次未完成，已重新执行' } : {}) }
      doc.entries = doc.entries.filter(entry => entry.requestId !== requestId)
      doc.entries.unshift({ ...ticket, state: 'pending' })
      return ticket
    })
  }

  async finish(ticket, events, { executionStarted = false, engineConcluded = false } = {}) {
    return this.transaction(doc => {
      const entry = doc.entries.find(e => e.requestId === ticket.requestId)
      if (!entry || entry.generation !== ticket.generation) throw new Error('这次请求已过期，请先查记录确认')
      const completed = events.some(e => e.type === 'done') && !events.some(e => e.type === 'error')
      const possibleWrite = events.some(e => e.type === 'tool' && (e.tool?.startsWith('register_') || e.tool === 'update_record'))
      if (!completed && !possibleWrite && (!executionStarted || engineConcluded)) {
        doc.entries = doc.entries.filter(e => e !== entry)
        return 'retryable'
      }
      Object.assign(entry, { state: completed ? 'completed' : 'uncertain', finishedAt: new Date(this.clock()).toISOString(),
        events: completed ? events.filter(e => e.type !== 'thinking') : [] })
      return entry.state
    })
  }
}
