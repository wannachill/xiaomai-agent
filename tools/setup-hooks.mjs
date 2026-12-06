#!/usr/bin/env node
/**
 * 把本仓库的提交前钩子指到 .githooks/。
 *
 * 为什么需要这一步：`core.hooksPath` 是**本机 git 配置**，不随仓库分发。
 * 钩子文件本身入了库，但 clone 下来的机器默认仍读 `.git/hooks/`，
 * 不做这一步 = 护栏静默失效（而且不会有任何提示）。
 *
 * 用法：`node tools/setup-hooks.mjs`（幂等，可重复跑）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOOK = join(ROOT, '.githooks', 'pre-commit')

const run = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()

try {
  run(['rev-parse', '--git-dir'])
} catch {
  console.error('不是一个 git 仓库，先在本目录执行 git init')
  process.exit(1)
}

if (!existsSync(HOOK)) {
  console.error('找不到 .githooks/pre-commit')
  process.exit(1)
}

run(['config', 'core.hooksPath', '.githooks'])

const hooksPath = run(['config', '--get', 'core.hooksPath'])
const size = statSync(HOOK).size
console.log('core.hooksPath = ' + hooksPath)
console.log('钩子文件：.githooks/pre-commit（' + size + ' 字节）')

// 立即试运行一次：宁可现在报错，也不要在下次提交时才炸。
try {
  const out = execFileSync('sh', [HOOK], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' })
  process.stdout.write(out)
} catch (error) {
  process.stdout.write(String(error.stdout || ''))
  process.stderr.write(String(error.stderr || ''))
  console.error('钩子试运行失败，提交会被拦截。先修上面的问题。')
  process.exit(1)
}
