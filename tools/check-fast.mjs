#!/usr/bin/env node
/** Independent temp-db checks run concurrently; successes are silent, failures retain diagnostics. */
import { spawn } from 'node:child_process'

const checks = ['tools/check-records.mjs', 'tools/check-storage.mjs', 'eval/check-business.mjs',
  'tools/check-chat-requests.mjs', 'tools/check-retention.mjs']
await Promise.all(checks.map(file => new Promise(resolve => {
  const child = spawn(process.execPath, [file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', bytes => { output += bytes })
  child.stderr.on('data', bytes => { output += bytes })
  child.on('error', error => { output += error.stack })
  child.on('close', code => {
    if (code !== 0) {
      console.error(`[pre-commit] 失败：${file} (exit ${code})\n${output}`)
      process.exitCode = 1
    }
    resolve()
  })
})))
