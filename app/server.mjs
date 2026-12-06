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
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'

const APP = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(APP, '..')
const WEB = join(APP, 'web')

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

/** 工具名 → 给家长看的动作短语。不解释检索分类，只说在干什么。 */
const ACTION = {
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

// ---- 串行队列：保证同一时刻只有一轮在写 mock/db ----
let tail = Promise.resolve()
function enqueue (task) {
  const run = tail.then(task, task)
  tail = run.then(() => {}, () => {})
  return run
}

function send (res, payload) {
  res.write('data: ' + JSON.stringify(payload) + '\n\n')
}

/** 从 tool_result 的 JSON 字符串里认出"写入成功"，翻成一张卡片。 */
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
      note: r.note || r.text || '',
    },
  }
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
        if (card) send(res, card)
      } else if (event.type === 'text') {
        finalText += event.text || ''
        send(res, { type: 'text', text: event.text || '' })
      } else if (event.type === 'final') {
        done = true
        const failure = event.reason?.kind === 'error' ? event.reason.error : null
        if (failure) {
          // 引擎"正常退出"但模型那一侧报错，必须当错误展示，不能假装这轮说完了。
          send(res, {
            type: 'error',
            message: failure.message || '模型调用失败',
            detail: stderr.split('\n').filter(line => /error|Error|失败/.test(line)).slice(-2).join('\n'),
          })
          return
        }
        send(res, {
          type: 'done',
          sessionId: event.sessionId || finalSessionId,
          usage,
          totalTokens: usage?.totalTokens ?? null,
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
        send(res, {
          type: 'error',
          message: reason,
          detail: stderr.split('\n').filter(line => /error|Error|失败/.test(line)).slice(-3).join('\n'),
        })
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
  req.on('close', () => {
    if (!res.writableEnded) { aborted = true; child?.kill() }
  })

  await enqueue(async () => {
    if (aborted) return
    try {
      await runTurn({
        text,
        sessionId: payload.sessionId || null,
        res,
        onChild: c => { child = c },
      })
    } catch (error) {
      send(res, { type: 'error', message: error.message })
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
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({
      ok: existsSync(DSH_EXE) && existsSync(join(ROOT, 'mock/db')),
      engine: DSH_EXE,
      engineExists: existsSync(DSH_EXE),
      cwd: ROOT,
    }))
    return
  }
  return serveStatic(req, res, url.pathname)
})

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST
  console.log('小迈手机页：http://' + shown + ':' + PORT)
  if (HOST === '0.0.0.0') console.log('局域网内手机可直接访问同一端口；Windows 防火墙需放行。')
  console.log('引擎：' + (existsSync(DSH_EXE) ? 'OK' : '找不到 DeepSeek Harness（用 DSH_EXE 指定）'))
})
