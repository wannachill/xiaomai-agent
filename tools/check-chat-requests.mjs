#!/usr/bin/env node
/** Request journal, real HTTP/SSE BFF with a synthetic engine, and actual frontend send function. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { ChatRequests } from '../lib/chat-requests.mjs'
import { inputHashes } from '../eval/workspaces.mjs'

const ROOT = resolve(import.meta.dirname, '..'), before = inputHashes(ROOT)
const dir = await mkdtemp(join(tmpdir(), 'xiaomai-requests-'))
const store = new ChatRequests(join(dir, 'journal'))
const request = () => ({ requestId: randomUUID(), text: '登记测试', sessionId: null })
let passed = 0
async function check(label, fn) { await fn(); passed++; console.log('PASS ' + label) }
await check('completed response survives a new store instance without executing again', async () => {
  const input = request(), ticket = await store.claim(input)
  const events = [{ type: 'session', sessionId: 'session-test' }, { type: 'text', text: '记下了' }, { type: 'done' }]
  assert.equal(await store.finish(ticket, events), 'completed')
  assert.deepEqual((await new ChatRequests(store.dir).claim(input)).replay, events)
})
await check('pending requests, conflicting text/session and unsafe identities cannot execute', async () => {
  const input = request(); await store.claim(input)
  await assert.rejects(store.claim(input), /请先查记录/)
  await assert.rejects(store.claim({ ...input, text: 'changed' }), /已变化/)
  await assert.rejects(store.claim({ ...input, sessionId: 'other' }), /已变化/)
  await assert.rejects(store.claim({ ...input, requestId: '../escape' }), /标识无效/)
})
await check('failure before write dispatch can retry but ambiguous write cannot', async () => {
  const input = request(), ticket = await store.claim(input)
  assert.equal(await store.finish(ticket, [{ type: 'error' }]), 'retryable')
  const retry = await store.claim(input)
  assert.equal(await store.finish(retry, [{ type: 'tool', tool: 'register_feeding' }, { type: 'error' }]), 'uncertain')
  await assert.rejects(new ChatRequests(store.dir).claim(input), /请先查记录/)
})
await check('missing final after engine launch is uncertain even without observed tool events', async () => {
  const input = request(), ticket = await store.claim(input)
  assert.equal(await store.finish(ticket, [{ type: 'error' }], { executionStarted: true }), 'uncertain')
  await assert.rejects(store.claim(input), /请先查记录/)
})

// Copy only the needed source into a private installation. No production app/data or mock/db writes.
for (const rel of ['app/server.mjs', 'lib', 'dsh-plugin-xiaomai/profile.js', 'dsh-plugin-xiaomai/storage.js', 'dsh-plugin-xiaomai/package.json', 'spec/tools.json']) {
  const target = join(dir, rel); await mkdir(resolve(target, '..'), { recursive: true })
  await cp(join(ROOT, rel), target, { recursive: true })
}
await mkdir(join(dir, 'mock/db'), { recursive: true })
const cli = join(dir, 'fake.cjs'), launches = join(dir, 'launches.txt')
await writeFile(cli, `
const fs=require('node:fs'),p=require('node:path'),text=process.argv.at(-1);
fs.appendFileSync(${JSON.stringify(launches)},text+'\\n');
const emit=e=>console.log(JSON.stringify(e));
emit({type:'session',sessionId:'request-test-session',cwd:process.cwd()});
if(text==='quota'){emit({type:'final',reason:{kind:'error',error:{message:'ACCOUNT_QUOTA'}}});process.exit(0)}
emit({type:'tool_call',callId:'call-1',tool:'register_feeding',input:{kind:'formula',amountMl:90,happenedAt:'now'}});
const file=p.join(process.cwd(),'mock/db/feedings.json');
const db=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{records:[]};
const record={id:'fee_'+db.records.length,kind:'formula',amountMl:90,happenedAt:new Date().toISOString()};
db.records.push(record);fs.writeFileSync(file,JSON.stringify(db));
if(text==='uncertain')process.exit(7);
emit({type:'tool_result',callId:'call-1',status:'completed',result:JSON.stringify({ok:true,record})});
emit({type:'text',text:'记下了：配方奶 90ml'});
emit({type:'final',sessionId:'request-test-session',reason:{kind:'completed'}});
`)
const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening')
const port = probe.address().port; await new Promise(resolveDone => probe.close(resolveDone))
const server = spawn(process.execPath, [join(dir, 'app/server.mjs'), '--port', String(port)], {
  cwd: dir, windowsHide: true,
  env: { ...process.env, DSH_EXE: process.execPath, DSH_CLI: cli, ASR_URL: 'http://127.0.0.1:9/asr', TURN_TIMEOUT_MS: '5000' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stdout = '', stderr = ''
server.stdout.on('data', b => { stdout += b }); server.stderr.on('data', b => { stderr += b })
const closed = once(server, 'close')
try {
  await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error('BFF startup timeout: ' + stderr)), 5000)
    server.once('error', reject)
    server.stdout.on('data', () => { if (stdout.includes('小迈手机页')) { clearTimeout(timer); resolveReady() } })
  })
  const post = async payload => {
    const response = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(7000),
    })
    return (await response.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)))
  }
  const count = async () => (await readFile(launches, 'utf8')).trim().split('\n').length
  await check('two concurrent HTTP retries replay one engine invocation and one database write', async () => {
    const input = request(), [a, b] = await Promise.all([post(input), post(input)])
    assert.ok(a.some(e => e.type === 'done'), JSON.stringify(a)); assert.deepEqual(b, a)
    assert.equal(await count(), 1)
    assert.equal(JSON.parse(await readFile(join(dir, 'mock/db/feedings.json'))).records.length, 1)
  })
  await check('engine exits after possible write: HTTP retry never spawns a second engine', async () => {
    const input = { ...request(), text: 'uncertain' }, a = await post(input), b = await post(input)
    assert.ok(a.some(e => e.type === 'error' && e.message.includes('请先查记录')))
    assert.ok(b.some(e => e.type === 'error' && e.message.includes('请先查记录')))
    assert.equal(await count(), 2)
    assert.equal(JSON.parse(await readFile(join(dir, 'mock/db/feedings.json'))).records.length, 2)
  })
  await check('pre-write quota failure allows a genuine retry without business writes', async () => {
    const input = { ...request(), text: 'quota' }
    for (let i = 0; i < 2; i++) assert.ok((await post(input)).some(e => e.type === 'error'))
    assert.equal(await count(), 4)
    assert.equal(JSON.parse(await readFile(join(dir, 'mock/db/feedings.json'))).records.length, 2)
  })
} finally { server.kill(); await closed }

await check('actual frontend retries preserve original request/session and reject truncated SSE', async () => {
  const source = await readFile(join(ROOT, 'app/web/app.js'), 'utf8')
  assert.match(source, /runTurn\(turn.sentText, turn.request\)/)
  const body = source.slice(source.indexOf('async function runTurn ('), source.indexOf('\nfunction handleEvent ('))
  const sent = [], turns = [], errors = []
  let truncated = false
  const sandbox = {
    crypto: { randomUUID }, busy: false, sessionId: 'original-session', sendEl: {}, inputEl: { focus() {} },
    toast() {}, newBotTurn() { const turn = {}; turns.push(turn); return turn },
    setProgress() {}, clearProgress() {}, errorInto(_turn, error) { errors.push(error) },
    handleEvent(_turn, event) { if (event.type === 'session') sandbox.sessionId = event.sessionId },
    TextDecoder, performance,
    async fetch(_url, options) {
      sent.push(JSON.parse(options.body)); let read = false
      const text = 'data: {"type":"session","sessionId":"new-session"}\n\n'
        + (truncated ? '' : 'data: {"type":"done"}\n\n')
      return { ok: true, body: { getReader() { return { async read() {
        if (read) return { done: true }; read = true
        return { done: false, value: new TextEncoder().encode(text) }
      } } } } }
    },
  }
  vm.createContext(sandbox); vm.runInContext(body, sandbox)
  await sandbox.runTurn('same'); await sandbox.runTurn('same', turns[0].request)
  assert.deepEqual(sent[0], sent[1]); assert.equal(sent[1].sessionId, 'original-session')
  truncated = true; await sandbox.runTurn('interrupted')
  assert.match(errors.at(-1), /回复中断/)
})
assert.deepEqual(inputHashes(ROOT), before)
console.log(`chat request checks: ${passed}/${passed}; source unchanged: true; synthetic engine, no model/network service calls`)
console.log('retained fixtures: ' + dir)
