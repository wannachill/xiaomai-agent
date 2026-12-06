#!/usr/bin/env node
/** Read-only live-run budget check. Never retries, changes scoring, or calls a model. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '../eval/run.mjs'

export function summarizePerformance(report, budgetMs = 60000) {
  assert.ok(Number.isSafeInteger(budgetMs) && budgetMs > 0, 'budget must be a positive integer')
  assert.ok(Number.isInteger(report.jobs) && report.jobs >= 1 && report.jobs <= 4, 'jobs must be 1..4')
  assert.ok(Number.isFinite(report.wallMs) && report.wallMs >= 0, 'missing wallMs')
  assert.ok(Array.isArray(report.results) && report.results.length > 0, 'missing results')
  const rows = report.results
  for (const row of rows) {
    assert.ok(Number.isFinite(row.durationMs) && row.durationMs >= 0, 'missing durationMs: ' + row.id)
  }
  const functionalPass = rows.every(row => row.pass === true && row.process?.exitCode === 0
    && row.process.timedOut === false && !row.process.signal && !row.process.spawnError && !row.error)
  const unique = key => rows.every(row => typeof row[key] === 'string' && row[key].length > 0)
    && new Set(rows.map(row => row[key])).size === rows.length
  const isolationPass = report.isolation?.sourceUnchanged === true
    && unique('id') && unique('sessionId') && unique('workspace')
  const observedWorkMs = rows.reduce((sum, row) => sum + row.durationMs, 0)
  const longestMs = Math.max(...rows.map(row => row.durationMs))
  // Conditional lower bound: holds these observed per-case durations constant.
  // It is not a forecast; changing contention/service latency changes the durations.
  const observedFloorMs = Math.ceil(Math.max(longestMs, observedWorkMs / report.jobs))
  const timed = rows.filter(row => {
    const t = row.process?.timing
    return t && Number.isFinite(t.sessionMs) && Number.isFinite(t.finalMs)
      && 0 <= t.sessionMs && t.sessionMs <= t.finalMs && t.finalMs <= row.process.durationMs
  })
  const mean = pick => timed.length ? Math.round(timed.reduce((sum, row) => sum + pick(row), 0) / timed.length) : null
  const budgetPass = report.wallMs <= budgetMs
  return {
    runId: report.runId, total: rows.length, passed: rows.filter(row => row.pass === true).length,
    jobs: report.jobs, wallMs: report.wallMs, budgetMs, functionalPass, isolationPass, budgetPass,
    pass: functionalPass && isolationPass && budgetPass, observedWorkMs, observedFloorMs,
    maxSchedulingSavingMs: Math.max(0, report.wallMs - observedFloorMs),
    timedCases: timed.length, timingCoverage: timed.length + '/' + rows.length,
    meanBeforeSessionMs: mean(row => row.process.timing.sessionMs),
    meanSessionToFinalMs: mean(row => row.process.timing.finalMs - row.process.timing.sessionMs),
    meanAfterFinalMs: mean(row => row.process.durationMs - row.process.timing.finalMs),
  }
}

async function selfTest() {
  let checks = 0
  const fixture = () => ({
    runId: 'synthetic-not-live', jobs: 2, wallMs: 22000, isolation: { sourceUnchanged: true },
    results: [8000, 9000, 10000, 11000].map((durationMs, i) => ({
      id: String(i), sessionId: 'session-' + i, workspace: 'private-' + i, pass: true, durationMs,
      process: { exitCode: 0, timedOut: false, signal: null, spawnError: '', durationMs,
        timing: { sessionMs: 3000, finalMs: durationMs - 100 } },
    })),
  })
  function check(label, fn) { fn(); checks++; console.log('PASS ' + label) }
  check('budget and conditional scheduling bound are independent of functional score', () => {
    const summary = summarizePerformance(fixture(), 20000)
    assert.equal(summary.functionalPass, true)
    assert.equal(summary.budgetPass, false)
    assert.equal(summary.pass, false)
    assert.equal(summary.observedFloorMs, 19000)
    assert.equal(summary.maxSchedulingSavingMs, 3000)
    assert.equal(summary.meanBeforeSessionMs, 3000)
    assert.equal(summary.meanSessionToFinalMs, 6400)
    assert.equal(summary.meanAfterFinalMs, 100)
    assert.equal(summarizePerformance(fixture(), 22000).pass, true)
  })
  check('failed/missing process and source/session/workspace drift cannot pass a time budget', () => {
    for (const mutate of [
      r => { r.results[0].pass = false },
      r => { r.results[0].process.exitCode = 1 },
      r => { r.results[0].process.timedOut = true },
      r => { delete r.results[0].process },
      r => { r.isolation.sourceUnchanged = false },
      r => { r.results[0].sessionId = r.results[1].sessionId },
      r => { r.results[0].workspace = r.results[1].workspace },
    ]) {
      const report = fixture(); mutate(report)
      assert.equal(summarizePerformance(report).pass, false)
    }
  })
  check('legacy evidence has no invented timing and malformed evidence fails', () => {
    const report = fixture()
    for (const row of report.results) delete row.process.timing
    assert.equal(summarizePerformance(report).timingCoverage, '0/4')
    assert.equal(summarizePerformance(report).meanBeforeSessionMs, null)
    for (const mutate of [r => { r.results = [] }, r => { delete r.wallMs },
      r => { r.jobs = 5 }, r => { r.results[0].durationMs = NaN }]) {
      const bad = fixture(); mutate(bad)
      assert.throws(() => summarizePerformance(bad))
    }
  })
  // Actual child splits UTF-8 and CRLF across writes; final has no trailing newline.
  const script = String.raw`
    const text = JSON.stringify({type:'text',text:'记下了：奶粉'});
    const bytes = Buffer.from(text);
    const split = bytes.indexOf(Buffer.from('记')) + 1;
    console.log(JSON.stringify({type:'session',sessionId:'synthetic',cwd:process.cwd()}));
    process.stdout.write(bytes.subarray(0,split));
    setTimeout(() => {
      process.stdout.write(bytes.subarray(split)); process.stdout.write('\r');
      setTimeout(() => {
        process.stdout.write('\nnot-json\n');
        process.stdout.write(JSON.stringify({type:'final',reason:{kind:'completed'}}));
      },30);
    },30);
  `
  const child = await runProcess(process.execPath, ['-e', script], process.cwd(), 5000)
  check('incremental observation preserves event semantics, Chinese, malformed lines and raw output', () => {
    assert.equal(child.process.exitCode, 0)
    assert.equal(child.process.malformedLines, 1)
    assert.equal(child.events[1].text, '记下了：奶粉')
    const originalParser = child.stdout.split(/\r?\n/).filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)] } catch { return [] }
    })
    assert.deepEqual(child.events, originalParser)
    assert.equal(child.events.at(-1).type, 'final')
    const t = child.process.timing
    assert.ok(0 <= t.sessionMs && t.sessionMs <= t.firstTextMs && t.firstTextMs <= t.finalMs)
    assert.ok(t.finalMs <= child.process.durationMs)
  })
  const cli = spawnArgs => runProcess(process.execPath, [fileURLToPath(import.meta.url), ...spawnArgs], process.cwd(), 5000)
  const invalid = await cli(['--budget-ms', '0'])
  check('invalid CLI options exit nonzero', () => assert.equal(invalid.process.exitCode, 1))
  console.log('performance checks: ' + checks + '/' + checks + '; no model calls')
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--self-test') return selfTest()
  let file = 'eval/out/results.json', budgetMs = 60000, hasFile = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--budget-ms') {
      const value = args[++i]
      if (!/^\d+$/.test(value ?? '')) throw new Error('--budget-ms requires a positive integer')
      budgetMs = Number(value)
    } else if (args[i].startsWith('-') || hasFile) throw new Error('Unknown argument: ' + args[i])
    else { file = args[i]; hasFile = true }
  }
  const summary = summarizePerformance(JSON.parse(readFileSync(file, 'utf8')), budgetMs)
  console.log(JSON.stringify(summary, null, 2))
  process.exitCode = summary.pass ? 0 : 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1 })
}
