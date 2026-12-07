#!/usr/bin/env node
/** Real maintenance on private temp files, including concurrent independent processes. No SDK/model. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { ChatRequests } from '../lib/chat-requests.mjs'
import { atomicWriteJson, cleanupReceipts, retainReceipts, RECEIPT_RETENTION } from '../dsh-plugin-xiaomai/storage.js'
import { inputHashes } from '../eval/workspaces.mjs'

const now = Date.parse('2026-12-07T10:00:00+08:00')
const policy = { clock: () => now, maxEntries: 3, ttlMs: 10000, pendingTtlMs: 1000 }
if (process.argv[2] === '--worker') {
  await new ChatRequests(process.argv[3], policy).cleanup()
  await cleanupReceipts(process.argv[4], { now, maxEntries: 3, ttlMs: 10000 })
  process.exit(0)
}
const start = performance.now(), before = inputHashes(join(import.meta.dirname, '..'))
const dir = await mkdtemp(join(tmpdir(), 'xiaomai-retention-'))
const request = () => ({ requestId: randomUUID(), text: '临时测试', sessionId: null })
const store = new ChatRequests(join(dir, 'requests'), policy)
const entries = async () => JSON.parse(await readFile(store.file, 'utf8')).entries
let passed = 0
async function check(label, fn) { await fn(); passed++; console.log('PASS ' + label) }

await check('request count and TTL limits compact completed journals, preserving newest replay', async () => {
  let latest
  for (let i = 0; i < 7; i++) {
    store.clock = () => now + i
    latest = request(); const ticket = await store.claim(latest)
    await store.finish(ticket, [{ type: 'done' }])
  }
  assert.equal((await entries()).length, 3)
  assert.deepEqual((await store.claim(latest)).replay, [{ type: 'done' }])
  store.clock = () => now + 10007
  await store.cleanup()
  assert.equal((await entries()).length, 0)
})
await check('unexpired pending refuses, expired pending reclaims with notice; stale owner cannot finish', async () => {
  store.clock = () => now
  const input = request(), old = await store.claim(input)
  await assert.rejects(store.claim(input), /请先查记录/)
  store.clock = () => now + 1001
  const ticket = await store.claim(input)
  assert.equal(ticket.notice, '上次未完成，已重新执行')
  await assert.rejects(store.finish(old, [{ type: 'done' }]), /已过期/)
  await store.finish(ticket, [{ type: 'done' }])
  assert.deepEqual((await store.claim(input)).replay, [{ type: 'done' }])
})
await check('uncertain writes never reclaim at pending TTL; active capacity refuses rather than evicts', async () => {
  const active = new ChatRequests(join(dir, 'active'), { ...policy, maxEntries: 1 })
  const input = request(), ticket = await active.claim(input)
  await assert.rejects(active.claim(request()), /请求过多/)
  await active.finish(ticket, [{ type: 'tool', tool: 'register_feeding' }, { type: 'error' }])
  active.clock = () => now + 1001
  await assert.rejects(active.claim(input), /请先查记录/)
})
const db = join(dir, 'db'), file = join(db, 'feedings.json')
await check('receipt count and TTL trim envelopes, never business records; legacy timestamps migrate once', async () => {
  const receipts = Array.from({ length: 8 }, (_, i) => ({ key: String(i), at: new Date(now - i * 2000).toISOString() }))
  assert.equal(retainReceipts(receipts, { now, maxEntries: 3, ttlMs: 10000 }).length, 3)
  const migrated = retainReceipts(Array.from({ length: 1005 }, (_, i) => ({ key: String(i) })), { now })
  assert.equal(migrated.length, RECEIPT_RETENTION.maxEntries)
  assert.ok(migrated.every(e => e.at === new Date(now).toISOString()))
  assert.equal(retainReceipts(migrated, { now: now + RECEIPT_RETENTION.ttlMs + 1 }).length, 0)
  await atomicWriteJson(file, { records: [{ id: 'unchanged' }], _writeReceipts: receipts })
  await cleanupReceipts(db, { now, maxEntries: 3, ttlMs: 10000 })
  const data = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(data.records, [{ id: 'unchanged' }])
  assert.equal(data._writeReceipts.length, 3)
  assert.deepEqual(data._writeReceipts.map(e => e.key).sort(), ['0', '1', '2'])
})
await check('startup cleanup is byte-idempotent for request and receipt journals', async () => {
  const a = await readFile(store.file), b = await readFile(file)
  await store.cleanup(); await cleanupReceipts(db, { now, maxEntries: 3, ttlMs: 10000 })
  assert.deepEqual(await readFile(store.file), a)
  assert.deepEqual(await readFile(file), b)
})
await check('two processes can clean both journals concurrently without corruption or stray locks', async () => {
  const worker = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [import.meta.filename, '--worker', store.dir, db], { windowsHide: true })
    let stderr = ''; child.stderr.on('data', b => { stderr += b })
    child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr)))
  })
  const a = await readFile(store.file), b = await readFile(file)
  await Promise.all([worker(), worker()])
  assert.deepEqual(await readFile(store.file), a); assert.deepEqual(await readFile(file), b)
  assert.ok(!(await readdir(store.dir)).some(n => n.endsWith('.lock') || n.endsWith('.tmp')))
  assert.ok(!(await readdir(db)).some(n => n.endsWith('.lock') || n.endsWith('.tmp')))
})
await check('legacy migration commits canonical journal before retiring old files, and corruption fails closed', async () => {
  const legacy = new ChatRequests(join(dir, 'legacy'), policy), input = request()
  await mkdir(legacy.dir)
  await writeFile(join(legacy.dir, input.requestId + '.json'), JSON.stringify({ ...input, startedAt: new Date(now).toISOString(), state: 'pending' }))
  await legacy.cleanup()
  assert.deepEqual((await readdir(legacy.dir)).sort(), ['requests.json'])
  await writeFile(legacy.file, '{bad json')
  await assert.rejects(legacy.cleanup(), SyntaxError)
  assert.equal(await readFile(legacy.file, 'utf8'), '{bad json')
})
assert.deepEqual(inputHashes(join(import.meta.dirname, '..')), before)
console.log(`retention checks: ${passed}/${passed}; wallMs=${Math.round(performance.now() - start)}; source unchanged: true; no model calls`)
console.log('retained fixtures: ' + dir)
