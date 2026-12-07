#!/usr/bin/env node
/** Fault/concurrency/replay checks on disposable databases; actual installed SDK, no model. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile, access, mkdir, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { inputHashes } from '../eval/workspaces.mjs'

const SELF = fileURLToPath(import.meta.url), ROOT = resolve(dirname(SELF), '..')
const EXE = process.env.DSH_EXE || 'D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe'
if (!process.argv.includes('--runtime')) {
  const run = spawnSync(EXE, ['--expose-internals', SELF, '--runtime'], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  process.stdout.write(run.stdout || ''); process.stderr.write(run.stderr || '')
  if (run.error) console.error(run.error.message)
  process.exit(run.status ?? 1)
}
const BASE = process.env.DSH_MODULES || resolve(dirname(EXE), 'resources/app.asar/dsh/node_modules')
registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/')
    ? { ...context, parentURL: pathToFileURL(join(BASE, '@deepseek-ai/dsh-tools/lib/index.js')).href } : context)
} })
const { atomicWriteJson, withDatabaseLock, fingerprint } = await import('../dsh-plugin-xiaomai/storage.js')
const { insertRecord, updateRecord } = await import('../dsh-plugin-xiaomai/records.js')
const at = '2026-12-07T09:00:00+08:00'
const feeding = { kind: 'formula', amountMl: 90, happenedAt: at }
const workerAt = process.argv.indexOf('--worker')
if (workerAt >= 0) {
  const [dir, mode] = process.argv.slice(workerAt + 1)
  if (mode === 'hold') await withDatabaseLock(dir, async () => { console.log('LOCKED'); await delay(60000) })
  else for (let i = 0; i < 12; i++) await insertRecord('register_feeding', { ...feeding, note: mode + '-' + i }, dir)
  process.exit(0)
}
const before = inputHashes(ROOT)
const dir = await mkdtemp(join(tmpdir(), 'xiaomai-storage-'))
let passed = 0
async function check(label, fn) { await fn(); passed++; console.log('PASS ' + label) }
const rows = async () => JSON.parse(await readFile(join(dir, 'feedings.json'), 'utf8'))
const launch = (db, mode) => spawn(EXE, ['--expose-internals', SELF, '--runtime', '--worker', db, mode], {
  windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
})
await check('Windows lock contention retries EPERM/EACCES and cleanup ignores only ENOENT/EPERM', async () => {
  const source = await readFile(join(ROOT, 'dsh-plugin-xiaomai/storage.js'), 'utf8')
  async function injected(code, cleanup = false) {
    const target = join(dir, `lock-${code}-${cleanup}.mjs`)
    const prelude = `let injected = false; const injectedError = () => Object.assign(new Error('injected ${code}'), {code:'${code}'});\n`
    const changed = cleanup
      ? source.replace('await unlink(path).catch', 'await (async () => { await unlink(path); throw injectedError() })().catch')
      : source.replace("lock = await open(path, 'wx', 0o600)", "lock = await (async () => { if (!injected) { injected = true; throw injectedError() }; return open(path, 'wx', 0o600) })()")
    await writeFile(target, prelude + changed)
    return import(pathToFileURL(target).href)
  }
  for (const code of ['EEXIST', 'EPERM', 'EACCES']) {
    const module = await injected(code)
    let ran = 0
    assert.equal(await module.withDatabaseLock(join(dir, code), async () => ++ran), 1)
    assert.equal(ran, 1)
  }
  for (const code of ['ENOENT', 'EPERM']) {
    const module = await injected(code, true)
    assert.equal(await module.withDatabaseLock(join(dir, code + '-clean'), async () => 42), 42)
  }
  for (const cleanup of [false, true]) {
    const module = await injected('EIO', cleanup)
    await assert.rejects(module.withDatabaseLock(join(dir, 'EIO-' + cleanup), async () => 42), { code: 'EIO' })
  }
})
const completed = child => new Promise((resolveDone, reject) => {
  let stderr = ''; child.stderr.on('data', b => { stderr += b })
  child.on('error', reject); child.on('close', code => code === 0 ? resolveDone() : reject(new Error(stderr || 'worker ' + code)))
})
await check('same-process concurrent read/modify/write loses no records', async () => {
  await Promise.all(Array.from({ length: 18 }, (_, i) => insertRecord('register_feeding', { ...feeding, note: 'local-' + i }, dir)))
  assert.equal((await rows()).records.length, 18)
})
await check('four independent processes lose no records and IDs are unique', async () => {
  await Promise.all(Array.from({ length: 4 }, (_, i) => completed(launch(dir, 'worker' + i))))
  const records = (await rows()).records
  assert.equal(records.length, 66); assert.equal(new Set(records.map(r => r.id)).size, 66)
})
await check('mock CLI and plugin share lock, atomic storage and modification rules', async () => {
  const installation = join(dir, 'mock-installation')
  for (const rel of ['mock/tools.mjs', 'spec/tools.json', 'dsh-plugin-xiaomai/contract.js',
    'dsh-plugin-xiaomai/storage.js', 'dsh-plugin-xiaomai/package.json']) {
    const target = join(installation, rel); await mkdir(resolve(target, '..'), { recursive: true })
    await cp(join(ROOT, rel), target)
  }
  const db = join(installation, 'mock/db'), cli = join(installation, 'mock/tools.mjs')
  await mkdir(db)
  const node = process.env.XIAOMAI_TEST_NODE || 'node'
  const mock = (tool, args) => {
    const child = spawn(node, [cli, 'call', tool, JSON.stringify(args)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''; child.stdout.on('data', b => { out += b }); child.stderr.on('data', b => { err += b })
    return new Promise((resolveDone, reject) => {
      child.on('error', reject); child.on('close', code => resolveDone({ code, out, err }))
    })
  }
  const writes = await Promise.all([completed(launch(db, 'mixed-plugin')),
    ...Array.from({ length: 6 }, () => mock('register_feeding', feeding))])
  for (const result of writes.slice(1)) assert.equal(result.code, 0, result.err)
  const file = join(db, 'feedings.json'), data = JSON.parse(await readFile(file)), bytes = await readFile(file)
  assert.equal(data.records.length, 18)
  const bad = await mock('update_record', { recordId: data.records[0].id, patch: { amountMl: -1 } })
  assert.equal(bad.code, 1); assert.deepEqual(await readFile(file), bytes)
  const good = await mock('update_record', { recordId: data.records[0].id, patch: { amountMl: 70 } })
  assert.equal(good.code, 0, good.err); assert.equal(JSON.parse(good.out).record.amountMl, 70)
})
await check('failed serialization preserves target and removes no unrelated file', async () => {
  const file = join(dir, 'feedings.json'), bytes = await readFile(file)
  await assert.rejects(atomicWriteJson(file, { invalid: 1n }))
  assert.deepEqual(await readFile(file), bytes)
  assert.deepEqual((await readdir(dir)).filter(n => n.endsWith('.tmp')), [])
})
await check('rename failure cleans its temporary sibling', async () => {
  const target = join(dir, 'directory-target'); await mkdir(target)
  await assert.rejects(atomicWriteJson(target, { a: 1 }))
  assert.deepEqual((await readdir(dir)).filter(n => n.endsWith('.tmp')), [])
})
await check('exceptions and cancellation release owned locks', async () => {
  await assert.rejects(withDatabaseLock(dir, async () => { throw new Error('injected') }), /injected/)
  await assert.rejects(withDatabaseLock(dir, async () => {}, { signal: AbortSignal.abort() }))
  await withDatabaseLock(dir, async () => {})
  await assert.rejects(access(join(dir, '.xiaomai-write.lock')))
})
await check('cancelled waiter cannot release another writer lock', async () => {
  await withDatabaseLock(dir, async () => {
    const controller = new AbortController(); setTimeout(() => controller.abort(), 35)
    await assert.rejects(withDatabaseLock(dir, async () => assert.fail('must not enter'), { signal: controller.signal }))
    await access(join(dir, '.xiaomai-write.lock'))
  })
})
await check('same call identity commits exactly one record and returns identical receipt', async () => {
  const context = { key: 'same-call', fingerprint: fingerprint(feeding) }
  const results = await Promise.all(Array.from({ length: 5 }, () => insertRecord('register_feeding', feeding, dir, context)))
  for (const result of results) assert.deepEqual(result, results[0])
  assert.equal((await rows()).records.length, 67)
  assert.equal((await rows())._writeReceipts.length, 1)
})
await check('reused call identity with different data/tool is rejected', async () => {
  const bytes = await readFile(join(dir, 'feedings.json'))
  await assert.rejects(insertRecord('register_diary', { text: 'changed', happenedAt: at }, dir,
    { key: 'same-call', fingerprint: fingerprint(['different-tool']) }), /内容发生了变化/)
  assert.deepEqual(await readFile(join(dir, 'feedings.json')), bytes)
})
await check('new identity with equal content is a legitimate second event', async () => {
  await insertRecord('register_feeding', feeding, dir, { key: 'another-call', fingerprint: fingerprint(feeding) })
  assert.equal((await rows()).records.length, 68)
})
await check('update replay returns original receipt without changing updatedAt', async () => {
  const recordId = (await rows()).records[0].id
  const args = { recordId, patch: { amountMl: 70 } }
  const context = { key: 'update-call', fingerprint: fingerprint(args) }
  const first = await updateRecord(args, dir, context), bytes = await readFile(join(dir, 'feedings.json'))
  assert.deepEqual(await updateRecord(args, dir, context), first)
  assert.deepEqual(await readFile(join(dir, 'feedings.json')), bytes)
})
await check('real SDK call identity replays now without drifting its original time', async () => {
  const { apply } = await import('../dsh-plugin-xiaomai/index.js')
  const definitions = new Map(), session = { id: 'storage-audit-session' }
  apply({ tools: { register: d => definitions.set(d.name, d) }, workingDirectory: { get: () => resolve(dir, '..') } })
  // Use an isolated cwd whose mock/db is private, not the workspace.
  const cwd = join(dir, 'sdk'); await mkdir(join(cwd, 'mock/db'), { recursive: true })
  apply({ tools: { register: d => definitions.set(d.name, d) }, workingDirectory: { get: () => cwd } })
  const call = args => definitions.get('register_feeding').execute(args,
    { agent: { session }, callId: 'call-1', signal: AbortSignal.timeout(5000) })
  const first = await call({ kind: 'formula', amountMl: 80, happenedAt: 'now' })
  await delay(1050)
  assert.deepEqual(await call({ happenedAt: 'now', amountMl: 80, kind: 'formula' }), first)
  assert.equal(JSON.parse(await readFile(join(cwd, 'mock/db/feedings.json'))).records.length, 1)
})
await check('malformed database is never silently replaced by an empty collection', async () => {
  const corrupt = join(dir, 'corrupt'); await mkdir(corrupt)
  await writeFile(join(corrupt, 'feedings.json'), '{broken')
  await assert.rejects(insertRecord('register_feeding', feeding, corrupt))
  assert.equal(await readFile(join(corrupt, 'feedings.json'), 'utf8'), '{broken')
  await assert.rejects(access(join(corrupt, '.xiaomai-write.lock')))
})
await check('killed writer leaves a lock that is never stolen or followed by a write', async () => {
  const abandoned = join(dir, 'abandoned'), child = launch(abandoned, 'hold')
  const closed = new Promise(resolveDone => child.on('close', resolveDone))
  await new Promise((resolveReady, reject) => {
    child.on('error', reject)
    child.stdout.on('data', b => { if (String(b).includes('LOCKED')) resolveReady() })
  })
  child.kill(); await closed
  await assert.rejects(withDatabaseLock(abandoned, async () => assert.fail('never steal'), { timeoutMs: 70 }), /写入锁/)
  await assert.rejects(access(join(abandoned, 'feedings.json')))
})
assert.deepEqual(inputHashes(ROOT), before)
console.log(`storage checks: ${passed}/${passed}; source unchanged: true; no model calls`)
console.log('retained fixtures: ' + dir)
