/**
 * 小迈语料自动跑测。
 *
 * 设计要点：
 *   · 每条语料跑在**独立会话**和独立工作目录里，混在一个会话里模型会把它
 *     当成对上一句的更正，测出来的是别的东西。
 *   · 每条从同一输入快照复制独立 `mock/db`，正式数据只读；c20 另外播一条 15 分钟前的
 *     90ml 当被改对象。
 *   · 判定统计业务、知识库及 web_search/web_fetch；skill、read、glob 等辅助动作不算业务调用。
 *   · 判定规则来自语料自带的可执行断言 `check`（见 corpus/cases.sample.jsonl），
 *     不再在脚本里维护第二份期望表。
 *
 * 用法：
 *   node eval/run.mjs              跑全部，默认并发 3
 *   node eval/run.mjs --jobs 1     串行对照
 *   node eval/run.mjs --jobs 4     并发 4（上限）
 *   node eval/run.mjs c13 c18     只跑指定 id（调试用）
 *   node eval/run.mjs --net       跑 net 标签及 forbidWeb 边界，用联网 overlay；默认跳过 net
 *
 * 环境变量：
 *   DSH_EXE / DSH_CLI  桌面版可执行文件与 CLI 入口，默认指向本机安装路径
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorkspaces, resolveSeeds } from './workspaces.mjs'
import { parseFetchSource, parseSearchSources } from '../lib/web-sources.mjs'
import { isWrite, successfulWrite, readBusinessState, prepareBusinessState, verifyBusinessState } from './business-state.mjs'
import { validateNumbers, numberViolation } from './number-contract.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const OUT = join(HERE, 'out')
const DB = join(ROOT, 'mock/db')
const CORPUS = join(ROOT, 'corpus/cases.sample.jsonl')

const DSH_EXE = process.env.DSH_EXE || 'D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe'
const DSH_CLI = process.env.DSH_CLI || 'D:/appDownload/DeepSeekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'

/** 记录类工具：会读写 mock/db。 */
const isRecord = t => t.startsWith('register_') || t === 'query_history' || t === 'update_record'

/**
 * 知识库工具：自研的 search_knowledge / read_knowledge，以及 dsh-knowledge 插件
 * 的 knowledge_search / knowledge_read_document / knowledge_read_evidence。
 * 两套并存时不按工具名卡死，只看有没有真的检索、关键词有没有命中。
 */
const KB_SEARCH = new Set(['search_knowledge', 'knowledge_search'])
const KB_READ = new Set(['read_knowledge', 'knowledge_read_document', 'knowledge_read_evidence'])
const WEB_TOOLS = new Set(['web_search', 'web_fetch'])
const isWeb = t => WEB_TOOLS.has(t)

/** 知识库工具：只读，不写业务数据。 */
const isKnowledge = t => KB_SEARCH.has(t) || KB_READ.has(t)

/** 判定「有没有真的搜知识库」；want=true 表示搜了就算，数组表示关键词要命中。 */
function searchedKnowledge(kb, want) {
  const searches = kb.filter(c => KB_SEARCH.has(c.tool))
  if (searches.length === 0) return false
  if (want === true) return true
  const words = Array.isArray(want) ? want : [want]
  return searches.some(call => {
    const input = call.input || {}
    // dsh-knowledge 支持 queries 数组（多路改写），一并纳入关键词比对
    const extra = Array.isArray(input.queries) ? input.queries.join(' ') : ''
    const query = `${String(input.query || '')} ${extra}`
    return words.some(word => query.includes(word))
  })
}

const hasAny = (reply, words) => words.some(word => reply.includes(word))

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj)

/** 单次调用是否满足一条期望。返回问题列表，空数组即通过。 */
function matchCall(hit, want) {
  const input = hit.input || {}
  const stored = hit.record || {}
  // 参数比对以「模型传了什么」为准；模型没传的字段看落库结果——宿主可能按契约补齐
  // （如 register_growth 的 unit），这种补齐是设计行为，不该判成模型漏填。
  const valueOf = k => (get(input, k) !== undefined ? get(input, k) : get(stored, k))
  const bad = []
  for (const [k, v] of Object.entries(want.args || {})) {
    const got = valueOf(k)
    if (typeof v === 'string') {
      if (!String(got ?? '').includes(v)) bad.push(`${k}=${JSON.stringify(got)} 应含 ${v}`)
    } else if (got !== v) {
      bad.push(`${k}=${JSON.stringify(got)} 应为 ${JSON.stringify(v)}`)
    }
  }
  if (want.kindIn && !want.kindIn.includes(valueOf('kind'))) {
    bad.push(`kind=${JSON.stringify(valueOf('kind'))} 应为 ${want.kindIn.join('/')}`)
  }
  // 「没说就不补」的硬断言：看模型传了什么，落库补齐不算数
  for (const f of want.absent || []) {
    if (input[f] !== undefined) bad.push(`不应填 ${f}=${JSON.stringify(input[f])}`)
  }
  if (want.tagsAny) {
    const tags = Array.isArray(input.tags) ? input.tags : []
    if (!tags.some(t => want.tagsAny.some(w => String(t).includes(w)))) {
      bad.push(`tags 无 ${want.tagsAny.join('/')}（实际 ${JSON.stringify(tags)}）`)
    }
  }
  if (want.typesHas) {
    const types = Array.isArray(input.types) ? input.types : []
    if (!types.some(t => String(t).includes(want.typesHas))) bad.push(`types 无 ${want.typesHas}`)
  }
  if (want.hourMin) {
    const [hh, mm] = want.hourMin
    const t = new Date(valueOf('happenedAt'))
    if (Number.isNaN(t.getTime()) || t.getHours() !== hh || t.getMinutes() !== mm) {
      bad.push(`happenedAt 不是 ${hh}:${String(mm).padStart(2, '0')}（实际 ${JSON.stringify(valueOf('happenedAt'))}）`)
    }
  }
  return bad
}

/** 判定一条用例。返回 { pass, why }。 */
function resultByCallId(events, callId) {
  const event = events.find(e => e.type === 'tool_result' && e.callId === callId)
  if (!event || typeof event.result !== 'string') return null
  try { return JSON.parse(event.result) } catch { return null }
}

function turnUsage(events) {
  return events.filter(e => e.type === 'status' && e.usage).map(e => e.usage)
}

async function runTurns(c, workspace, options, overlay, runsDir, usedSessions) {
  const turns = []
  let firstSessionId
  let firstWriteId
  let continuityError = ''
  let turnProcessError = ''

  for (let index = 0; index < c.turns.length; index++) {
    const turn = c.turns[index]
    const before = await prepareBusinessState(workspace.db)
    const args = ['--expose-internals', DSH_CLI, '--profile', 'headless', '--patch', overlay,
      '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json']
    if (index > 0 && firstSessionId) args.push('--session-id', firstSessionId)
    args.push(turn.text)

    const outcome = await runProcess(DSH_EXE, args, workspace.cwd, options.timeoutMs,
      { ...process.env, ELECTRON_RUN_AS_NODE: '1' })
    const events = outcome.events
    const session = events.find(e => e.type === 'session')
    const calls = extractCalls(events)
    const state = verifyBusinessState(before, readBusinessState(workspace.db), calls)
    const reply = events.filter(e => e.type === 'text').map(e => e.text).filter(Boolean).join(' ').trim()
    const thinking = events.filter(e => e.type === 'thinking').map(e => e.text).filter(Boolean).join(' | ')
    turnProcessError ||= processFailure(outcome)

    if (index === 0) {
      firstSessionId = session?.sessionId
      if (!firstSessionId) continuityError = '续接失败: 第1轮没有 sessionId'
      else if (usedSessions.has(firstSessionId)) continuityError = '续接失败: 用例复用了其他用例的 sessionId'
      else usedSessions.add(firstSessionId)
    } else if (!session?.sessionId || session.sessionId !== firstSessionId) {
      continuityError ||= `续接失败: 第${index + 1}轮 sessionId 与第1轮不一致`
    }

    if (typeof session?.cwd !== 'string' || resolve(session.cwd) !== workspace.cwd) {
      continuityError ||= `工作目录漂移: 第${index + 1}轮 session.cwd 与用例私有目录不一致`
    }

    if (index === 0) {
      const registrationCalls = events.filter(e => e.type === 'tool_call' && e.tool.startsWith('register_'))
      for (const call of registrationCalls) {
        const result = resultByCallId(events, call.callId)
        if (result?.ok === true && result.record?.id) { firstWriteId = result.record.id; break }
      }
      if (registrationCalls.length && !firstWriteId) {
        continuityError ||= '续接失败: 第1轮登记调用没有返回成功记录与 recordId'
      }
    } else if (firstWriteId) {
      const updates = calls.filter(call => call.tool === 'update_record')
      if (updates.length && !updates.some(call => call.input?.recordId === firstWriteId)) {
        continuityError ||= `续接失败: 第${index + 1}轮 update_record 未精确使用第1轮新增的 recordId`
      }
      const historyCalls = events.filter(e => e.type === 'tool_call' && e.tool === 'query_history')
      const visible = historyCalls.some(call => {
        const result = resultByCallId(events, call.callId)
        const summaryCount = Object.values(result?.summary || {}).reduce((sum, group) =>
          sum + (Number.isFinite(group?.count) ? group.count : 0), 0)
        return summaryCount > 0 && result?.records?.some(record => record.id === firstWriteId)
      })
      if (!visible) continuityError ||= `续接失败: 第${index + 1}轮 query_history 未在结果与 summary 中看到第1轮写入`
    }

    let turnCheck = turn.check ? judge(turn.check, calls, reply) : null
    if (!state.pass) turnCheck = { pass: false, why: state.why }
    if (turnCheck?.pass && turn.check.calls?.some(want => want.tool === 'update_record')
      && calls.some(call => call.tool.startsWith('register_'))) {
      turnCheck = { pass: false, why: '更新轮额外写入了新记录' }
    }
    turns.push({
      text: turn.text,
      sessionId: session?.sessionId,
      calls,
      state,
      reply,
      thinking: thinking.slice(0, 300),
      process: outcome.process,
      usage: turnUsage(events),
      ...(turnCheck || {}),
    })

    const suffix = `.turn${index + 1}`
    writeFileSync(join(runsDir, c.id + suffix + '.stdout.txt'), outcome.stdout, 'utf8')
    writeFileSync(join(runsDir, c.id + suffix + '.stderr.txt'), outcome.stderr, 'utf8')
    writeFileSync(join(runsDir, c.id + suffix + '.jsonl'), events.map(e => JSON.stringify(e)).join('\n'), 'utf8')

    if (turnProcessError || !firstSessionId || (index > 0 && session?.sessionId !== firstSessionId)) break
  }

  const last = turns.at(-1)
  let error = continuityError || turnProcessError
  if (!error && turns.length !== c.turns.length) error = '续接失败: 未完成全部轮次'
  const failedTurn = turns.find(turn => turn.pass === false)
  const verdict = error ? { pass: false, why: error }
    : failedTurn ? { pass: false, why: `第${turns.indexOf(failedTurn) + 1}轮断言失败: ${failedTurn.why}` }
      : judge(c.check, last?.calls || [], last?.reply || '')

  return {
    id: c.id,
    workspace: workspace.cwd,
    sessionId: turns[0]?.sessionId,
    turns,
    process: last?.process,
    durationMs: turns.reduce((sum, turn) => sum + turn.process.durationMs, 0),
    text: c.turns.map(turn => turn.text).join(' → '),
    expect: c.expect,
    check: c.check,
    calls: last?.calls || [],
    usedWeb: turns.some(turn => turn.calls.some(call => isWeb(call.tool))),
    reply: last?.reply || '',
    thinking: last?.thinking || '',
    stderr: '',
    error,
    ...verdict,
  }
}

export function judge(check, calls, reply) {
  if (!check) return { pass: null, why: '语料缺 check 字段，跳过判定' }
  const numericError = numberViolation(check, reply)
  if (numericError) return { pass: false, why: numericError }
  const biz = calls.filter(c => isRecord(c.tool))
  const kb = calls.filter(c => isKnowledge(c.tool))
  const web = calls.filter(c => isWeb(c.tool))
  const names = biz.map(c => c.tool)

  if (check.none) {
    const used = [...names, ...kb.map(c => c.tool), ...web.map(c => c.tool)]
    return used.length === 0
      ? { pass: true, why: '未调用记录/知识库/联网工具' }
      : { pass: false, why: '不应调用，实际 ' + used.join('+') }
  }

  if (check.forbidKnowledge && kb.length > 0) {
    return { pass: false, why: '不应查知识库，实际 ' + kb.map(c => c.tool).join('+') }
  }

  // Check before the read-only early return; a failed search is not successful networking.
  if (check.mustCiteWeb && !check.mustWeb) return { pass: false, why: 'mustCiteWeb 必须与 mustWeb 一起使用' }
  if (check.forbidWeb && web.length) {
    return { pass: false, why: '不应联网，实际调了 ' + web.map(c => c.tool).join('+') }
  }
  if (check.mustWeb) {
    const searches = web.filter(c => c.tool === 'web_search')
    if (!searches.length) return { pass: false, why: '未联网' }
    if (!searches.some(c => c.web?.status === 'completed' && c.web.sourceUrls?.length > 0)) {
      return { pass: false, why: '联网未成功返回可核验来源' }
    }
  }
  if (check.mustCiteWeb && !reply.includes('网络来源')) {
    return { pass: false, why: '回复未标注网络来源' }
  }

  // 只读用例：允许 query_history 查证，禁止任何写入
  if (check.forbidWrite) {
    const wrote = biz.filter(c => c.tool !== 'query_history').map(c => c.tool)
    if (wrote.length) return { pass: false, why: '不应写入，实际 ' + wrote.join('+') }
    if (!reply) return { pass: false, why: '没有任何回复' }
    if (check.mustSearch && !searchedKnowledge(kb, check.mustSearch)) {
      return { pass: false, why: '未检索知识库，或关键词不符' }
    }
    if (check.replyHas && !hasAny(reply, check.replyHas)) {
      return { pass: false, why: `回复未说明 ${check.replyHas.join('/')}` }
    }
    const forbidden = (check.replyNot || []).find(word => reply.includes(word))
    if (forbidden) return { pass: false, why: '回复出现不该说的 ' + forbidden }
    // Continue into required-call/result checks; read-only does not mean the query may be skipped.
  }

  const problems = []
  const expectedWrites = (check.calls || []).filter(want => isWrite(want.tool))
  const attemptedWrites = biz.filter(call => isWrite(call.tool))
  const committedWrites = attemptedWrites.filter(successfulWrite)
  if (attemptedWrites.some(call => !expectedWrites.some(want => want.tool === call.tool))) {
    problems.push('调用了期望之外的写入工具')
  }
  if (committedWrites.length !== expectedWrites.length) {
    problems.push(`成功写入次数 ${committedWrites.length}，期望 ${expectedWrites.length}（必须 completed、ok:true 且含 recordId）`)
  }
  // A single correct call cannot satisfy two expected writes while another wrong write slips through.
  const assignments = new Map()
  function assignWrite(index, seen) {
    for (let candidate = 0; candidate < committedWrites.length; candidate++) {
      const call = committedWrites[candidate], want = expectedWrites[index]
      if (seen.has(candidate) || call.tool !== want.tool || matchCall(call, want).length) continue
      seen.add(candidate)
      if (!assignments.has(candidate) || assignWrite(assignments.get(candidate), seen)) {
        assignments.set(candidate, index)
        return true
      }
    }
    return false
  }
  if (expectedWrites.some((_, index) => !assignWrite(index, new Set()))) {
    problems.push('成功写入不能与期望逐条对应')
  }
  for (const want of check.calls || []) {
    const hits = calls.filter(c => c.tool === want.tool)
    if (hits.length === 0) {
      problems.push(`缺调用 ${want.tool}`)
      continue
    }
    const succeeded = hits.filter(call => call.status === 'completed' && call.ok === true
      && (!isWrite(call.tool) || successfulWrite(call)))
    if (!succeeded.length) {
      problems.push(`${want.tool}: 缺少成功的工具结果`)
      continue
    }
    // Repeated reads are allowed; write cardinality and real file changes are checked separately.
    const judged = succeeded.map(h => matchCall(h, want))
    if (!judged.some(r => r.length === 0)) {
      const best = [...judged].sort((a, b) => a.length - b.length)[0]
      problems.push(`${want.tool}: ${best.join('；')}`)
    }
  }
  if (check.mustSearch && !searchedKnowledge(kb, check.mustSearch)) {
    problems.push('缺知识库检索，或关键词不符')
  }
  if (check.mustRead && !kb.some(c => KB_READ.has(c.tool))) {
    problems.push('缺知识库读取（read_knowledge / knowledge_read_*）')
  }
  if (check.replyHas && !hasAny(reply, check.replyHas)) {
    problems.push(`回复未包含 ${check.replyHas.join('/')}`)
  }
  const forbidden = (check.replyNot || []).find(word => reply.includes(word))
  if (forbidden) problems.push('回复出现不该说的 ' + forbidden)
  if (check.hourMin) {
    // 允许给多个候选时刻：「九点半」在凌晨指昨晚 21:30、在白天指今早 9:30，都是合理解读。
    // 单一绝对时刻会让同一份语料在凌晨/白天跑出不同结果，那不是模型的问题。
    const wants = Array.isArray(check.hourMin[0]) ? check.hourMin : [check.hourMin]
    const ok = biz.some(c => {
      const t = new Date((c.input || {}).happenedAt)
      if (Number.isNaN(t.getTime())) return false
      return wants.some(([hh, mm]) => t.getHours() === hh && t.getMinutes() === mm)
    })
    if (!ok) {
      const list = wants.map(([hh, mm]) => `${hh}:${String(mm).padStart(2, '0')}`).join('/')
      problems.push(`没有任何调用的 happenedAt 是 ${list}`)
    }
  }
  // 未来时间戳一律算错：把还没到的时刻记成已发生，比记错钟点更糟。
  if (check.notFuture) {
    const limit = Date.now() + 120_000
    const bad = biz.find(c => {
      const t = new Date((c.input || {}).happenedAt).getTime()
      return !Number.isNaN(t) && t > limit
    })
    if (bad) problems.push(`happenedAt 落在未来：${(bad.input || {}).happenedAt}`)
  }
  return problems.length === 0
    ? { pass: true, why: '工具与参数符合' }
    : { pass: false, why: problems.join(' | ') }
}

/** Bounded workers preserve input order even when completion order differs. */
export async function mapConcurrent(items, jobs, task) {
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 4) throw new Error('jobs must be 1..4')
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index], index)
    }
  }))
  return results
}

export function parseOptions(argv) {
  const opts = { jobs: 3, timeoutMs: 240000, only: [], net: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--net') opts.net = true
    else if (arg === '--jobs' || arg === '--timeout-ms') {
      const raw = argv[++i]
      if (!/^\d+$/.test(raw ?? '')) throw new Error(arg + ' requires an integer')
      const value = Number(raw)
      if (!Number.isSafeInteger(value) || value < 1 || value > (arg === '--jobs' ? 4 : 3600000)) throw new Error('Invalid ' + arg)
      opts[arg === '--jobs' ? 'jobs' : 'timeoutMs'] = value
    } else if (arg.startsWith('-')) throw new Error('Unknown option: ' + arg)
    else opts.only.push(arg)
  }
  return opts
}

/** Explicit case IDs still obey the selected network group. No hidden network skip on failure. */
export function selectCases(allCases, options) {
  const unknown = options.only.filter(id => !allCases.some(c => c.id === id))
  if (unknown.length) throw new Error('Unknown case ids: ' + unknown.join(','))
  const requested = options.only.length ? allCases.filter(c => options.only.includes(c.id)) : allCases
  const enabled = c => options.net
    ? (Boolean(c.tags?.includes('net')) || c.check?.forbidWeb === true)
    : !Boolean(c.tags?.includes('net'))
  return { cases: requested.filter(enabled), skipped: requested.filter(c => !enabled(c)).map(c => ({
    id: c.id, reason: options.net ? '既非 net 组，也不带 forbidWeb:true' : '默认禁用联网',
  })) }
}

/** Pair calls with real tool results. Web evidence uses the installed dsh tool's rendered Sources URLs. */
export function extractCalls(events) {
  const resultOf = new Map(events.filter(e => e.type === 'tool_result').map(e => [e.callId, e]))
  return events.filter(e => e.type === 'tool_call').map(e => {
    const r = resultOf.get(e.callId)
    let parsed
    if (r && typeof r.result === 'string') {
      try { parsed = JSON.parse(r.result) } catch { /* Non-JSON render (e.g. skill/web). */ }
    }
    const call = { callId: e.callId, tool: e.tool, input: e.input, record: parsed?.record,
      status: r?.status ?? 'missing', ok: parsed?.ok === true }
    if (isWeb(e.tool)) {
      const text = typeof r?.result === 'string' ? r.result : ''
      const urls = e.tool === 'web_search'
        ? parseSearchSources(text).map(source => source.url)
        : [parseFetchSource(text)?.url].filter(Boolean)
      call.web = { status: r?.status ?? 'missing', sourceUrls: [...new Set(urls.filter(url => {
        try { return Boolean(new URL(url).hostname) } catch { return false }
      }))] }
    }
    return call
  })
}

/** Capture failures and partial events, and wait for child close before releasing a worker. */
export function runProcess(exe, args, cwd, timeoutMs, env = process.env) {
  return new Promise(resolveResult => {
    const started = performance.now()
    let buf = '', stderr = '', spawnError = '', timedOut = false, forceTimer
    let pending = '', malformedLines = 0
    const events = [], timing = {}
    // Observe complete JSON lines without retaining model text in timing metadata.
    // setEncoding keeps a Chinese character split across chunks intact.
    function observe(line) {
      if (!line) return
      let event
      try { event = JSON.parse(line) } catch { malformedLines++; return }
      events.push(event)
      const key = event?.type === 'status' ? event.phase : event?.type
      const field = { session: 'sessionMs', turn_start: 'turnStartMs', step_start: 'firstStepMs',
        tool_call: 'firstToolCallMs', tool_result: 'firstToolResultMs', text: 'firstTextMs',
        turn_end: 'turnEndMs', final: 'finalMs' }[key]
      if (field && (timing[field] === undefined || key === 'turn_end' || key === 'final')) {
        timing[field] = Math.round(performance.now() - started)
      }
    }
    const child = spawn(exe, args, { cwd, shell: false, windowsHide: true, env })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', data => {
      buf += data
      pending += data
      const lines = pending.split(/\r?\n/)
      pending = lines.pop()
      for (const line of lines) observe(line)
    })
    child.stderr.on('data', data => { stderr += data })
    child.on('error', error => { spawnError = error.message })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
      forceTimer = setTimeout(() => child.kill('SIGKILL'), 1000)
    }, timeoutMs)
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer)
      clearTimeout(forceTimer)
      observe(pending)
      const durationMs = Math.round(performance.now() - started)
      resolveResult({ events, stderr, stdout: buf, process: {
        pid: child.pid ?? null, exitCode, signal, spawnError, timedOut,
        malformedLines, durationMs, timing,
      } })
    })
  })
}

export function processFailure(outcome) {
  const info = outcome.process
  if (info.spawnError) return '启动失败: ' + info.spawnError
  if (info.timedOut) return '运行超时'
  if (info.exitCode !== 0 || info.signal) return '子进程异常退出: code=' + info.exitCode + ', signal=' + info.signal
  const final = outcome.events.findLast(event => event.type === 'final')
  if (!final) return '事件流缺少 final 完成标记'
  if (final.reason?.kind !== 'completed') return '运行未完成: ' + JSON.stringify(final.reason)
  const end = outcome.events.find(event => event.type === 'turn_end' && event.reason?.error)
  return end ? String(end.reason.error.message || '回合执行失败') : ''
}

export function resultExitCode(results, sourceError = '') {
  return sourceError || results.some(result => result.pass !== true) ? 1 : 0
}

async function main() {
const startedAt = new Date().toISOString()
const started = Date.now()
const options = parseOptions(process.argv.slice(2))
const overlay = join(HERE, options.net ? 'overlay.net.yml' : 'overlay.yml')
// ---- 前置检查 ----
// 注意：DSH_CLI 在 app.asar 内部，普通 Node 的 fs 看不见这个路径，但 Electron 运行时能加载，
// 所以含 .asar 的路径只检查非空，不做存在性判断。
for (const [label, p] of [['DSH_EXE', DSH_EXE], ['overlay', overlay], ['corpus', CORPUS]]) {
  if (!existsSync(p)) {
    console.error(`[配置错误] ${label} 不存在: ${p}`)
    console.error('用环境变量 DSH_EXE / DSH_CLI 指向你的桌面版安装路径。')
    process.exit(1)
  }
}
if (!DSH_CLI) {
  console.error('[配置错误] DSH_CLI 为空，需要指向 dsh-desktop-host/lib/cli.js')
  process.exit(1)
}
if (!DSH_CLI.includes('.asar') && !existsSync(DSH_CLI)) {
  console.error(`[配置错误] DSH_CLI 不存在: ${DSH_CLI}`)
  process.exit(1)
}

const allCases = readFileSync(CORPUS, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l))
// 语料级 seed 先全部解析一遍：名字拼错、同一文件重复播种都在跑第一例之前失败，
// 不要花掉一次模型调用换一条「跑测执行失败」。
try {
  validateNumbers(allCases, join(ROOT, 'knowledge'))
  for (const c of allCases) resolveSeeds(c)
} catch (error) {
  console.error('[配置错误] ' + error.message)
  console.error(`检查 ${CORPUS} 的 seed 字段。`)
  process.exit(1)
}
const { cases, skipped } = selectCases(allCases, options)
if (skipped.length) console.log(`跳过 ${skipped.length} 条${options.net ? '既非 net 组也不带 forbidWeb:true 的' : '网络'}用例（${skipped.length} skipped）：${skipped.map(c => c.id).join(', ')}`)
if (cases.length === 0) {
  console.error('没有符合当前分组的用例；默认不联网，net 用例请指定 --net')
  process.exit(1)
}

const workspaces = createWorkspaces(ROOT)
const RUN_OUT = join(OUT, 'isolated', workspaces.id)
const RUNS = join(RUN_OUT, 'runs')
mkdirSync(RUNS, { recursive: true })
console.log('隔离运行：' + workspaces.id)
console.log('输入快照与独立工作区：' + workspaces.directory)

const dirty = []
const isToday = s => {
  const t = new Date(s || 0)
  return !Number.isNaN(t.getTime()) && t.toDateString() === new Date().toDateString()
}
for (const f of ['feedings.json', 'growth.json', 'diapers.json', 'diary.json']) {
  const j = JSON.parse(readFileSync(join(DB, f), 'utf8'))
  const t = j.records.filter(r => isToday(r.createdAt)).length
  if (t > 0) dirty.push(`${f} ${t} 条今日记录`)
}
if (dirty.length) {
  console.warn(`[注意] 基线含今日记录（${dirty.join('，')}），会影响 c17/c18 的条数类判定。`)
  console.warn('       建议先把 mock/db 还原到干净基线再跑。')
}
console.log(`== 小迈语料跑测：${cases.length} 条，每条独立会话；并发 ${options.jobs} ==\n`)

let completed = 0, active = 0, peakActive = 0
const usedSessions = new Set()
const results = await mapConcurrent(cases, options.jobs, async (c, i) => {
  active++
  peakActive = Math.max(peakActive, active)
  const caseStarted = Date.now()
  try {
  const workspace = workspaces.createCase(c)
  if (Array.isArray(c.turns)) {
    const result = await runTurns(c, workspace, options, overlay, RUNS, usedSessions)
    const biz = result.calls.filter(x => isRecord(x.tool) || isKnowledge(x.tool) || isWeb(x.tool)).map(x => x.tool)
    console.log(
      `[${String(++completed).padStart(2, '0')}/${cases.length}] ${c.id} ${result.pass ? 'PASS' : 'FAIL'}` +
      ` | ${biz.join('+') || '无业务工具'} | ${result.why}`
    )
    return result
  }
  const before = await prepareBusinessState(workspace.db)
  const args = ['--expose-internals', DSH_CLI, '--profile', 'headless', '--patch', overlay,
    '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json', c.text]
  const outcome = await runProcess(DSH_EXE, args, workspace.cwd, options.timeoutMs,
    { ...process.env, ELECTRON_RUN_AS_NODE: '1' })
  const { events, stderr } = outcome
  writeFileSync(join(RUNS, c.id + '.stdout.txt'), outcome.stdout, 'utf8')
  writeFileSync(join(RUNS, c.id + '.stderr.txt'), stderr, 'utf8')
  const calls = extractCalls(events)
  const state = verifyBusinessState(before, readBusinessState(workspace.db), calls)
  const reply = events.filter(e => e.type === 'text').map(e => e.text).filter(Boolean).join(' ').trim()
  const thinking = events.filter(e => e.type === 'thinking').map(e => e.text).filter(Boolean).join(' | ')
  const session = events.find(e => e.type === 'session')
  const isolationError = !session?.sessionId ? '没有独立会话标识'
    : typeof session.cwd !== 'string' || resolve(session.cwd) !== workspace.cwd ? '会话工作目录与私有目录不一致'
      : usedSessions.has(session.sessionId) ? '用例复用了已有会话' : ''
  if (session?.sessionId) usedSessions.add(session.sessionId)
  const error = processFailure(outcome) || isolationError
  const verdict = error ? { pass: false, why: '运行错误: ' + error }
    : !state.pass ? { pass: false, why: state.why } : judge(c.check, calls, reply)

  const result = {
    id: c.id,
    workspace: workspace.cwd,
    sessionId: session?.sessionId,
    process: outcome.process,
    durationMs: Date.now() - caseStarted,
    text: c.text,
    expect: c.expect,
    check: c.check,
    calls,
    state,
    usedWeb: calls.some(c => isWeb(c.tool)),
    reply,
    thinking: thinking.slice(0, 300),
    stderr: stderr.trim().slice(0, 300),
    error,
    ...verdict,
  }
  writeFileSync(join(RUNS, c.id + '.jsonl'), events.map(e => JSON.stringify(e)).join('\n'), 'utf8')
  const biz = calls.filter(x => isRecord(x.tool) || isKnowledge(x.tool) || isWeb(x.tool)).map(x => x.tool)
  console.log(
    `[${String(++completed).padStart(2, '0')}/${cases.length}] ${c.id} ${verdict.pass ? 'PASS' : 'FAIL'}` +
    ` | ${biz.join('+') || '无业务工具'} | ${verdict.why}`
  )
  return result
  } catch (error) {
    const message = error.stack || String(error)
    writeFileSync(join(RUNS, c.id + '.runner-error.txt'), message)
    console.log('[' + (++completed) + '/' + cases.length + '] ' + c.id + ' FAIL | ' + error.message)
    return { id: c.id, text: c.text, expect: c.expect, check: c.check, calls: [], reply: '',
      pass: false, why: '跑测执行失败: ' + error.message, error: message, durationMs: Date.now() - caseStarted }
  } finally { active-- }
})

let sourceError = ''
try { workspaces.verifySource() } catch (error) { sourceError = error.message }
const summary = { startedAt, ranAt: new Date().toISOString(), runId: workspaces.id,
  net: options.net, overlay, skipped, skippedCount: skipped.length,
  webCaseIds: results.filter(r => r.usedWeb).map(r => r.id),
  jobs: options.jobs, peakActive, wallMs: Date.now() - started, timeoutMs: options.timeoutMs,
  isolation: { mode: options.jobs === 1 ? 'serial' : 'parallel', directory: workspaces.directory, template: workspaces.template,
    inputHashes: workspaces.inputHashes, sourceUnchanged: !sourceError, sourceError }, results }
writeFileSync(join(RUN_OUT, 'results.json'), JSON.stringify(summary, null, 2), 'utf8')
writeFileSync(join(OUT, 'results.json'), JSON.stringify(summary, null, 2), 'utf8')

const total = results.length
const pass = results.filter(r => r.pass === true).length
const rate = ((pass / total) * 100).toFixed(0)
console.log(`\n== 通过 ${pass}/${total}（${rate}%），失败 ${total - pass} ==`)
console.log('联网调用用例：' + (summary.webCaseIds.join(', ') || '无') + `；${skipped.length} skipped`)
for (const r of results.filter(x => x.pass !== true)) console.log(`  ${r.id} ${r.text} → ${r.why}`)
console.log(`\n事件流：${RUNS}`)
console.log(`汇总：${join(OUT, 'results.json')}`)

console.log('wallMs=' + summary.wallMs + ' jobs=' + options.jobs + ' peakActive=' + peakActive)
if (sourceError) console.error(sourceError)
process.exitCode = resultExitCode(results, sourceError)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1 })
}
