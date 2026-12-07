#!/usr/bin/env node
/**
 * 从本机已安装的 DeepSeek Harness 里抽出 sherpa-onnx 运行时，供 BFF 做本地语音识别。
 *
 * 为什么不去 npm 装：dsh 已经带了 sherpa-onnx-node 1.13.8 与 win-x64 原生库
 * （onnxruntime + sherpa C API 全在），体积 23MB，抽出来即用，不联网、不编译。
 *
 * 抽到 app/vendor/（已在 .gitignore 里），因此换机器只需重跑本脚本。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ASAR = process.env.DSH_ASAR
  || 'D:/appDownload/DeepSeekHarness/resources/app.asar'
const UNPACKED = ASAR.replace(/app\.asar$/, 'app.asar.unpacked')
const OUT = join(ROOT, 'app/vendor')

if (!existsSync(ASAR)) {
  console.error('找不到 dsh 的 app.asar：' + ASAR)
  console.error('用 DSH_ASAR=<路径> 指定，或跳过（远程 ASR 走 ASR_URL，不需要这个）')
  process.exit(1)
}

/** asar 的头部是一个 pickle 包着的 JSON，不是定长前缀——按括号配平扫出来最稳。 */
function readAsar (buf) {
  const start = buf.indexOf('{"files":')
  if (start < 0) throw new Error('app.asar 头部不是预期格式')
  let depth = 0, inStr = false, esc = false, end = -1
  for (let i = start; i < buf.length; i++) {
    const c = buf[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === 0x5c) esc = true
      else if (c === 0x22) inStr = false
    } else if (c === 0x22) inStr = true
    else if (c === 0x7b) depth++
    else if (c === 0x7d && --depth === 0) { end = i + 1; break }
  }
  const header = JSON.parse(buf.toString('utf8', start, end))
  const dataStart = end + ((4 - (end - start) % 4) % 4)
  const entry = (p) => p.split('/').reduce((node, k) => node.files[k], header)
  return {
    get (p) {
      const node = entry(p)
      return buf.subarray(dataStart + Number(node.offset), dataStart + Number(node.offset) + Number(node.size))
    },
    list (re) {
      const hits = []
      const walk = (node, path) => {
        if (node.files) {
          for (const [k, v] of Object.entries(node.files)) walk(v, path ? path + '/' + k : k)
        } else if (re.test(path)) hits.push(path)
      }
      walk(header, '')
      return hits
    },
  }
}

const asar = readAsar(readFileSync(ASAR))
const PKG = 'dsh/node_modules/sherpa-onnx-node/'
const files = asar.list(new RegExp('^' + PKG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.+\\.js$'))
if (!files.length) {
  console.error('app.asar 里没有 sherpa-onnx-node，' + ASAR + ' 可能不是 dsh 的安装目录')
  process.exit(1)
}

const jsDir = join(OUT, 'sherpa-onnx-node')
const nativeDir = join(OUT, 'sherpa-onnx-win-x64')
mkdirSync(jsDir, { recursive: true })
mkdirSync(nativeDir, { recursive: true })

let bytes = 0
for (const p of files) {
  const target = join(jsDir, p.slice(PKG.length))
  mkdirSync(dirname(target), { recursive: true })
  const data = asar.get(p)
  writeFileSync(target, data)
  bytes += data.length
}
writeFileSync(join(jsDir, 'package.json'), JSON.stringify({
  name: 'sherpa-onnx-node',
  version: '1.13.8-vendored',
  main: 'sherpa-onnx.js',
  private: true,
  _comment: '从本机 dsh 安装包抽出，由 tools/setup-asr.mjs 生成；不要手改',
}, null, 2) + '\n')

// 原生库在 asar.unpacked 里是散装文件（asar 不能装 .node），直接复制
const nativeSrc = join(UNPACKED, 'dsh/node_modules/sherpa-onnx-win-x64')
if (!existsSync(nativeSrc)) {
  console.error('找不到原生库目录：' + nativeSrc)
  process.exit(1)
}
for (const f of ['sherpa-onnx.node', 'sherpa-onnx-c-api.dll', 'sherpa-onnx-cxx-api.dll', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll']) {
  const src = join(nativeSrc, f)
  if (!existsSync(src)) { console.error('缺少原生文件：' + f); process.exit(1) }
  copyFileSync(src, join(nativeDir, f))
  bytes += statSync(src).size
}

// 抽出来能不能 require，当场验一次，不要留到运行时才发现（CJS 包，用 createRequire 而不是 import）
const { createRequire } = await import('node:module')
const { OfflineRecognizer } = createRequire(join(jsDir, 'noop.js'))(join(jsDir, 'sherpa-onnx.js'))
if (typeof OfflineRecognizer !== 'function') {
  console.error('sherpa-onnx.js 没有导出 OfflineRecognizer')
  process.exit(1)
}
console.log('sherpa-onnx 运行时就绪：' + files.length + ' 个 JS + 5 个原生文件，' + (bytes / 1048576).toFixed(1) + 'MB')
console.log('  输出目录 ' + OUT)
