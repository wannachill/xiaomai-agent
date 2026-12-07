#!/usr/bin/env node
/** Positive and deliberate assertion failure in a private repo; never mutate the real worktree. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'xiaomai-hook-'))
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
for (const file of new Set(files)) {
  const target = join(dir, file); mkdirSync(dirname(target), { recursive: true }); copyFileSync(join(root, file), target)
}
execFileSync('git', ['init', '--quiet'], { cwd: dir })
const run = (exe, args, env = process.env) => spawnSync(exe, args, { cwd: dir, env, encoding: 'utf8', windowsHide: true })
const fastStart = performance.now(), fast = run(process.execPath, ['tools/check-fast.mjs'])
assert.equal(fast.status, 0, fast.stdout + fast.stderr)
assert.equal(fast.stdout + fast.stderr, '', 'successful fast checks must be silent')
const fastMs = Math.round(performance.now() - fastStart)
assert.ok(fastMs < 5000, `increment ${fastMs}ms must be <5000ms`)
console.log(`PASS new checks silent; incremental wallMs=${fastMs} (<5000)`)
const positive = run('sh', ['.githooks/pre-commit'])
assert.equal(positive.status, 0, positive.stdout + positive.stderr)
assert.equal(positive.stdout + positive.stderr, '', 'successful hook must be silent')
console.log('PASS complete hook is silent on success')
const target = join(dir, 'tools/check-records.mjs'), original = readFileSync(target, 'utf8')
writeFileSync(target, original + '\nassert.equal(1, 2, "HOOK_NEGATIVE_SENTINEL: deliberately broken assertion");\n')
const negative = run('sh', ['.githooks/pre-commit'])
assert.equal(negative.status, 1, negative.stdout + negative.stderr)
assert.match(negative.stdout + negative.stderr, /tools\/check-records.mjs/)
assert.match(negative.stdout + negative.stderr, /HOOK_NEGATIVE_SENTINEL/)
console.log('PASS broken assertion blocked (exit 1); raw diagnostic:\n' + negative.stdout + negative.stderr)
writeFileSync(target, original)
for (let i = 1; i <= 2; i++) {
  const setup = run(process.execPath, ['tools/setup-hooks.mjs'])
  assert.equal(setup.status, 0, setup.stdout + setup.stderr)
  console.log(`setup-hooks #${i}:\n${setup.stdout.trim()}`)
}
const skipped = run('sh', ['.githooks/pre-commit'], { ...process.env, SKIP_HOOKS: '1' })
assert.equal(skipped.status, 0); assert.match(skipped.stdout, /跳过全部检查/)
console.log(skipped.stdout.trim())
console.log('hook checks: PASS; original worktree untouched; retained fixture: ' + dir)
