#!/usr/bin/env node
/**
 * 小迈 · 一迈一记 —— 手机页 BFF。
 *
 * 职责只有三件：
 *   1. 把页面发来的一句话，转成一次 dsh headless 调用（cwd = 本仓库，所以 mock/db、knowledge 都对得上）
 *   2. 把 `--json` 事件流翻成 SSE，让前端知道"现在在查知识库"而不是干等
 *   3. 记住 sessionId，让下一句能续上同一个会话
 *
 * 不改 agent 的任何一行：人设、8 个工具、知识库、跑测全部复用。
 *
 * 为什么请求要串行：mock/db/*.json 没有锁，两个进程同时写会互相覆盖。
 * 单进程单队列是最省事的正确解，不要改成多 worker。
 *
 * 用法：node app/server.mjs        （默认 http://127.0.0.1:8787 ）
 * 手机访问：node app/server.mjs --host 0.0.0.0，然后开 http://<局域网IP>:8787
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile, stat, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'
import { mergeSources, parseFetchSource, parseSearchSources } from '../lib/web-sources.mjs'
import { normalizeBaby, readProfile, summarize, writeProfile } from '../dsh-plugin-xiaomai/profile.js'
import * as localAsr from '../lib/local-asr.mjs'
import * as streamingAsr from '../lib/streaming-asr.mjs'
import { handleUpgrade } from '../lib/ws.mjs'
import * as history from '../lib/history.mjs'
import { ChatRequests } from '../lib/chat-requests.mjs'
import { cleanupReceipts } from '../dsh-plugin-xiaomai/storage.js'

const APP = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(APP, '..')
const WEB = join(APP, 'web')
const requests = new ChatRequests(join(APP, 'data/requests'))

/* 这个进程自己是什么时候起来的、当时的 server.mjs 是哪一版。
   静态文件是每次请求现读磁盘的，所以「改了后端但没重启」会出现
   页面是新代码、BFF 是旧代码的错位——错误文案、字段都可能对不上。
   /api/health 把这件事报出来，页面才能在开口之前提醒一句。 */
const SERVER_FILE = fileURLToPath(import.meta.url)
const BOOTED_AT = Date.now()
const BOOTED_MTIME = (() => {
  try { return statSync(SERVER_FILE).mtimeMs } catch { return 0 }
})()

const argv = process.argv.slice(2)
const flag = name => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const PORT = Number(flag('--port') || process.env.PORT || 8787)
const HOST = flag('--host') || process.env.HOST || '127.0.0.1'

const DSH_EXE = process.env.DSH_EXE || 'D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe'
const DSH_CLI = process.env.DSH_CLI ||
  'D:/appDownload/DeepSeekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
const TURN_TIMEOUT_MS = Number(process.env.TURN_TIMEOUT_MS || 180000)
const CHAT_PATCH = process.env.CHAT_PATCH || join(APP, 'overlay.yml')
/** 数据库目录：档案只在这里读写，插件那边只读。 */
const DB_DIR = join(ROOT, 'mock/db')

/* ---- 语音转写：本地优先，云端可选 ----
 * 默认走本机 SenseVoice（lib/local-asr.mjs）：模型与 dsh 的语音输入插件共用一份
 * （~/.dsh/speech-to-text/sensevoice/models），运行时用 dsh 自带的 sherpa-onnx，
 * 不花钱、不联网、录音不出本机。
 * 若显式给了 ASR_URL，则改走 OpenAI 兼容的 /audio/transcriptions（硅基流动、
 * 阿里百炼兼容模式等都是这个形状），用于模型未就绪或想换更强模型的场景。
 * 两条都不可用时明确返回 501，不许让页面假装听懂了。
 */
const ASR_URL = process.env.ASR_URL || ''
const ASR_KEY = process.env.ASR_KEY || ''
const ASR_MODEL = process.env.ASR_MODEL || 'whisper-1'
const ASR_MAX_BYTES = 8 * 1024 * 1024


/** 工具名 → 给家长看的动作短语。不解释检索分类，只说在干什么。 */
const ACTION = {
  read_profile: '翻档案',
  search_knowledge: '查知识库',
  read_knowledge: '翻知识库原文',
  query_history: '查记录',
  register_feeding: '记喂养',
  register_diaper: '记尿布',
  register_growth: '记生长',
  register_diary: '记随手记',
  update_record: '更正记录',
  web_search: '查最新资料',
  web_fetch: '读网页',
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

/* ---- 引擎错误：先翻成人话，再把原文降为 detail ----
 * 家长看到「Insufficient Balance (request_id: 3593f611-…)」既读不懂也做不了什么。
 * 能自己解决的那几类（额度、登录、排队、网络、超时）说清楚怎么办；认不出来的保留原文——
 * 猜错比直说更糟。原文一律留在 detail 里，客服排查还要靠它。
 */
const ENGINE_FAILURES = [
  { kind: 'quota', test: /insufficient balance|account_quota|quota|余额|欠费|\b402\b/i,
    message: '账号额度用完了，这一轮没跑成。充值后把刚才那句再发一次就好——档案和记录都还在。' },
  { kind: 'auth', test: /invalid api key|unauthorized|\b401\b|\b403\b|未授权|登录失效/i,
    message: '登录状态失效了：在桌面版重新登录一次，再回来发这句话。' },
  { kind: 'busy', test: /rate.?limit|too many requests|overloaded|\b429\b|限流|繁忙/i,
    message: '模型服务这会儿在排队，等十几秒再发一次通常就好。' },
  { kind: 'network', test: /econn|enotfound|fetch failed|network|socket hang|连不上|代理/i,
    message: '连不上模型服务，检查一下网络或代理再试。' },
  { kind: 'timeout', test: /timed out|timeout|超时/i,
    message: '这一轮超时了，可以再发一次；一直超时的话，把问题拆短一点问。' },
]

/** 把失败原文翻成 { kind, message, detail }：message 给人看，detail 给排查用。 */
function engineErrorView (raw, stderr = '') {
  const text = String(raw || '模型调用失败').trim()
  const hit = ENGINE_FAILURES.find(item => item.test.test(text))
  const noise = String(stderr).split('\n').filter(line => /error|Error|失败/.test(line)).slice(-2).join('\n')
  const detail = [hit ? text : '', noise].filter(Boolean).join('\n').trim()
  return { kind: hit?.kind || 'engine', message: hit ? hit.message : text, detail }
}

// ---- 串行队列：保证同一时刻只有一轮在写 mock/db ----
let tail = Promise.resolve()
function enqueue (task) {
  const run = tail.then(task, task)
  tail = run.then(() => {}, () => {})
  return run
}

function send (res, payload) {
  res.chatEvents?.push(payload)
  if (!res.destroyed && !res.writableEnded) res.write('data: ' + JSON.stringify(payload) + '\n\n')
}

/** 从 tool_result 的 JSON 字符串里认出"写入成功"，翻成一张卡片。 */
/**
 * 卡片只搬字段，不做文案。
 * 枚举翻译放在前端（DIAPER_KIND 等映射表），否则「poop」这种内部枚举值会漏到家长眼前。
 */
function cardFrom (tool, resultText) {
  if (typeof resultText !== 'string' || !tool?.startsWith('register_')) return null
  let data
  try { data = JSON.parse(resultText) } catch { return null }
  if (data?.ok !== true || !data.record) return null
  const r = data.record
  return {
    type: 'card',
    card: {
      tool,
      id: r.id,
      at: r.happenedAt || r.measuredAt || r.createdAt || '',
      kind: r.kind || '',
      amountMl: typeof r.amountMl === 'number' ? r.amountMl : null,
      color: r.color || '',
      texture: r.texture || '',
      metric: r.metric || '',
      value: typeof r.value === 'number' ? r.value : null,
      unit: r.unit || '',
      note: r.note || r.text || '',
    },
  }
}

function webSourcesFrom (tool, resultText) {
  if (tool === 'web_search') return parseSearchSources(resultText)
  if (tool === 'web_fetch') {
    const source = parseFetchSource(resultText)
    return source ? [source] : []
  }
  return []
}

async function runTurn ({ text, sessionId, res, onChild }) {
  const args = ['--expose-internals', DSH_CLI, '--profile', 'headless',
    '--patch', CHAT_PATCH,
    '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json']
  if (sessionId) args.push('--session-id', sessionId)
  args.push(text)

  const child = spawn(DSH_EXE, args, {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    WindowsHide: true,
  })
  onChild(child)

  const decoder = new StringDecoder('utf8')
  let buffer = ''
  let finalSessionId = null
  let finalText = ''
  let usage = null
  let stderr = ''
  let done = false
  // tool_result 事件只带 callId，不带工具名；要靠 tool_call 时建的映射补回来。
  const callTools = new Map()
  let webSourceList = []
  let sourceLimitWarned = false
  const cards = []       // 存进历史展柜用；只是渲染数据的副本，不影响 SSE

  child.stderr.on('data', chunk => { stderr += decoder.write(chunk) })

  child.stdout.on('data', chunk => {
    buffer += decoder.write(chunk)
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      let event
      try { event = JSON.parse(line) } catch { continue }

      if (event.type === 'session') {
        finalSessionId = event.sessionId
        send(res, { type: 'session', sessionId: event.sessionId })
      } else if (event.type === 'status' && event.phase === 'step_end' && event.usage) {
        usage = event.usage
      } else if (event.type === 'thinking') {
        if (event.text) send(res, { type: 'thinking', text: event.text })
      } else if (event.type === 'tool_call') {
        if (event.callId) callTools.set(event.callId, event.tool)
        send(res, {
          type: 'tool',
          tool: event.tool,
          label: ACTION[event.tool] || event.tool,
          input: event.input || {},
        })
      } else if (event.type === 'tool_result') {
        const tool = event.tool || callTools.get(event.callId)
        send(res, {
          type: 'tool_result',
          tool,
          ok: event.status === 'completed',
        })
        const card = cardFrom(tool, event.result)
        if (card) { cards.push(card.card); send(res, card) }
        const sources = webSourcesFrom(tool, event.result)
        if (sources.length) {
          const merged = mergeSources(webSourceList, sources)
          if (merged.length > 6 && !sourceLimitWarned) {
            console.warn('[sources] 一轮来源超过 6 条，已丢弃尾部来源')
            sourceLimitWarned = true
          }
          webSourceList = merged.slice(0, 6)
          send(res, { type: 'sources', items: webSourceList })
        }
      } else if (event.type === 'text') {
        finalText += event.text || ''
        send(res, { type: 'text', text: event.text || '' })
      } else if (event.type === 'final') {
        done = true
        res.chatEngineConcluded = true
        const failure = event.reason?.kind === 'completed' ? null
          : event.reason?.error || { message: '这一轮没有完成，请先确认记录后再重发' }
        if (failure) {
          // 引擎"正常退出"但模型那一侧报错，必须当错误展示，不能假装这轮说完了。
          send(res, { type: 'error', ...engineErrorView(failure.message, stderr) })
          return
        }
        send(res, {
          type: 'done',
          sessionId: event.sessionId || finalSessionId,
          usage,
          totalTokens: usage?.totalTokens ?? null,
        })
        // 历史只存展示过的东西：用户那句、助手那段、卡片、来源。
        saveTurn({
          sessionId: event.sessionId || finalSessionId,
          text,
          assistant: { text: finalText, cards, sources: webSourceList },
        })
      }
    }
  })

  const timeout = setTimeout(() => { child.kill() }, TURN_TIMEOUT_MS)

  await new Promise(resolveDone => {
    child.on('close', code => {
      clearTimeout(timeout)
      if (!done) {
        const reason = code === 0 ? '进程结束但没有 final 事件' : '引擎退出码 ' + code
        send(res, { type: 'error', ...engineErrorView(reason, stderr) })
      }
      resolveDone()
    })
    child.on('error', error => {
      clearTimeout(timeout)
      send(res, { type: 'error', message: '引擎没起来：' + error.message })
      resolveDone()
    })
  })
}

async function handleChat (req, res) {
  const body = await readBody(req)
  let payload
  try { payload = JSON.parse(body || '{}') } catch {
    res.writeHead(400); res.end('bad json'); return
  }
  const text = String(payload.text || '').trim()
  if (!text) { res.writeHead(400); res.end('empty text'); return }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.write(': connected\n\n')

  let child = null
  let aborted = false
  res.on('close', () => {
    if (!res.writableEnded) { aborted = true; child?.kill() }
  })

  await enqueue(async () => {
    if (aborted) return
    let ticket
    try {
      ticket = await requests.claim({ requestId: payload.requestId ?? randomUUID(), text, sessionId: payload.sessionId })
      if (ticket.replay) {
        for (const event of ticket.replay) send(res, event)
        return
      }
      res.chatEvents = []
      if (ticket.notice) send(res, { type: 'text', text: ticket.notice + '。' })
      await runTurn({
        text,
        sessionId: payload.sessionId || null,
        res,
        onChild: c => { child = c; res.chatEngineStarted = true },
      })
    } catch (error) {
      send(res, { type: 'error', message: error.message })
    } finally {
      if (ticket && !ticket.replay) {
        try {
          const state = await requests.finish(ticket, res.chatEvents || [], {
            executionStarted: res.chatEngineStarted, engineConcluded: res.chatEngineConcluded,
          })
          if (state === 'uncertain') send(res, { type: 'error', message: '这次可能已经记入，请先查记录，避免重复登记' })
        } catch (error) {
          console.warn('[requests] 回执保存失败：' + error.message)
          send(res, { type: 'error', message: '这次请求的结果尚未确认，请先查记录，避免重复登记' })
        }
      }
    }
  })

  if (!res.writableEnded) res.end()
}

function readBody (req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectBody)
  })
}

function readBinary (req, limit) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { rejectBody(new Error('录音太长（上限 ' + Math.round(limit / 1048576) + 'MB）')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', rejectBody)
  })
}

function json (res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

/** 历史写入失败不能影响这轮回复——最坏情况只是这一轮没进展柜。 */
function saveTurn ({ sessionId, text, assistant }) {
  if (!sessionId) return
  history.appendTurn({ sessionId, userText: text, assistant })
    .catch(error => console.warn('[history] 写入失败：' + error.message))
}

/**
 * 语音 → 文字。默认本机识别；显式配置 ASR_URL 时改走云端（OpenAI 兼容形状）。
 * 客户端上传什么格式都行（webm/opus、wav、mp4），本机路径靠 ffmpeg 解码。
 */
async function handleAsr (req, res) {
  const local = localAsr.availability()
  if (!ASR_URL && !local.ok) {
    return json(res, 501, {
      ok: false,
      reason: '没有可用的语音识别后端',
      hint: '本机模型未就绪（' + local.detail + '）。' +
        '也可以在启动时给 ASR_URL + ASR_KEY，改走云端。',
    })
  }

  let audio
  try {
    audio = await readBinary(req, ASR_MAX_BYTES)
  } catch (error) {
    return json(res, 413, { ok: false, reason: error.message })
  }
  if (!audio.length) return json(res, 400, { ok: false, reason: '收到的录音是空的' })

  const type = String(req.headers['content-type'] || 'audio/webm').split(';')[0]
  const ext = /wav/.test(type) ? 'wav' : /mp4|aac|m4a/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : 'webm'

  if (!ASR_URL) {
    const dir = await mkdtemp(join(tmpdir(), 'xiaomai-asr-'))
    const file = join(dir, 'voice.' + ext)
    try {
      await writeFile(file, audio)
      const out = await localAsr.transcribe(file)
      if (!out.text) return json(res, 200, { ok: false, reason: '这段没听清，再说一次？', engine: 'local' })
      return json(res, 200, {
        ok: true,
        text: out.text,
        engine: 'local',
        ms: out.ms,
        loadMs: out.loadMs,
        durationSec: out.durationSec,
      })
    } catch (error) {
      return json(res, 500, { ok: false, reason: '本机识别失败：' + error.message, code: error.code })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  const form = new FormData()
  form.append('file', new Blob([audio], { type }), 'voice.' + ext)
  form.append('model', ASR_MODEL)
  form.append('language', 'zh')

  try {
    const upstream = await fetch(ASR_URL, {
      method: 'POST',
      headers: ASR_KEY ? { Authorization: 'Bearer ' + ASR_KEY } : {},
      body: form,
      signal: AbortSignal.timeout(30000),
    })
    const payload = await upstream.json().catch(() => null)
    if (!upstream.ok) {
      return json(res, 502, {
        ok: false,
        reason: '转写服务返回 ' + upstream.status,
        detail: payload ? JSON.stringify(payload).slice(0, 300) : '',
      })
    }
    const text = String(payload?.text || '').trim()
    if (!text) return json(res, 502, { ok: false, reason: '转写服务没有返回文字' })
    return json(res, 200, { ok: true, text, engine: 'remote' })
  } catch (error) {
    return json(res, 502, { ok: false, reason: '连不上转写服务：' + error.message })
  }
}

/** 32 位 float 采样（-1..1）→ 16k 单声道 16 位 WAV。第二遍精修要能落成文件给 ffmpeg/sherpa 吃。 */
function pcmToWav (samples, sampleRate = 16000) {
  const dataBytes = samples.length * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)              // PCM
  buf.writeUInt16LE(1, 22)              // 单声道
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2)
  }
  return buf
}

/** 只有标点的"文本"不算听到人说话。
 *  实测：静音时 zipformer 会稳定吐出「.」「。」这类伪结果，直接写进输入框很难看。 */
const hasSpeech = text => /[^\s\p{P}\p{S}]/u.test(text || '')

/** 整段 RMS 低于这个值就当作"没有语音"。16k 单声道归一化到 [-1,1]：
 *  正常说话约 0.02–0.1，安静房间约 0.001–0.004。阈值放在中间偏保守，
 *  宁可漏掉很轻的耳语，也不要让幻觉文字进输入框。 */
const SILENCE_RMS = 0.003

/**
 * 边说边出字：WebSocket 上的流式识别。
 *
 * 协议（越少越好，小程序端才好照抄）：
 *   客户端 → 二进制帧：Int16LE、16kHz、单声道 PCM（任意长度，服务端按偶数对齐）
 *   客户端 → 文本帧：{"type":"stop"} 收尾、{"type":"reset"} 丢句重来
 *   服务端 → {"type":"ready"} / {"type":"partial","text"} / {"type":"final","text"}
 *            / {"type":"refined","text"} / {"type":"error","reason"}
 *
 * 两遍：流式给即时文本，松手先用它定稿（用户不用等），再用 SenseVoice 整段重解一遍，
 * 结果不同就补一条 refined 静默替换。精修失败不影响已定稿的内容，只少一次纠正。
 */
async function handleAsrStream (ws) {
  const state = streamingAsr.availability()
  if (!state.ok) {
    ws.send(JSON.stringify({ type: 'error', reason: '流式识别不可用：' + state.detail }))
    ws.close()
    return
  }
  let session
  const t0 = Date.now()
  try {
    session = await streamingAsr.createSession()
  } catch (error) {
    ws.send(JSON.stringify({ type: 'error', reason: '流式模型加载失败：' + error.message }))
    ws.close()
    return
  }
  ws.send(JSON.stringify({ type: 'ready', loadMs: Date.now() - t0 }))

  let tail = Buffer.alloc(0)     // 奇数字节先存着，等下一帧凑成 16 位
  let keep = []                  // 整段 PCM，留给第二遍精修；超 60s 就不再攒
  let keepSamples = 0
  let sumSq = 0                  // 能量累计：判断"到底有没有人说话"
  const MAX_KEEP = 16000 * 60
  let busy = false               // stop 处理期间再来帧就丢掉，别让两遍抢同一个会话

  const send = obj => ws.send(JSON.stringify(obj))

  ws.on('message', async msg => {
    if (!msg.binary) {
      let cmd
      try { cmd = JSON.parse(msg.text) } catch { return }
      if (cmd.type === 'reset') {
        session.reset()
        keep = []; keepSamples = 0
        send({ type: 'reset' })
        return
      }
      if (cmd.type === 'stop') {
        if (busy) return
        busy = true
        try {
          const raw = session.finish()
          // 全程几乎没声音（rms 低于门限）= 用户点了麦克风但没说话。
          // 这种输入模型会幻觉：实测静音下 SenseVoice 吐过韩文「그.」、流式模型吐过「。」。
          // 宁可说"没听清"，也不要把幻觉写进输入框。
          const rms = keepSamples ? Math.sqrt(sumSq / keepSamples) : 0
          const loud = rms >= SILENCE_RMS
          const streamed = loud && hasSpeech(raw) ? raw : ''
          const ms = Date.now() - t0
          send({ type: 'final', text: streamed, ms, refine: keepSamples > 0, rms: +rms.toFixed(4) })
          // 第二遍：整段重解，静默纠正错字（"放时间"→"开饭时间"这种）
          if (streamed && keepSamples > 800) {
            const dir = await mkdtemp(join(tmpdir(), 'xiaomai-stream-'))
            const file = join(dir, 'keep.wav')
            try {
              const all = new Float32Array(keepSamples)
              let offset = 0
              for (const chunk of keep) { all.set(chunk, offset); offset += chunk.length }
              await writeFile(file, pcmToWav(all))
              const out = await localAsr.transcribe(file)
              if (hasSpeech(out.text) && out.text !== streamed) send({ type: 'refined', text: out.text, ms: out.ms })
            } catch (error) {
              console.warn('[asr-stream] 精修失败：' + error.message)
            } finally {
              await rm(dir, { recursive: true, force: true })
            }
          }
          session.reset()
          keep = []; keepSamples = 0
          send({ type: 'done' })
        } catch (error) {
          send({ type: 'error', reason: '收尾失败：' + error.message })
        } finally {
          busy = false
        }
      }
      return
    }

    if (busy || !msg.data?.length) return
    const buf = tail.length ? Buffer.concat([tail, msg.data]) : msg.data
    const usable = buf.length - (buf.length % 2)
    tail = usable === buf.length ? Buffer.alloc(0) : buf.subarray(usable)
    if (!usable) return
    const samples = new Float32Array(usable / 2)
    for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2) / 32768

    if (keepSamples < MAX_KEEP) {
      keep.push(samples); keepSamples += samples.length
      for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i]
    }

    const out = session.push(samples)
    if (out.changed && hasSpeech(out.text)) send({ type: 'partial', text: out.text })
    if (out.final && hasSpeech(out.text)) {
      // 端点检测认为这句说完了：自动收尾，用户不用抬手
      send({ type: 'endpoint', text: out.text })
    }
  })

  ws.on('close', () => { try { session.free() } catch {} })
}

async function serveStatic (req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const target = normalize(join(WEB, rel))
  if (!target.startsWith(WEB + sep) && target !== join(WEB, 'index.html')) {
    res.writeHead(403); res.end('forbidden'); return
  }
  try {
    const info = await stat(target)
    if (!info.isFile()) throw new Error('not a file')
    const body = await readFile(target)
    res.writeHead(200, {
      'Content-Type': MIME[extname(target)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    })
    res.end(body)
  } catch {
    res.writeHead(404); res.end('not found')
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'))
  if (req.method === 'POST' && url.pathname === '/api/chat') return handleChat(req, res)
  if (req.method === 'POST' && url.pathname === '/api/asr') return handleAsr(req, res)

  if (req.method === 'GET' && url.pathname === '/api/sessions') {
    return json(res, 200, { ok: true, items: await history.listSessions() })
  }
  const sessionMatch = url.pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]+)$/)
  if (sessionMatch) {
    const id = sessionMatch[1]
    if (req.method === 'GET') {
      const doc = await history.getSession(id)
      return doc ? json(res, 200, { ok: true, session: doc }) : json(res, 404, { ok: false, reason: '没有这个会话' })
    }
    if (req.method === 'DELETE') {
      const removed = await history.deleteSession(id)
      return json(res, removed ? 200 : 404, { ok: removed })
    }
  }
  /* 宝宝档案：家长在页面手填，agent 侧只有一个只读工具。
     写入口只在这里，因为插件和 BFF 是两个进程，同时对同一个 JSON 做整文件覆盖会丢更新。 */
  if (url.pathname === '/api/profile') {
    if (req.method === 'GET') {
      return json(res, 200, { ok: true, ...summarize(await readProfile(DB_DIR)) })
    }
    if (req.method === 'PUT') {
      let payload
      try { payload = JSON.parse(await readBody(req)) } catch {
        return json(res, 400, { ok: false, reason: '请求体不是 JSON' })
      }
      const patch = payload && payload.baby
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        return json(res, 400, { ok: false, reason: 'baby 必须是对象' })
      }
      // 合并语义：只改传上来的字段，没传的保持原值。要清空必须显式给 null，
      // 这样前端漏传一个字段不会把档案悄悄擦掉。
      const current = await readProfile(DB_DIR)
      const { baby, errors } = normalizeBaby({ ...current.baby, ...patch })
      if (errors.length) return json(res, 400, { ok: false, reason: errors[0], errors })
      const doc = await writeProfile(DB_DIR, baby, String(payload.by || 'page').slice(0, 20))
      return json(res, 200, { ok: true, ...summarize(doc) })
    }
    return json(res, 405, { ok: false, reason: '档案只支持 GET / PUT' })
  }

  if (url.pathname === '/api/health') {
    const asr = localAsr.availability()
    const stream = streamingAsr.availability()
    // 磁盘上的 server.mjs 比本进程启动时新 → 本进程是旧代码，改动还没生效。
    let stale = false
    try { stale = statSync(SERVER_FILE).mtimeMs > BOOTED_MTIME + 1 } catch {}
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({
      ok: existsSync(DSH_EXE) && existsSync(join(ROOT, 'mock/db')),
      engine: DSH_EXE,
      engineExists: existsSync(DSH_EXE),
      cwd: ROOT,
      startedAt: new Date(BOOTED_AT).toISOString(),
      uptimeSec: Math.round((Date.now() - BOOTED_AT) / 1000),
      stale,
      asr: ASR_URL ? 'remote' : asr.ok ? 'local' : 'missing',
      asrLocal: asr.ok ? { model: asr.model, threads: asr.threads, sizeMB: asr.sizeMB } : asr.reason,
      asrStream: stream.ok ? { ready: true, threads: stream.threads } : { ready: false, reason: stream.reason },
      asrRemote: ASR_URL ? ASR_URL.replace(/\/[^/]*$/, '/…') : null,
    }))
    return
  }
  return serveStatic(req, res, url.pathname)
})

// 语音流式识别走 WebSocket：小程序端只能 connectSocket，没有别的选择。
server.on('upgrade', (req, socket) => {
  const path = (req.url || '').split('?')[0]
  if (path !== '/api/asr-stream') { socket.destroy(); return }
  handleUpgrade(req, socket, '/api/asr-stream', ws => {
    handleAsrStream(ws).catch(error => {
      try { ws.send(JSON.stringify({ type: 'error', reason: error.message })); ws.close() } catch {}
    })
  })
})

// Do not accept traffic before the startup journal compaction has committed.
await requests.cleanup()
await cleanupReceipts(DB_DIR)
server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST
  console.log('小迈手机页：http://' + shown + ':' + PORT)
  if (HOST === '0.0.0.0') console.log('局域网内手机可直接访问同一端口；Windows 防火墙需放行。')
  console.log('引擎：' + (existsSync(DSH_EXE) ? 'OK' : '找不到 DeepSeek Harness（用 DSH_EXE 指定）'))

  // 首次识别要读 239MB 权重（约 2.6s）。放在启动时预热，用户第一句话就不用等这一下。
  if (ASR_URL) {
    console.log('语音：走云端 ' + ASR_URL.replace(/\/[^/]*$/, '/…'))
  } else if (localAsr.availability().ok) {
    const t0 = Date.now()
    localAsr.warmup()
      .then(() => console.log('语音：本机 SenseVoice 已预热 ' + (Date.now() - t0) + 'ms'))
      .catch(error => console.log('语音：预热失败 ' + error.message))
  } else {
    console.log('语音：' + localAsr.availability().detail)
  }

  // 流式模型还要单独预热：用户按下麦克风的瞬间不该在等 2.4s 加载
  const streamState = streamingAsr.availability()
  if (streamState.ok) {
    const t1 = Date.now()
    streamingAsr.warmup()
      .then(() => console.log('语音流式：已预热 ' + (Date.now() - t1) + 'ms，ws://…/api/asr-stream'))
      .catch(error => console.log('语音流式：预热失败 ' + error.message))
  } else {
    console.log('语音流式：未启用（' + streamState.detail + '）')
  }
})
