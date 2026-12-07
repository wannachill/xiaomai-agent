/**
 * 流式语音识别（streaming zipformer，CPU，离线）。
 *
 * 与 local-asr.mjs 的分工：
 *   streaming-asr = 第一遍，边说边出字，抢延迟，容忍错字；
 *   local-asr     = 第二遍，松手后用 SenseVoice 整段重解，保准确率。
 * 两段结果都拿不到时不要互相兜底——那是调用方的事，这里只负责各自把话说清。
 *
 * 为什么复用 vendor：dsh 自带的 sherpa-onnx-node 1.13.8 里 streaming-asr.js 已有
 * OnlineRecognizer（含端点检测），不需要再装任何依赖，只差一个流式模型文件。
 */
import { createRequire } from 'node:module'
import { existsSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VENDOR = join(ROOT, 'app/vendor/sherpa-onnx-node')
const MODEL_DIR = process.env.STREAM_MODEL_DIR || join(homedir(), '.dsh/speech-to-text/zipformer-14m')

const FILES = {
  encoder: join(MODEL_DIR, 'encoder-epoch-99-avg-1.int8.onnx'),
  decoder: join(MODEL_DIR, 'decoder-epoch-99-avg-1.int8.onnx'),
  joiner: join(MODEL_DIR, 'joiner-epoch-99-avg-1.int8.onnx'),
  tokens: join(MODEL_DIR, 'tokens.txt'),
}
const THREADS = Number(process.env.STREAM_THREADS || 2)

/** 模型与运行时缺一就提前说清楚，不要让第一条语音在用户手上才炸（P43）。 */
export function availability () {
  if (!existsSync(join(VENDOR, 'streaming-asr.js'))) {
    return { ok: false, reason: 'vendor-missing', detail: 'app/vendor 缺 streaming-asr.js，先跑 node tools/setup-asr.mjs' }
  }
  for (const [key, file] of Object.entries(FILES)) {
    if (!existsSync(file)) return { ok: false, reason: key + '-missing', detail: '流式模型缺文件：' + file }
    // 截断检测：14M 模型的编码器 int8 是 21.6MB，小于 10MB 基本是没下完
    if (key !== 'tokens' && statSync(file).size < 1024 * 1024) {
      return { ok: false, reason: 'model-truncated', detail: file + ' 只有 ' + statSync(file).size + ' 字节' }
    }
  }
  return { ok: true, ...FILES, threads: THREADS }
}

let recognizerPromise = null

function loadRecognizer () {
  if (recognizerPromise) return recognizerPromise
  recognizerPromise = (async () => {
    const state = availability()
    if (!state.ok) throw Object.assign(new Error(state.detail), { code: state.reason })
    const require = createRequire(join(VENDOR, 'noop.js'))
    const { OnlineRecognizer } = require(join(VENDOR, 'streaming-asr.js'))
    return new OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: state.encoder, decoder: state.decoder, joiner: state.joiner },
        tokens: state.tokens,
        numThreads: state.threads,
        provider: 'cpu',
        debug: 0,
      },
      // 端点检测交给模型：静音够久就自动收尾，前端不用自己算断句
      enableEndpoint: true,
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 1.2,
      rule3MinUtteranceLength: 20,
      decodingMethod: 'greedy_search',
    })
  })()
  recognizerPromise.catch(() => { recognizerPromise = null })
  return recognizerPromise
}

/**
 * 一个会话 = 一条 OnlineStream。每来一帧 PCM 就推一次，能解就解，问一次有没有说完。
 * 调用方只管喂数据和取文本，不需要碰 sherpa 的句柄。
 */
export async function createSession () {
  const recognizer = await loadRecognizer()
  const stream = recognizer.createStream()
  let lastText = ''

  return {
    /** @param {Float32Array} samples 16kHz 单声道，范围 [-1,1] */
    push (samples) {
      if (!samples || !samples.length) return { text: lastText, changed: false, final: false }
      stream.acceptWaveform({ samples, sampleRate: 16000 })
      let decoded = false
      while (recognizer.isReady(stream)) {
        recognizer.decode(stream)
        decoded = true
      }
      const text = decoded ? (recognizer.getResult(stream).text || '').trim() : lastText
      const changed = text !== lastText
      lastText = text
      return { text, changed, final: recognizer.isEndpoint(stream) }
    },
    /** 说完收尾：把尾巴上没解的帧解掉，拿最终文本 */
    finish () {
      stream.inputFinished()
      while (recognizer.isReady(stream)) recognizer.decode(stream)
      const text = (recognizer.getResult(stream).text || '').trim()
      lastText = text
      return text
    },
    /** 同一会话继续说下一句：清空流但保留识别器，省掉重新加载模型 */
    reset () {
      recognizer.reset(stream)
      lastText = ''
    },
    free () {
      if (typeof stream.free === 'function') stream.free()
    },
  }
}

/** 预热：模型首次加载约 200ms，别让用户第一句话来付 */
export function warmup () { return loadRecognizer() }

if (process.argv[1] && process.argv[1].endsWith('streaming-asr.mjs')) {
  const file = process.argv[2]
  const state = availability()
  console.log(JSON.stringify(state, null, 2))
  if (file) {
    // 用真实 wav 逐块喂进去，看 partial 是不是真的在长——这是「边出字」的最小验证
    const { spawn } = await import('node:child_process')
    const chunks = []
    await new Promise((ok, bad) => {
      const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'])
      ff.stdout.on('data', c => chunks.push(c))
      ff.on('error', bad)
      ff.on('exit', code => (code === 0 ? ok() : bad(new Error('ffmpeg exit ' + code))))
    })
    const raw = Buffer.concat(chunks)
    const all = new Float32Array(raw.length / 4)
    for (let i = 0; i < all.length; i++) all[i] = raw.readFloatLE(i * 4)

    const t0 = Date.now()
    const session = await createSession()
    const loadMs = Date.now() - t0
    const STEP = 1600 // 100ms 一帧，模拟真实分片粒度
    let n = 0
    for (let i = 0; i < all.length; i += STEP) {
      const slice = all.subarray(i, Math.min(i + STEP, all.length))
      const t = Date.now()
      const out = session.push(slice)
      if (out.changed) {
        n++
        console.log('partial[' + (Date.now() - t) + 'ms] ' + out.text)
      }
    }
    console.log('final: ' + session.finish())
    console.log(JSON.stringify({ loadMs, partials: n, audioSec: +(all.length / 16000).toFixed(2) }))
  }
}
