/**
 * 本地语音识别（SenseVoice-Small，CPU，离线）。
 *
 * 为什么用本地：BFF 原来把音频转发给云端的 OpenAI 兼容接口，需要 ASR_URL + Key。
 * 但 dsh 本身就带 sherpa-onnx 运行时，插件用同一套模型；模型落在 ~/.dsh/speech-to-text
 * 之后，这里直接复用，不花钱、不联网、音频不出本机。
 *
 * 音频链路：浏览器录音（webm/opus 或 mp4/aac）→ ffmpeg 转 16k 单声道 f32 → sherpa → 文本。
 */
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VENDOR = join(ROOT, 'app/vendor/sherpa-onnx-node')
const MODEL_DIR = process.env.ASR_MODEL_DIR || join(homedir(), '.dsh/speech-to-text/sensevoice/models')
const MODEL_CANDIDATES = [join(MODEL_DIR, 'sensevoice-onnx/model.int8.onnx'), join(MODEL_DIR, 'sensevoice-onnx/model.onnx')]
const TOKENS = join(MODEL_DIR, 'sensevoice-onnx/tokens.txt')
const THREADS = Number(process.env.ASR_THREADS || 2)

/**
 * SenseVoice 最小的合法权重也在 200MB 以上（int8 239MB，fp32 900MB）。
 * 曾经踩过：curl 断流留下 47MB 半截文件，存在、够大、却被这里判为"可用"，
 * 直到用户按下麦克风才炸 "Protobuf parsing failed"。宁可启动就报缺，不要到用时才炸。
 */
const MIN_MODEL_BYTES = 100 * 1024 * 1024

/** 模型与运行时都在才算可用；缺哪一样就说清楚，不要到调用时才炸。 */
export function availability () {
  if (!existsSync(join(VENDOR, 'sherpa-onnx.js'))) {
    return { ok: false, reason: 'vendor-missing', detail: '运行 app/vendor 缺失，先跑 node tools/setup-asr.mjs' }
  }
  const model = MODEL_CANDIDATES.find(p => existsSync(p) && statSync(p).size > MIN_MODEL_BYTES)
  if (!model) {
    // 区分"没有"和"下了一半"：后者按完整地址重下一次就能好，别让人白折腾。
    const partial = MODEL_CANDIDATES.find(p => existsSync(p) && statSync(p).size > 1024 * 1024)
    if (partial) {
      const mb = (statSync(partial).size / 1024 / 1024).toFixed(1)
      return {
        ok: false,
        reason: 'model-truncated',
        detail: '权重只有 ' + mb + 'MB，像是没下完：' + partial + '（删掉重下完整版）',
      }
    }
    return { ok: false, reason: 'model-missing', detail: '模型未就绪：' + MODEL_CANDIDATES[0] }
  }
  if (!existsSync(TOKENS)) return { ok: false, reason: 'tokens-missing', detail: '词表缺失：' + TOKENS }
  return { ok: true, model, tokens: TOKENS, threads: THREADS, sizeMB: +(statSync(model).size / 1024 / 1024).toFixed(1) }
}

let recognizerPromise = null

/** 识别器首次加载约 1s（读 239MB 权重），之后常驻复用——别每次请求都 new。 */
function loadRecognizer () {
  if (recognizerPromise) return recognizerPromise
  recognizerPromise = (async () => {
    const state = availability()
    if (!state.ok) throw Object.assign(new Error(state.detail), { code: state.reason })
    const require = createRequire(join(VENDOR, 'noop.js'))
    const { OfflineRecognizer } = require(join(VENDOR, 'sherpa-onnx.js'))
    return await OfflineRecognizer.createAsync({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: { model: state.model, language: 'auto', useInverseTextNormalization: 1 },
        tokens: state.tokens,
        numThreads: state.threads,
        debug: 0,
        provider: 'cpu',
      },
    })
  })()
  recognizerPromise.catch(() => { recognizerPromise = null })  // 失败后允许重试，不要把坏状态缓存住
  return recognizerPromise
}

/** ffmpeg 解任意容器为 16kHz 单声道 float32。浏览器给的 webm/opus 不能直接喂给 sherpa。 */
function decodePcm (filePath) {
  return new Promise((resolvePcm, rejectPcm) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-i', filePath, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'])
    const chunks = []
    let stderr = ''
    ff.stdout.on('data', c => chunks.push(c))
    ff.stderr.on('data', c => { stderr += c.toString() })
    ff.on('error', err => rejectPcm(Object.assign(err, { code: 'ffmpeg-missing' })))
    ff.on('exit', code => {
      if (code !== 0) return rejectPcm(Object.assign(new Error('音频解码失败：' + stderr.slice(-200)), { code: 'decode-failed' }))
      const raw = Buffer.concat(chunks)
      const samples = new Float32Array(raw.length / 4)
      for (let i = 0; i < samples.length; i++) samples[i] = raw.readFloatLE(i * 4)
      resolvePcm(samples)
    })
  })
}

/**
 * 转写一个音频文件。
 * @param {string} filePath 任意 ffmpeg 能解的格式
 * @returns {Promise<{text: string, ms: number, loadMs: number, durationSec: number}>}
 */
export async function transcribe (filePath) {
  const t0 = Date.now()
  const cold = !recognizerPromise
  const recognizer = await loadRecognizer()
  const loadMs = Date.now() - t0
  const samples = await decodePcm(filePath)
  if (!samples.length) throw Object.assign(new Error('音频为空'), { code: 'empty-audio' })
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate: 16000 })
  recognizer.decode(stream)
  const result = recognizer.getResult(stream)
  return {
    text: (result.text || '').trim(),
    ms: Date.now() - t0,
    loadMs: cold ? loadMs : 0,
    durationSec: +(samples.length / 16000).toFixed(2),
  }
}

/** 预热：让第一句真实语音不用等模型加载。 */
export function warmup () { return loadRecognizer() }

if (process.argv[1] && process.argv[1].endsWith('local-asr.mjs')) {
  const file = process.argv[2]
  const state = availability()
  console.log(JSON.stringify(state, null, 2))
  if (file) console.log(JSON.stringify(await transcribe(file), null, 2))
}
