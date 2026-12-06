#!/usr/bin/env node
/** Compare actual client registrations, React trees/styles and conversation reducers. No model call. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import vm from 'node:vm'

const args = process.argv.slice(2)
const baseline = args[args.indexOf('--baseline') + 1]
if (!args.includes('--baseline') || !baseline) throw new Error('Usage: node tools/check-client.mjs --baseline <old-client.js>')
const json = value => JSON.parse(JSON.stringify(value))
function load(file) {
  const views = new Map(), dictionaries = {}, definitions = []
  const react = { createElement: (type, props, ...children) => ({ type, props, children }) }
  let plugin
  vm.runInNewContext(readFileSync(file, 'utf8'), {
    window: { __ModuleLoader__: { load(bundle) {
      plugin = bundle.factory(name => { assert.equal(name, 'react'); return react })
    } } },
  }, { filename: file })
  plugin.apply({
    effect: fn => fn(), locale: { register(ns, dict) { dictionaries[ns] = dict } },
    slots: { inject: (_name, fn) => fn(), register(meta, component) { views.set(meta.key, { meta, component }) } },
    uiConversation: { events: { register(definition) { definitions.push(definition) } } },
  })
  return { views, dictionaries, definitions }
}
const at = '2026-12-05T09:20:00+08:00'
const values = {
  register_feeding: { kind: 'formula', foodName: '南瓜泥', amountMl: 90, durationMin: 5, happenedAt: at, note: '原话' },
  register_growth: { metric: 'weight', value: 7.3, unit: 'kg', measuredAt: at, note: '原话' },
  register_diaper: { kind: 'poop', color: 'green', texture: 'watery', happenedAt: at, note: '原话' },
  register_diary: { text: '今天第一次会翻身了'.repeat(8), happenedAt: at },
  query_history: {}, update_record: { id: 'fee_test', updatedAt: at }, search_knowledge: {}, read_knowledge: {},
}
function translation(dict, mode) {
  if (mode === 'fallback') return undefined
  if (mode === 'throws') return () => { throw new Error('missing locale') }
  return (key, params) => String(dict[mode][key] ?? key).replace(/\{(\w+)\}/g,
    (match, field) => params && Object.hasOwn(params, field) ? String(params[field]) : match)
}
function snapshot(client) {
  const rows = [], tools = Object.keys(values)
  assert.equal(client.views.size, 9)
  assert.equal(client.definitions.length, 1)
  for (const mode of ['fallback', 'zh', 'en', 'throws']) for (const toolName of tools) {
    const t = translation(client.dictionaries.xiaomai, mode)
    const value = { ok: true, record: values[toolName], collection: 'feedings', range: 'today',
      count: 2, title: '奶量参考'.repeat(15), chars: 1500, hits: [{ title: '奶量' }, { title: '辅食' }, { title: '睡眠' }] }
    const block = input => ({ content: [{ type: 'text', text: JSON.stringify(input) }] })
    const variants = [
      { phase: 'result', block: block(value) },
      { phase: 'result', block: block({ ok: true }) },
      { phase: 'result', block: block({ ...value, count: 0, hits: [] }) },
      { phase: 'result', block: block({ ...value, record: { kind: 'unknown', value: 0, amountMl: 0, durationMin: 0 } }) },
      { phase: 'call' }, { phase: 'result' },
      { phase: 'result', block: { content: [{ type: 'text', text: 'invalid json' }] } },
      { phase: 'result', block: block({ ok: false, reason: '失败' }) },
      { phase: 'result', block: { isError: true, error: { reason: '工具失败' } } },
      { phase: 'result', block: { isError: true, content: [{ type: 'text', text: 'Error: bad input' }] } },
    ]
    for (let i = 0; i < variants.length; i++) {
      const view = client.views.get(toolName)
      rows.push({ mode, toolName, variant: i, meta: view.meta, tree: view.component({ toolName, t, ...variants[i] }) })
    }
  }
  const def = client.definitions[0], summary = client.views.get('xiaomai-turn-summary').component
  const event = (name, id, extra = {}) => ({ type: 'tool/call', seq: 1,
    data: { name, callId: id, arguments: '{}', turn: 1, ...extra } })
  const invalid = [null, {}, { type: 'text' }, event('unknown', 'a'), event(tools[0], 'a', { turn: -1 }),
    event(tools[0], 'a', { parentCallId: 'parent' }), event(tools[0], 'a', { turn: '1' })]
  for (const e of invalid) assert.equal(def.match(e), null)
  const turns = [['query_history', 'update_record'], ['register_feeding'], ['register_diaper', 'query_history'],
    ['register_feeding', 'register_diaper'], ['register_feeding', 'register_diaper', 'query_history', 'update_record', 'search_knowledge', 'read_knowledge']]
  for (const names of turns) {
    const first = event(names[0], '0'), start = { event: first, location: 'chat' }
    let state = def.start({}, start)
    for (let i = 1; i < names.length; i++) state = def.update({ state }, { event: event(names[i], String(i)) })
    assert.deepEqual(json(def.update({ state }, { event: first })), json(state), 'duplicate call must be ignored')
    const node = def.buildViewNode({ state, start, key: 'key', id: 'turn:1' })
    for (const mode of ['fallback', 'zh', 'en']) rows.push({ mode, turn: names, node,
      tree: summary({ node, t: translation(client.dictionaries.xiaomai, mode) }) })
  }
  return json({ dictionaries: client.dictionaries, rows })
}
const before = snapshot(load(resolve(baseline)))
const after = snapshot(load(resolve('dsh-plugin-xiaomai/client.js')))
assert.deepEqual(after, before, 'render tree/style/locale/event output changed')
const out = resolve('eval/out/client-snapshots')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'before.json'), JSON.stringify(before, null, 2))
writeFileSync(join(out, 'after.json'), JSON.stringify(after, null, 2))
console.log(`client snapshots identical: ${after.rows.length}/${before.rows.length}; 8 tool cards, 4 locale modes, 10 states; 5 event sequences`)
console.log('snapshots: ' + out)
