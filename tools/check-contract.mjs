#!/usr/bin/env node
/** Capture apply(ctx)'s actual registrations in dsh's runtime, then compare full input schemas.
 * --self-test injects a maxLength drift into a temporary spec, never the real spec.
 * --spec <path> compares an independently supplied expected spec against runtime registration.
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SELF = fileURLToPath(import.meta.url)
const EXE = process.env.DSH_EXE || 'D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe'
const BASE = process.env.DSH_MODULES || resolve(dirname(EXE), 'resources/app.asar/dsh/node_modules')
const argv = process.argv.slice(2)

function launch(args) {
  return spawnSync(EXE, ['--expose-internals', SELF, '--runtime', ...args], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
}

if (!argv.includes('--runtime')) {
  const run = launch(argv)
  process.stdout.write(run.stdout || '')
  process.stderr.write(run.stderr || '')
  if (run.error) console.error(run.error.message)
  if (run.status !== 0) process.exit(run.status || 1)
  if (argv.includes('--self-test')) {
    const spec = JSON.parse(readFileSync(join(ROOT, 'spec/tools.json'), 'utf8'))
    const field = spec.tools.find(tool => tool.name === 'register_diary').parameters.properties.text
    field.maxLength -= 1
    const dir = mkdtempSync(join(tmpdir(), 'xiaomai-contract-negative-'))
    const file = join(dir, 'tools.json')
    writeFileSync(file, JSON.stringify(spec))
    const negative = launch(['--spec', file])
    assert.equal(negative.status, 1, 'maxLength drift must exit 1')
    assert.match(negative.stderr, /register_diary/, 'must identify the actual drift')
    console.log('negative maxLength drift: rejected (exit 1); original spec untouched')
    console.log('negative fixture: ' + file)
  }
  process.exit(0)
}

// Resolve installed peer packages in Electron's ASAR, without installing dependencies or copying the SDK.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@deepseek-ai/')) {
      return next(specifier, { ...context, parentURL: pathToFileURL(join(BASE, '@deepseek-ai/dsh-tools/lib/index.js')).href })
    }
    return next(specifier, context)
  },
})

try {
  const { projectToolSchema, ToolArgsError } = await import('@deepseek-ai/dsh-tools')
  const { apply } = await import(pathToFileURL(join(ROOT, 'dsh-plugin-xiaomai/index.js')))
  const definitions = []
  apply({ tools: { register(definition) { definitions.push(definition) } } })
  const actual = definitions.map(definition => projectToolSchema(definition, true))
  const pos = argv.indexOf('--spec')
  const specPath = pos < 0 ? join(ROOT, 'spec/tools.json') : resolve(argv[pos + 1])
  const expected = JSON.parse(readFileSync(specPath, 'utf8')).tools
  assert.deepEqual(actual.map(tool => tool.name), expected.map(tool => tool.name))
  for (let i = 0; i < expected.length; i++) {
    assert.deepEqual(actual[i], expected[i], expected[i].name + ': registered contract differs')
  }
  let probes = 0
  function sample(schema) {
    if (schema.enum) return schema.enum[0]
    if (schema.type === 'string') return 'now'
    if (schema.type === 'number') return schema.minimum ?? Math.max(1, (schema.exclusiveMinimum ?? 0) + 1)
    if (schema.type === 'boolean') return false
    if (schema.type === 'array') return []
    return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, child]) => [key, sample(child)]))
  }
  async function rejects(definition, args, label) {
    // Invalid calls must fail before any directory lookup or database operation.
    await assert.rejects(() => definition.execute(args, { signal: AbortSignal.timeout(1000) }),
      error => error instanceof ToolArgsError, label)
    probes++
  }
  for (const definition of definitions) {
    const base = sample(definition.parameters)
    for (const field of definition.parameters.required ?? []) {
      const missing = { ...base }; delete missing[field]
      await rejects(definition, missing, definition.name + '.' + field + ' required')
    }
    await rejects(definition, { ...base, undeclared: true }, definition.name + ' unknown field')
    for (const [field, schema] of Object.entries(definition.parameters.properties)) {
      const invalid = [null]
      if (schema.enum) invalid.push('__invalid_enum__')
      if (schema.maximum !== undefined) invalid.push(schema.maximum + 1)
      if (schema.minimum !== undefined) invalid.push(schema.minimum - 1)
      if (schema.exclusiveMinimum !== undefined) invalid.push(schema.exclusiveMinimum)
      if (schema.maxLength !== undefined) invalid.push('x'.repeat(schema.maxLength + 1))
      if (schema.maxItems !== undefined) invalid.push(Array(schema.maxItems + 1).fill('x'))
      if (schema.items?.maxLength !== undefined) invalid.push(['x'.repeat(schema.items.maxLength + 1)])
      if (schema.items?.enum) invalid.push(['__invalid_enum__'])
      for (const value of invalid) await rejects(definition, { ...base, [field]: value }, definition.name + '.' + field)
    }
  }
  // Mock remains a contract reference: invalid input must not reach its separate storage path.
  const diaryLimit = expected.find(tool => tool.name === 'register_diary').parameters.properties.text.maxLength
  const invalidMock = spawnSync(process.execPath, [join(ROOT, 'mock/tools.mjs'), 'call', 'register_diary',
    JSON.stringify({ text: 'x'.repeat(diaryLimit + 1), happenedAt: 'now' })], {
    env: process.env, encoding: 'utf8', windowsHide: true,
  })
  assert.equal(invalidMock.status, 1)
  assert.ok(invalidMock.stderr.includes(`at most ${diaryLimit}`))
  console.log(`registered contracts identical: true (${actual.length} tools; full schemas + verbatim descriptions)`)
  console.log(`runtime invalid-input probes: ${probes}/${probes}; mock contract reference: PASS`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
