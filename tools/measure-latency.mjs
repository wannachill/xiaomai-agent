#!/usr/bin/env node
/**
 * 一轮对话的耗时拆解。
 *
 * 用途：家长说「等太久」时，别猜是哪一段慢，直接量出来。
 * 它打的是 BFF（app/server.mjs），所以 HTTP、串行队列、引擎冷启、模型两步、工具执行
 * 全在计时里，和用户在页面上看到的一致。
 *
 * 用法：
 *   node tools/measure-latency.mjs "今天喂了几次"
 *   node tools/measure-latency.mjs "刚喂了90毫升奶粉" --session <sessionId>
 *   node tools/measure-latency.mjs "三个月该练趴吗" --url http://127.0.0.1:8787
 *
 * 输出：每个 SSE 事件一行（相对上一阶段 + 绝对耗时），末尾给分段汇总。
 * 不会写 mock/db 之外的东西；要测「记录」类输入时自己注意它会真的落库。
 */
const argv = process.argv.slice(2)
const flag = name => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const text = argv[0] && !argv[0].startsWith('--') ? argv[0] : ''
if (!text) {
  console.error('用法：node tools/measure-latency.mjs "要说的话" [--session id] [--url http://127.0.0.1:8787]')
  process.exit(2)
}
const base = flag('--url') || 'http://127.0.0.1:8787'
const sessionId = flag('--session') || null

const started = performance.now()
const rel = () => Math.round(performance.now() - started)
const stages = []
let last = 0
const mark = (label) => {
  const now = rel()
  const delta = now - last
  stages.push({ label, at: now, delta })
  last = now
  console.log(String(now).padStart(6) + 'ms  +' + String(delta).padStart(5) + 'ms  ' + label)
}

const res = await fetch(base + '/api/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(sessionId ? { text, sessionId } : { text }),
})
if (!res.ok || !res.body) {
  console.error('HTTP ' + res.status)
  process.exit(1)
}
mark('POST 返回响应头（连上了）')

const decoder = new TextDecoder('utf-8')
let buffer = ''
for await (const chunk of res.body) {
  buffer += decoder.decode(chunk, { stream: true })
  let index
  while ((index = buffer.indexOf('\n\n')) >= 0) {
    const raw = buffer.slice(0, index)
    buffer = buffer.slice(index + 2)
    const line = raw.split('\n').find(l => l.startsWith('data: '))
    if (!line) continue
    let event
    try { event = JSON.parse(line.slice(6)) } catch { continue }
    const at = rel()
    const delta = at - last
    last = at
    stages.push({ label: event.type, at, delta })

    let note = ''
    if (event.type === 'session') note = 'sessionId 到手（引擎已起）'
    else if (event.type === 'tool') note = (event.label || event.tool) + ' ' + JSON.stringify(event.input || {})
    else if (event.type === 'tool_result') note = event.ok ? 'ok' : '失败'
    else if (event.type === 'text') note = (event.tally = (event.text || '').length) + ' 字'
    else if (event.type === 'card') note = '卡片 ' + (event.card?.kind || '')
    else if (event.type === 'sources') note = (event.items || []).length + ' 条来源'
    else if (event.type === 'done') note = (event.totalTokens ?? '?') + ' tok'
    else if (event.type === 'error') note = event.message || ''
    console.log(String(at).padStart(6) + 'ms  +' + String(delta).padStart(5) + 'ms  ' + event.type.padEnd(12) + (note ? '  ' + note : ''))
  }
}

// 分段汇总：把时间归到「冷启 / 模型 / 工具 / 收尾」四类，避免一堆事件看不出重点。
const sessionAt = stages.find(s => s.label === 'session')?.at ?? 0
const finalAt = stages.length ? stages[stages.length - 1].at : 0
const toolSpans = []
let toolStart = null
for (const s of stages) {
  if (s.label === 'tool') toolStart = s.at
  if (s.label === 'tool_result' && toolStart !== null) { toolSpans.push(s.at - toolStart); toolStart = null }
}
const toolTotal = toolSpans.reduce((a, b) => a + b, 0)
const bucket = (name, ms) => console.log('  ' + name.padEnd(22) + String(ms).padStart(6) + 'ms')

console.log('\n分段（合计 ' + finalAt + 'ms，占一轮 ' + Math.round(finalAt / 10) / 100 + 's）')
bucket('连接 + 引擎冷启', sessionAt)
bucket('模型步（含工具间隙）', Math.max(0, finalAt - sessionAt - toolTotal))
bucket('工具执行', toolTotal)
if (toolSpans.length) console.log('  工具次数 ' + toolSpans.length + '：' + toolSpans.map(ms => ms + 'ms').join(' / '))
