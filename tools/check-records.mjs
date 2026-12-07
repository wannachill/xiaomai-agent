#!/usr/bin/env node
/** Actual handlers + installed SDK, private databases only. No model/network calls. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { inputHashes } from '../eval/workspaces.mjs'

const SELF = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(SELF), '..')
const EXE = process.env.DSH_EXE || 'D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe'
if (!process.argv.includes('--runtime')) {
  const run = spawnSync(EXE, ['--expose-internals', SELF, '--runtime'], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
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
const before = inputHashes(ROOT)
const dir = await mkdtemp(join(tmpdir(), 'xiaomai-records-'))
const { insertRecord, updateRecord } = await import('../dsh-plugin-xiaomai/records.js')
const { ToolArgsError } = await import('@deepseek-ai/dsh-tools')
let passed = 0
async function check(label, fn) { await fn(); passed++; console.log('PASS ' + label) }
const at = '2026-12-07T09:00:00+08:00'
const feeding = (await insertRecord('register_feeding', { kind: 'formula', amountMl: 90, happenedAt: at }, dir)).record
async function rejectsUnchanged(id, patch, collection = 'feedings') {
  const file = join(dir, collection + '.json')
  const bytes = await readFile(file)
  await assert.rejects(updateRecord({ recordId: id, patch }, dir), ToolArgsError)
  assert.deepEqual(await readFile(file), bytes, 'rejection must leave bytes unchanged')
}
await check('exact-id correction succeeds and retains audit identity', async () => {
  const { record } = await updateRecord({ recordId: feeding.id, patch: { amountMl: 70 }, reason: '记错了' }, dir)
  assert.equal(record.amountMl, 70); assert.equal(record.id, feeding.id)
  assert.equal(record.createdAt, feeding.createdAt); assert.ok(record.updatedAt)
})
for (const [label, patch] of [
  ['negative', { amountMl: -90 }], ['over maximum', { amountMl: 501 }],
  ['wrong type', { amountMl: '90' }], ['invalid enum', { kind: 'not_a_kind' }],
  ['unknown field', { unrelatedField: 'unexpected' }], ['cross-type field', { color: 'yellow' }],
  ['audit createdAt', { createdAt: at }], ['audit updatedAt', { updatedAt: at }],
  ['null value', { amountMl: null }], ['empty patch', {}],
  ['solid without foodName', { kind: 'solid' }],
]) await check(label + ' patch is rejected without writing', () => rejectsUnchanged(feeding.id, patch))
await check('merged conditional requirement accepts complete solid correction', async () => {
  const { record } = await updateRecord({ recordId: feeding.id, patch: { kind: 'solid', foodName: '南瓜泥' } }, dir)
  assert.equal(record.foodName, '南瓜泥')
})
const growth = (await insertRecord('register_growth', { metric: 'weight', value: 7.3, unit: 'kg', measuredAt: at }, dir)).record
await check('growth positive value and metric/unit relation are enforced', async () => {
  for (const patch of [{ value: 0 }, { unit: 'cm' }, { metric: 'height' }]) await rejectsUnchanged(growth.id, patch, 'growth')
  assert.equal((await updateRecord({ recordId: growth.id, patch: { value: 7300, unit: 'g' } }, dir)).record.unit, 'g')
})
const diaper = (await insertRecord('register_diaper', { kind: 'poop', happenedAt: at }, dir)).record
await check('optional diaper fields remain optional and enums are checked', async () => {
  await rejectsUnchanged(diaper.id, { texture: 'normal' }, 'diapers')
  assert.equal((await updateRecord({ recordId: diaper.id, patch: { color: 'green' } }, dir)).record.texture, undefined)
})
await check('immutable id and deleted state remain protected', async () => {
  for (const field of ['id', 'deletedAt', 'deletedReason']) {
    await assert.rejects(updateRecord({ recordId: feeding.id, patch: { [field]: 'forbidden' } }, dir), /不能修改/)
  }
})
assert.deepEqual(inputHashes(ROOT), before)
console.log(`record checks: ${passed}/${passed}; source unchanged: true; no model calls`)
console.log('retained fixtures: ' + dir)
