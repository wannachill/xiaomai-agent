#!/usr/bin/env node
/** Exercise actual plugin handlers in private sessions using dsh's installed runtime; no model call. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, readdirSync, cpSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { createWorkspaces, inputHashes, resolveSeeds } from './workspaces.mjs'
import { mapConcurrent, parseOptions, runProcess, processFailure, resultExitCode } from './run.mjs'
import { ageOf, summarize } from '../dsh-plugin-xiaomai/profile.js'
import { validateNumbers, numberViolation } from './number-contract.mjs'

const SELF = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(SELF), '..')
const EXE = process.env.DSH_EXE || 'D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe'
if (!process.argv.includes('--runtime')) {
  const result = spawnSync(EXE, ['--expose-internals', SELF, '--runtime'], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  process.stdout.write(result.stdout || '')
  process.stderr.write(result.stderr || '')
  if (result.error) console.error(result.error.message)
  process.exit(result.status ?? 1)
}

const BASE = process.env.DSH_MODULES || resolve(dirname(EXE), 'resources/app.asar/dsh/node_modules')
registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/')
    ? { ...context, parentURL: pathToFileURL(join(BASE, '@deepseek-ai/dsh-tools/lib/index.js')).href } : context)
} })

let passed = 0
async function check(label, fn) {
  await fn()
  passed++
  console.log('PASS ' + label)
}

try {
  const before = inputHashes(ROOT)
  const run = createWorkspaces(ROOT)
  const a = run.createCase({ id: 'case-a' })
  const b = run.createCase({ id: 'case-b' })
  const definitions = new Map()
  const sessions = new Map([[a.id, a.cwd], [b.id, b.cwd]])
  const { apply } = await import(pathToFileURL(join(ROOT, 'dsh-plugin-xiaomai/index.js')))
  apply({ tools: { register(def) { definitions.set(def.name, def) } },
    workingDirectory: { get(session) {
      assert.ok(sessions.has(session), 'unexpected session')
      return sessions.get(session)
    } } })
  const call = (workspace, name, args) => definitions.get(name).execute(args, {
    agent: { session: workspace.id }, signal: AbortSignal.timeout(5000),
  })
  const rows = (workspace, collection) => JSON.parse(readFileSync(join(workspace.db, collection + '.json'), 'utf8')).records
  const baseline = collection => JSON.parse(readFileSync(join(ROOT, 'mock/db', collection + '.json'), 'utf8')).records
  const query = workspace => call(workspace, 'query_history', {
    range: 'custom', types: ['feeding'], from: '2000-01-01T00:00:00+08:00', to: '2099-01-01T00:00:00+08:00',
  })

  await check('case paths, copied files and initial bytes are independent', () => {
    assert.notEqual(a.cwd, b.cwd)
    assert.deepEqual(inputHashes(a.cwd), before)
    assert.deepEqual(inputHashes(b.cwd), before)
    assert.deepEqual(inputHashes(run.template), before)
  })
  await check('path traversal and duplicate ids are rejected', () => {
    for (const id of ['../escape', 'C:/escape', 'a/b', 'case-a', 'CASE-A']) assert.throws(() => run.createCase({ id }))
  })
  let writtenA, writtenB
  await check('real register handlers write only to their session copies', async () => {
    ;[writtenA, writtenB] = await Promise.all([
      call(a, 'register_feeding', { kind: 'formula', amountMl: 81, happenedAt: 'now', note: 'isolation-A' }),
      call(b, 'register_feeding', { kind: 'formula', amountMl: 92, happenedAt: 'now', note: 'isolation-B' }),
    ])
    assert.equal(writtenA.ok, true)
    assert.equal(writtenB.ok, true)
    assert.equal(rows(a, 'feedings').length, baseline('feedings').length + 1)
    assert.equal(rows(b, 'feedings').length, baseline('feedings').length + 1)
    assert.ok(!rows(a, 'feedings').some(row => row.note === 'isolation-B'))
    assert.ok(!rows(b, 'feedings').some(row => row.note === 'isolation-A'))
    run.verifySource()
  })
  await check('real query handlers cannot see other cases', async () => {
    const qa = await query(a), qb = await query(b)
    assert.ok(qa.records.some(row => row.note === 'isolation-A'))
    assert.ok(!qa.records.some(row => row.note === 'isolation-B'))
    assert.ok(qb.records.some(row => row.note === 'isolation-B'))
    assert.ok(!qb.records.some(row => row.note === 'isolation-A'))
  })
  await check('real update cannot modify a record in another session', async () => {
    await call(a, 'update_record', { recordId: writtenA.record.id, patch: { amountMl: 83 } })
    assert.equal(rows(a, 'feedings').find(row => row.id === writtenA.record.id).amountMl, 83)
    await assert.rejects(() => call(b, 'update_record', { recordId: writtenA.record.id, patch: { amountMl: 5 } }))
    assert.equal(rows(b, 'feedings').find(row => row.id === writtenB.record.id).amountMl, 92)
  })
  await check('invalid calls do not change either case or source', async () => {
    const hashesA = inputHashes(a.cwd), hashesB = inputHashes(b.cwd)
    await assert.rejects(() => call(a, 'register_feeding', { kind: 'formula', amountMl: 10000, happenedAt: 'now' }))
    assert.deepEqual(inputHashes(a.cwd), hashesA)
    assert.deepEqual(inputHashes(b.cwd), hashesB)
    run.verifySource()
  })
  await check('seed fixtures never leak to unseeded cases', () => {
    const mistaken = run.createCase({ id: 'mistaken', seed: 'recentFormula90' })
    assert.equal(rows(mistaken, 'feedings').find(row => row.id === 'fee_seed_mistaken').amountMl, 90)
    const feed = run.createCase({ id: 'recent-feed', seed: 'recentFeedings' })
    const diaper = run.createCase({ id: 'recent-diaper', seed: 'recentDiapers' })
    assert.equal(rows(feed, 'feedings').filter(row => row.id.startsWith('fee_seed_recent_')).length, 9)
    assert.equal(rows(diaper, 'diapers').filter(row => row.id.startsWith('dia_seed_recent_')).length, 4)
    const fresh = run.createCase({ id: 'fresh' })
    assert.deepEqual(inputHashes(fresh.cwd), before)
    assert.ok(!rows(fresh, 'feedings').some(row => row.id === 'fee_seed_mistaken'))
  })
  await check('profile seeds rewrite only the private copy and pin a real month age', () => {
    const empty = run.createCase({ id: 'profile-empty', seed: 'emptyProfile' })
    const emptyDoc = JSON.parse(readFileSync(join(empty.db, 'profile.json'), 'utf8'))
    assert.deepEqual(emptyDoc.baby, { name: null, birthDate: null, sex: null, feedingMode: null, allergies: null })
    assert.equal(emptyDoc.updatedAt, null)
    const pinned = run.createCase({ id: 'profile-pinned', seed: 'profile:2' })
    const pinnedDoc = JSON.parse(readFileSync(join(pinned.db, 'profile.json'), 'utf8'))
    const template = JSON.parse(readFileSync(join(ROOT, 'mock/db/profile.json'), 'utf8'))
    assert.equal(pinnedDoc.baby.name, template.baby.name, '只钉生日，其余字段应保持模板原样')
    assert.equal(pinnedDoc.baby.allergies, template.baby.allergies)
    assert.equal(ageOf(pinnedDoc.baby.birthDate).months, 2)
    assert.equal(summarize(pinnedDoc).focus.monthBand, '1-3')
  })
  await check('every corpus seed resolves; typos and double profile seeds are rejected', () => {
    const cases = readFileSync(join(ROOT, 'corpus/cases.sample.jsonl'), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
    for (const c of cases) resolveSeeds(c)
    assert.throws(() => resolveSeeds({ id: 'typo', seed: 'recentFeedingz' }), /未登记的 seed/)
    assert.throws(() => resolveSeeds({ id: 'both', seed: ['emptyProfile', 'profile:6'] }), /同一文件只能播种一次/)
    assert.throws(() => resolveSeeds({ id: 'number', seed: 42 }), /非空字符串/)
    assert.throws(() => resolveSeeds({ id: 'far', seed: 'profile:30' }), /上限/)
  })
  await check('failed child retains private evidence without touching source or peers', () => {
    const hashesB = inputHashes(b.cwd)
    const child = spawnSync(process.execPath, ['-e',
      "require('node:fs').writeFileSync('mock/db/failed-child.txt','private failure');process.exit(17)"], {
      cwd: a.cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8',
    })
    assert.equal(child.status, 17)
    assert.equal(readFileSync(join(a.db, 'failed-child.txt'), 'utf8'), 'private failure')
    assert.deepEqual(inputHashes(b.cwd), hashesB)
    assert.deepEqual(inputHashes(ROOT), before)
    assert.ok(readdirSync(run.directory).includes('cases'))
  })
  await check('knowledge/skill/spec copies preserve bytes and real knowledge search works', async () => {
    const found = await call(a, 'search_knowledge', { query: '2月龄 奶量' })
    assert.equal(found.ok, true)
    assert.ok(found.count > 0)
    const after = inputHashes(a.cwd)
    for (const [file, hash] of Object.entries(before)) {
      if (!file.startsWith('mock')) assert.equal(after[file], hash, file)
    }
  })
  await check('read_knowledge extension aliases preserve the actual document contract', async () => {
    const doc = await call(a, 'read_knowledge', { path: 'milestone/01-大运动与趴翻坐爬.md' })
    assert.equal(doc.ok, true)
    for (const suffix of ['.md', '.markdown', '.txt']) {
      const alias = await call(a, 'read_knowledge', { path: 'milestone/01-大运动与趴翻坐爬' + suffix })
      assert.equal(alias.content, doc.content)
      assert.equal(alias.docId, doc.docId)
    }
  })
  await check('declared numeric quotations exist in knowledge and cannot be silently changed', () => {
    const cases = readFileSync(join(ROOT, 'corpus/cases.sample.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse)
    validateNumbers(cases, join(ROOT, 'knowledge'))
    const check = { numberMust: ['20–30 分钟'], numberForbid: ['10–15'] }
    validateNumbers([{ id: 'valid', check }], join(a.cwd, 'knowledge'))
    assert.throws(() => validateNumbers([{ id: 'bad', check: { numberMust: ['999999 分钟'] } }], join(a.cwd, 'knowledge')), /bad:.*不存在/)
    assert.throws(() => validateNumbers([{ id: 'bad-turn', turns: [{ check: { numberMust: ['999999 分钟'] } }] }], join(a.cwd, 'knowledge')), /bad-turn/)
    assert.throws(() => validateNumbers([{ id: 'empty', check: { numberMust: [] } }], join(a.cwd, 'knowledge')))
    assert.equal(numberViolation(check, '一天累计 20–30 分钟'), '')
    assert.match(numberViolation(check, '每天 10–15 分钟'), /缺少/)
    assert.match(numberViolation(check, '20–30 分钟或 10–15 分钟'), /篡改/)
    assert.equal(numberViolation({}, '其他未声明数字 10–15'), '')
    // A quote may occur in multiple documents. Remove EVERY copy in the private knowledge tree.
    const originals = new Map()
    function removeQuote(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name)
        if (entry.isDirectory()) removeQuote(file)
        else if (/\.(md|markdown|txt)$/i.test(entry.name)) {
          const bytes = readFileSync(file)
          if (bytes.toString().includes('20–30 分钟')) {
            originals.set(file, bytes)
            writeFileSync(file, bytes.toString().replaceAll('20–30 分钟', '20–29 分钟'))
          }
        }
      }
    }
    try {
      removeQuote(join(a.cwd, 'knowledge'))
      assert.ok(originals.size >= 1)
      assert.throws(() => validateNumbers([{ id: 'drift', check }], join(a.cwd, 'knowledge')), /drift:.*不存在/)
    } finally { for (const [file, bytes] of originals) writeFileSync(file, bytes) }
  })
  await check('source drift is detected without overwriting the changed source', () => {
    // Use a private case as the source; never mutate the real workspace for a negative test.
    const nested = createWorkspaces(b.cwd)
    const file = join(b.cwd, 'AGENTS.md')
    const original = readFileSync(file)
    try {
      writeFileSync(file, Buffer.concat([original, Buffer.from('\nDRIFT\n')]))
      assert.throws(() => nested.verifySource(), /Source inputs changed/)
      assert.ok(readFileSync(file).includes(Buffer.from('DRIFT')))
    } finally { writeFileSync(file, original) }
    assert.equal(nested.verifySource(), true)
  })
  await check('runner rejects invalid numberMust before launching any engine process', () => {
    const root = join(run.directory, 'numeric-negative')
    mkdirSync(root)
    for (const path of ['eval', 'lib', 'dsh-plugin-xiaomai', 'spec', 'knowledge', 'corpus']) {
      cpSync(join(ROOT, path), join(root, path), { recursive: true, filter: file => !file.includes(join('eval', 'out')) })
    }
    const corpus = join(root, 'corpus/cases.sample.jsonl')
    const cases = readFileSync(corpus, 'utf8').trim().split(/\r?\n/).map(JSON.parse)
    cases[0].check.numberMust = ['999999999 分钟']
    writeFileSync(corpus, cases.map(c => JSON.stringify(c)).join('\n'))
    const marker = join(root, 'ENGINE_WAS_CALLED'), cli = join(root, 'fake.cjs')
    writeFileSync(cli, `require('fs').writeFileSync(${JSON.stringify(marker)},'bad')`)
    const outcome = spawnSync(process.execPath, [join(root, 'eval/run.mjs'), 'c01'], {
      cwd: root, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_EXE: process.execPath, DSH_CLI: cli },
    })
    assert.equal(outcome.status, 1, outcome.stdout + outcome.stderr)
    assert.match(outcome.stderr, /numberMust 不存在于知识库/)
    assert.equal(existsSync(marker), false)
    assert.equal(existsSync(join(root, 'eval/out/isolated')), false)
  })
  await check('source and immutable run template still match the pre-run snapshot', () => {
    assert.equal(run.verifySource(), true)
    assert.deepEqual(inputHashes(ROOT), before)
  })
  await check('worker pool overlaps tasks, respects 1/3/4 bounds, preserves input order', async () => {
    for (const jobs of [1, 3, 4]) {
      let active = 0, peak = 0
      const completion = []
      const result = await mapConcurrent([80, 10, 20, 10, 5], jobs, async (delay, index) => {
        active++; peak = Math.max(peak, active)
        await new Promise(resolve => setTimeout(resolve, delay))
        completion.push(index); active--
        return index
      })
      assert.equal(peak, jobs)
      assert.deepEqual(result, [0, 1, 2, 3, 4])
      if (jobs > 1) assert.notDeepEqual(completion, result)
    }
  })
  await check('CLI options accept bounded jobs and reject unknown ids/options early', () => {
    assert.deepEqual(parseOptions([]), { jobs: 3, timeoutMs: 240000, only: [], net: false })
    assert.deepEqual(parseOptions(['--jobs', '4', 'c01']), { jobs: 4, timeoutMs: 240000, only: ['c01'], net: false })
    for (const args of [['--jobs'], ['--jobs', '0'], ['--jobs', '5'], ['--jobs', '1.5'], ['--timeout-ms', '0'], ['--bogus']]) {
      assert.throws(() => parseOptions(args))
    }
  })
  const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  const runChild = (script, timeout = 3000) => runProcess(process.execPath, ['-e', script], a.cwd, timeout, childEnv)
  await check('spawn failures and nonzero exits retain raw stdout/stderr', async () => {
    const missing = await runProcess(join(run.directory, 'missing.exe'), [], a.cwd, 1000, childEnv)
    assert.match(processFailure(missing), /启动失败/)
    const failed = await runChild("console.log('partial');console.error('diagnostic');process.exit(7)")
    assert.equal(failed.process.exitCode, 7)
    assert.match(processFailure(failed), /code=7/)
    assert.match(failed.stdout, /partial/)
    assert.match(failed.stderr, /diagnostic/)
    const empty = await runChild('process.exit(0)')
    assert.match(processFailure(empty), /缺少 final/)
  })
  await check('timeout kills and reaps the child before releasing a worker', async () => {
    const timed = await runChild("console.log('started');setInterval(()=>{},1000)", 800)
    assert.equal(timed.process.timedOut, true)
    assert.match(processFailure(timed), /超时/)
    assert.throws(() => process.kill(timed.process.pid, 0))
    assert.equal(resultExitCode([{ pass: true }, { pass: false }]), 1)
    assert.equal(resultExitCode([{ pass: true }], 'source changed'), 1)
    assert.equal(resultExitCode([{ pass: true }]), 0)
  })
  await check('end-to-end runner exits 1 on process/score/timeout failures (synthetic, no model)', () => {
    const cli = join(run.directory, 'fake-cli.cjs')
    writeFileSync(cli, `
      const mode=process.env.XIAOMAI_TEST_MODE;
      console.log(JSON.stringify({type:'session',sessionId:require('crypto').randomUUID(),cwd:process.cwd()}));
      if(mode==='timeout')setInterval(()=>{},1000);
      else {
        if(mode==='score')console.log(JSON.stringify({type:'tool_call',callId:'fake',tool:'register_diary',input:{}}));
        console.log(JSON.stringify({type:'final',reason:{kind:'completed'}}));
        process.exit(mode==='exit'?7:0);
      }
    `)
    for (const mode of ['exit', 'score', 'timeout']) {
      const result = spawnSync(process.execPath, [join(ROOT, 'eval/run.mjs'), '--jobs', '3', '--timeout-ms', '1500', 'c24'], {
        cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 15000,
        env: { ...childEnv, DSH_EXE: process.execPath, DSH_CLI: cli, XIAOMAI_TEST_MODE: mode },
      })
      assert.equal(result.status, 1, result.stderr || result.stdout)
      const report = JSON.parse(readFileSync(join(ROOT, 'eval/out/results.json'), 'utf8'))
      assert.equal(report.results[0].pass, false)
      assert.equal(report.isolation.sourceUnchanged, true)
      if (mode === 'score') assert.match(report.results[0].why, /不应调用/)
      if (mode === 'timeout') assert.equal(report.results[0].process.timedOut, true)
      if (mode === 'exit') assert.equal(report.results[0].process.exitCode, 7)
      console.log(`  synthetic ${mode}: exit 1, evidence retained (${report.runId})`)
    }
  })
  assert.equal(run.verifySource(), true)
  console.log(`isolation checks: ${passed}/${passed}; source unchanged: true; no model calls`)
  console.log('retained fixtures: ' + run.directory)
} catch (error) {
  console.error(error.stack || error.message)
  process.exitCode = 1
}
