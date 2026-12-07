#!/usr/bin/env node
/**
 * 假引擎：按 dsh 的 `--json` 形状吐几行事件，用来验页面的等待态和错误态，不调模型、不花额度。
 *
 * BFF 是「启动 DSH_EXE 并读它的 stdout」，所以这里把 DSH_EXE 指到 node 本身，
 * DSH_CLI 指到本文件即可：
 *
 *   FAKE_MODE=quota node app/server.mjs   # 额度不足：看错误卡片怎么说话
 *   FAKE_MODE=auth  node app/server.mjs   # 登录失效
 *   FAKE_MODE=busy  node app/server.mjs   # 排队/限流
 *   FAKE_MODE=net   node app/server.mjs   # 连不上
 *   FAKE_MODE=slow  node app/server.mjs   # 只吐 session/thinking，一直不结束：看等待话术轮播
 *   FAKE_MODE=ok    node app/server.mjs   # 正常一问一答（会写一条历史）
 *
 * Windows（PowerShell）：
 *   $env:DSH_EXE = (Get-Command node).Source
 *   $env:DSH_CLI = "$PWD/tools/fake-engine.mjs"
 *   $env:FAKE_MODE = 'quota'; node app/server.mjs
 *
 * 它不写 mock/db、不联网；页面之外没人调用它。
 */
const mode = process.env.FAKE_MODE || 'quota'
const delayMs = Number(process.env.FAKE_DELAY || 60000)
const sessionId = 'fake-' + process.pid
const say = event => process.stdout.write(JSON.stringify(event) + '\n')

const FAILURES = {
  quota: 'ACCOUNT_QUOTA: Insufficient Balance (request_id: 3593f611-642e-4df1-b69a-a325eb483bb3)',
  auth: '401 Unauthorized: invalid api key',
  busy: '429 Too Many Requests: rate limit exceeded',
  net: 'fetch failed: connect ECONNREFUSED 127.0.0.1:443',
}

say({ type: 'session', sessionId, cwd: process.cwd() })

if (mode === 'slow') {
  say({ type: 'thinking', text: '先看档案' })
  setTimeout(() => {}, delayMs)     // 挂住，模拟长等待；结束时由 BFF 收尾
} else if (mode === 'ok') {
  say({ type: 'tool_call', callId: 'c1', tool: 'read_profile', input: {} })
  say({ type: 'tool_result', callId: 'c1', status: 'completed', result: '{"ok":true,"filled":true}' })
  say({ type: 'text', text: '按档案算，他两个月零几天。这个月龄该练趴，翻身还早。' })
  say({ type: 'final', reason: { kind: 'completed' }, sessionId })
} else {
  say({ type: 'final', reason: { kind: 'error', error: { message: FAILURES[mode] || FAILURES.quota } } })
}
