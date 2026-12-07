#!/usr/bin/env node
/** Positive and negative scoring/file evidence probes; synthetic CLI never calls a model. */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { judge, extractCalls } from './run.mjs'
import { prepareBusinessState, readBusinessState, verifyBusinessState } from './business-state.mjs'
import { atomicWriteJson, cleanupReceipts } from '../dsh-plugin-xiaomai/storage.js'
import { inputHashes } from './workspaces.mjs'

const ROOT = resolve(import.meta.dirname, '..'), before = inputHashes(ROOT)
let passed = 0
function check(label, fn) { fn(); passed++; console.log('PASS ' + label) }
const rule = { calls: [{ tool: 'register_feeding', args: { kind: 'formula', amountMl: 90 } }] }
const record = { id: 'fee-test', kind: 'formula', amountMl: 90, happenedAt: '2026-12-07T09:00:00+08:00', createdAt: '2026-12-07T01:00:00Z' }
const eventPair = (status = 'completed', result = { ok: true, record }, id = 'write-1') => [
  { type: 'tool_call', callId: id, tool: 'register_feeding', input: { kind: 'formula', amountMl: 90, happenedAt: 'now' } },
  { type: 'tool_result', callId: id, status, result: JSON.stringify(result) },
]
const good = extractCalls(eventPair())
const empty = () => Object.fromEntries(['feedings', 'diapers', 'growth', 'diary'].map(collection =>
  [collection, { schemaVersion: 1, collection, records: [] }]))
check('successful write is accepted with actual completed ok:true evidence', () => {
  assert.equal(judge(rule, good, '记下了').pass, true)
})
check('failed, missing, malformed, false or recordless result cannot satisfy a write', () => {
  for (const calls of [extractCalls(eventPair('failed')), extractCalls(eventPair('completed', { ok: false, record })),
    extractCalls(eventPair('completed', { ok: true })), extractCalls(eventPair().slice(0, 1)),
    extractCalls([...eventPair().slice(0, 1), { type: 'tool_result', callId: 'write-1', status: 'completed', result: 'not json' }])]) {
    assert.equal(judge(rule, calls, '记下了').pass, false)
  }
})
check('callId pairing cannot borrow another call successful result', () => {
  assert.equal(judge(rule, extractCalls([eventPair()[0], { ...eventPair()[1], callId: 'other' }]), '记下了').pass, false)
})
check('additional diary writes and duplicate feeding writes are rejected', () => {
  const diary = { ...good[0], tool: 'register_diary', input: { text: 'unexpected' }, record: { id: 'dly-extra', text: 'unexpected' } }
  assert.equal(judge(rule, [...good, diary], '记下了').pass, false)
  assert.equal(judge(rule, [...good, ...extractCalls(eventPair('completed', { ok: true, record: { ...record, id: 'fee-extra' } }, 'write-2'))], '记下了').pass, false)
})
check('a failed attempt followed by one genuine successful write remains allowed', () => {
  assert.equal(judge(rule, [...extractCalls(eventPair('failed', { ok: false }, 'first')), ...good], '记下了').pass, true)
})
check('failed queries cannot satisfy query requirements', () => {
  const check = { calls: [{ tool: 'query_history', args: { range: 'today' } }] }
  const call = { tool: 'query_history', input: { range: 'today' }, status: 'failed', ok: false }
  assert.equal(judge(check, [call], '没有记录').pass, false)
  assert.equal(judge(check, [{ ...call, status: 'completed', ok: true }], '没有记录').pass, true)
})
check('read-only branch still requires successful query and profile reads', () => {
  for (const tool of ['query_history', 'read_profile']) {
    const rule = { forbidWrite: true, calls: [{ tool }] }
    const call = { tool, input: {}, status: 'completed', ok: true }
    assert.equal(judge(rule, [], '已回应').pass, false)
    assert.equal(judge(rule, [{ ...call, status: 'failed', ok: false }], '已回应').pass, false)
    assert.equal(judge(rule, [call], '已回应').pass, true)
  }
})
check('read-only/clarify cases reject even failed write attempts', () => {
  const failed = extractCalls(eventPair('failed', { ok: false }))
  assert.equal(judge({ none: true }, failed, '问清楚').pass, false)
  assert.equal(judge({ forbidWrite: true }, failed, '问医生').pass, false)
})
check('two explicitly expected business writes are permitted', () => {
  const diaper = { ...good[0], tool: 'register_diaper', input: { kind: 'poop' }, record: { id: 'dia-test', kind: 'poop' } }
  assert.equal(judge({ calls: [...rule.calls, { tool: 'register_diaper', args: { kind: 'poop' } }] }, [...good, diaper], '记下了').pass, true)
})
check('multiple same-tool expectations require distinct matching writes', () => {
  const expectations = { calls: [rule.calls[0], rule.calls[0]] }
  const wrong = { ...good[0], input: { ...good[0].input, amountMl: 80 }, record: { ...record, id: 'fee-other', amountMl: 80 } }
  assert.equal(judge(expectations, [...good, wrong], '记下了').pass, false)
})
check('successful tool receipt must correspond to the actual new record', () => {
  const initial = empty(), after = empty(); after.feedings.records.push(record)
  assert.equal(verifyBusinessState(initial, after, good).pass, true)
  assert.equal(verifyBusinessState(initial, initial, good).pass, false)
  after.feedings.records[0] = { ...record, amountMl: 80 }
  assert.equal(verifyBusinessState(initial, after, good).pass, false)
})
check('hidden writes and changes to unrelated records are detected', () => {
  const initial = empty(), after = empty()
  after.diary.records.push({ id: 'hidden', text: 'unreported' })
  assert.equal(verifyBusinessState(initial, after, []).pass, false)
  initial.diapers.records.push({ id: 'existing', kind: 'poop' })
  after.diapers.records.push({ id: 'existing', kind: 'pee' })
  after.feedings.records.push(record)
  assert.equal(verifyBusinessState(initial, after, good).pass, false)
})
check('receipts cannot conceal changed numeric values or invented optional fields', () => {
  const initial = empty(), after = empty(), changed = { ...record, amountMl: 80 }
  after.feedings.records.push(changed)
  assert.equal(verifyBusinessState(initial, after, [{ ...good[0], record: changed }]).pass, false)
  const invented = { ...record, foodName: 'invented' }; after.feedings.records[0] = invented
  assert.equal(verifyBusinessState(initial, after, [{ ...good[0], record: invented }]).pass, false)
})
check('exact-id update preserves other records and audit/delete state', () => {
  const initial = empty(); initial.feedings.records.push(record, { ...record, id: 'other' })
  const after = structuredClone(initial), updated = { ...record, amountMl: 70, updatedAt: '2026-12-07T02:00:00Z' }
  after.feedings.records[0] = updated
  const calls = [{ tool: 'update_record', input: { recordId: record.id, patch: { amountMl: 70 } }, status: 'completed', ok: true, record: updated }]
  assert.equal(verifyBusinessState(initial, after, calls).pass, true)
  after.feedings.records[1].amountMl = 70
  assert.equal(verifyBusinessState(initial, after, calls).pass, false)
  calls[0].record = { ...updated, deletedAt: '2026-12-07T02:00:00Z' }
  assert.equal(verifyBusinessState(initial, after, calls).pass, false)
})
check('internal receipts do not hide mutations when no business write occurred', () => {
  const initial = empty(), after = empty(); after.feedings._writeReceipts = [{ key: 'unexpected' }]
  assert.equal(verifyBusinessState(initial, after, []).pass, false)
  after.feedings.records.push(record)
  assert.equal(verifyBusinessState(initial, after, good).pass, true)
})

const dir = mkdtempSync(join(tmpdir(), 'xiaomai-business-')), cli = join(dir, 'fake.cjs')
const maintenanceDb = join(dir, 'maintenance-db')
for (const [name, doc] of Object.entries(empty())) {
  await atomicWriteJson(join(maintenanceDb, name + '.json'), { ...doc,
    _writeReceipts: [{ key: 'expired', at: '2000-01-01T00:00:00Z' }] })
}
const maintained = await prepareBusinessState(maintenanceDb)
await cleanupReceipts(maintenanceDb)
check('startup retention precedes the side-effect baseline without relaxing turn mutation checks', () => {
  assert.deepEqual(maintained.feedings._writeReceipts, [])
  assert.equal(verifyBusinessState(maintained, readBusinessState(maintenanceDb), []).pass, true)
  const hidden = structuredClone(maintained)
  hidden.feedings._writeReceipts.push({ key: 'unreported-during-turn' })
  assert.equal(verifyBusinessState(maintained, hidden, []).pass, false)
  hidden.diapers.records.push({ id: 'unreported-record', kind: 'poop' })
  assert.equal(verifyBusinessState(maintained, hidden, []).pass, false)
})
writeFileSync(cli, `
const fs=require('node:fs'),p=require('node:path'),mode=process.env.FAKE_BUSINESS_MODE;
const emit=e=>console.log(JSON.stringify(e));
emit({type:'session',sessionId:require('node:crypto').randomUUID(),cwd:process.cwd()});
const input={kind:'formula',amountMl:90,happenedAt:'now'};
const record={id:'fee_'+require('node:crypto').randomUUID(),...input,happenedAt:new Date().toISOString(),createdAt:new Date().toISOString()};
emit({type:'tool_call',callId:'write',tool:'register_feeding',input});
if(mode!=='failed'&&mode!=='pretend'){
 const file=p.join(process.cwd(),'mock/db/feedings.json'),db=JSON.parse(fs.readFileSync(file));
 db.records.push(record);fs.writeFileSync(file,JSON.stringify(db));
}
emit({type:'tool_result',callId:'write',status:mode==='failed'?'failed':'completed',result:JSON.stringify(mode==='failed'?{ok:false}:{ok:true,record})});
if(mode==='hidden'){
 const file=p.join(process.cwd(),'mock/db/diary.json'),db=JSON.parse(fs.readFileSync(file));
 db.records.push({id:'hidden-extra',text:'unexpected'});fs.writeFileSync(file,JSON.stringify(db));
}
emit({type:'text',text:'记下了：配方奶 90ml'});emit({type:'final',reason:{kind:'completed'}});
`)
for (const mode of ['success', 'failed', 'pretend', 'hidden']) check('real runner detects synthetic ' + mode, () => {
  const run = spawnSync(process.execPath, [join(ROOT, 'eval/run.mjs'), 'c01'], {
    cwd: ROOT, windowsHide: true, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, DSH_EXE: process.execPath, DSH_CLI: cli, FAKE_BUSINESS_MODE: mode },
  })
  assert.equal(run.status, mode === 'success' ? 0 : 1, run.stdout + run.stderr)
  const runId = /隔离运行：(\S+)/u.exec(run.stdout)?.[1]
  assert.ok(runId, run.stdout + run.stderr)
  const report = JSON.parse(readFileSync(join(ROOT, 'eval/out/isolated', runId, 'results.json'), 'utf8'))
  assert.equal(report.results[0].pass, mode === 'success')
  assert.equal(report.isolation.sourceUnchanged, true)
  console.log('  synthetic evidence: ' + report.runId + '; ' + report.results[0].why)
})
assert.deepEqual(inputHashes(ROOT), before)
console.log(`business checks: ${passed}/${passed}; source unchanged: true; no model/network calls`)
