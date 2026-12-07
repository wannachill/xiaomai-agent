#!/usr/bin/env node
/**
 * 流式识别的端到端验收：像真实用户那样，每 100ms 送一帧，看字是不是在长。
 *
 * 用真实音频而不是 mock：只有真实分片下 partial 才会反复改写，mock 看不出上屏手感。
 * 用法：
 *   node tools/test-asr-stream.mjs /tmp/zh.wav     真实音频，应出现 partial → final → refined
 *   node tools/test-asr-stream.mjs --silence       纯静音，必须一条文本都不出（幻觉回归）
 */
import { spawn } from 'node:child_process'

const silence = process.argv.includes('--silence')
const file = process.argv[2] || 'zh.wav'
const PORT = process.env.PORT || 8787
const STEP_MS = 100

let samples
if (silence) {
  samples = new Float32Array(16000 * 3)   // 3 秒纯零
} else {
  const chunks = []
  await new Promise((ok, bad) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'])
    ff.stdout.on('data', c => chunks.push(c))
    ff.on('error', bad)
    ff.on('exit', code => (code === 0 ? ok() : bad(new Error('ffmpeg exit ' + code))))
  })
  const raw = Buffer.concat(chunks)
  samples = new Float32Array(raw.length / 4)
  for (let i = 0; i < samples.length; i++) samples[i] = raw.readFloatLE(i * 4)
}

const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/api/asr-stream')
ws.binaryType = 'arraybuffer'

let t0 = 0
let firstPartial = null
let lastPartialAt = 0
let finals = []
let partials = []

ws.onopen = () => {
  const per = 1600                        // 100ms @16k
  let offset = 0
  const t = setInterval(() => {
    if (offset >= samples.length) {
      clearInterval(t)
      return
    }
    const slice = samples.subarray(offset, Math.min(offset + per, samples.length))
    offset += per
    if (!t0) t0 = Date.now()
    const pcm = new Int16Array(slice.length)
    for (let i = 0; i < slice.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, slice[i])) * 32767)
    ws.send(pcm.buffer)
    if (offset >= samples.length) {
      clearInterval(t)
      // 最后一帧发完再等一下模型把尾巴解完，然后收尾（相当于用户抬手）
      setTimeout(() => ws.send(JSON.stringify({ type: 'stop' })), 250)
    }
  }, STEP_MS)
}

ws.onmessage = event => {
  const msg = JSON.parse(event.data)
  const now = Date.now()
  if (msg.type === 'ready') {
    console.log('ready  loadMs=' + msg.loadMs)
    return
  }
  if (msg.type === 'partial') {
    if (firstPartial === null) firstPartial = now - t0
    lastPartialAt = now
    partials.push(msg.text)
    console.log('partial  +' + String(now - t0).padStart(4) + 'ms  ' + msg.text)
    return
  }
  if (msg.type === 'final') {
    finals.push({ kind: 'stream', text: msg.text, at: now - t0, ms: msg.ms })
    console.log('final    +' + String(now - t0).padStart(4) + 'ms  ' + msg.text)
    return
  }
  if (msg.type === 'refined') {
    finals.push({ kind: 'refined', text: msg.text, at: now - t0, ms: msg.ms })
    console.log('refined  +' + String(now - t0).padStart(4) + 'ms  ' + msg.text)
    return
  }
  if (msg.type === 'done') {
    console.log('done     +' + String(now - t0).padStart(4) + 'ms')
    if (silence) {
      // 静音回归：任何非空文本都算幻觉泄漏，直接失败
      const leaked = [...partials, ...finals.map(f => f.text)].filter(t => String(t || '').trim())
      console.log(leaked.length ? 'FAIL 静音输出了文本：' + JSON.stringify(leaked) : 'PASS 静音无文本')
      ws.close()
      process.exitCode = leaked.length ? 1 : 0
      return
    }
    const audioSec = +(samples.length / 16000).toFixed(2)
    console.log(JSON.stringify({
      audioSec,
      firstPartialMs: firstPartial,
      streamFinalLagMs: finals.find(f => f.kind === 'stream')?.at,
      refinedLagMs: finals.find(f => f.kind === 'refined')?.at,
      refinedMs: finals.find(f => f.kind === 'refined')?.ms,
      texts: finals,
    }, null, 2))
    ws.close()
    return
  }
  if (msg.type === 'error') console.log('error  ' + msg.reason)
}

ws.onclose = () => process.exit(0)
ws.onerror = () => { console.error('连不上 ws://127.0.0.1:' + PORT); process.exit(1) }
