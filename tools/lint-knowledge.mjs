/**
 * 知识库文档格式校验。
 *
 * 规则来源：docs/knowledge-style-guide.md。
 * 用法：node tools/lint-knowledge.mjs [目录]
 * 退出码：有 error 时为 1，只有 warn 或全通过时为 0。
 */

import { readdir, readFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'

const ROOT = process.argv[2] ?? 'knowledge'

/** 硬指标。与 style-guide 表格一一对应。 */
const RULES = {
  sectionMin: 250,
  sectionMax: 600,
  sectionsMin: 3,
  sectionsMax: 6,
  docMinChars: 900,
  namePattern: /^\d{2}-.+\.md$/,
}

/** 用药/诊断表述，命中即不合规。 */
const MEDICAL = [
  [/\b\d+\s*(?:mg|毫克|μg|微克)\b/i, '出现药物剂量'],
  [/诊断为|确诊为/, '出现诊断结论'],
  [/可能是[^。，]{0,8}(?:病|炎|症)/, '出现病名推测'],
]

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await walk(full))
    else if (entry.name.endsWith('.md')) files.push(full)
  }
  return files.sort()
}

const charCount = text => text.replace(/\s/g, '').length

/** 解析一篇文档。 */
function parse(raw) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(raw)
  const frontmatter = fm ? fm[1] : ''
  const body = fm ? raw.slice(fm[0].length) : raw
  const title = (/^title:\s*(.+)$/m.exec(frontmatter) ?? [])[1]?.trim()
  const h1 = (/^# (.+)$/m.exec(body) ?? [])[1]?.trim()
  const parts = body.split(/^## /m)
  const sections = []
  for (let i = 1; i < parts.length; i += 1) {
    const nl = parts[i].indexOf('\n')
    const heading = (nl < 0 ? parts[i] : parts[i].slice(0, nl)).trim()
    const text = nl < 0 ? '' : parts[i].slice(nl + 1)
    sections.push({ heading, text })
  }
  return { frontmatter, body, title, h1, sections }
}

/** 校验一篇文档，返回 { errors, warns }。 */
function lint(file, raw) {
  const errors = []
  const warns = []
  const { body, title, h1, sections } = parse(raw)

  if (!RULES.namePattern.test(basename(file))) {
    errors.push(`文件名应为「两位数字-中文标题.md」，当前是 ${basename(file)}`)
  }
  if (!title) errors.push('frontmatter 缺 title')
  if (!h1) errors.push('缺 H1')
  if (/^### /m.test(body)) errors.push('出现 H3 或更深层级，改用列表')
  if (sections.length < RULES.sectionsMin) errors.push(`小节只有 ${sections.length} 个，少于 ${RULES.sectionsMin}`)
  if (sections.length > RULES.sectionsMax) errors.push(`小节有 ${sections.length} 个，多于 ${RULES.sectionsMax}，考虑拆篇`)

  for (const section of sections) {
    const chars = charCount(section.text)
    if (chars < RULES.sectionMin) {
      errors.push(`「${section.heading}」${chars} 字符，少于 ${RULES.sectionMin}：会被相邻节合并，标题定位失效`)
    } else if (chars > RULES.sectionMax) {
      errors.push(`「${section.heading}」${chars} 字符，多于 ${RULES.sectionMax}：会被拆成两块，后半段丢了标题`)
    }
    if (!/[（(][^）)]+[）)]\s*$/.test(section.heading)) {
      errors.push(`「${section.heading}」缺家长口语别名，写成「书面主题（家长会怎么问）」`)
    }
    const firstLine = section.text.split(/\r?\n/).find(line => line.trim() !== '') ?? ''
    if (/^\s*(?:[-*+]|\d+\.|\|)/.test(firstLine)) {
      errors.push(`「${section.heading}」节首是列表或表格，应先写一句结论`)
    }
  }

  const total = charCount(body)
  if (total < RULES.docMinChars) {
    warns.push(`全篇 ${total} 中文字，低于 ${RULES.docMinChars}；节容易过薄`)
  }
  if (/\n{3,}/.test(raw)) warns.push('存在连续空行')
  if (/[ \t]+$/m.test(raw)) warns.push('存在行尾空格')

  for (const [pattern, label] of MEDICAL) {
    const hit = pattern.exec(body)
    if (hit) errors.push(`${label}：「${hit[0]}」`)
  }

  return { errors, warns }
}

const files = await walk(ROOT)
let errorCount = 0
let warnCount = 0

for (const file of files) {
  const raw = await readFile(file, 'utf8')
  const { errors, warns } = lint(file, raw)
  const { sections } = parse(raw)
  const total = charCount(parse(raw).body)
  const shape = sections.map(s => charCount(s.text)).join(' / ')
  console.log(`\n== ${relative(ROOT, file)}  (${total} 字, ${sections.length} 节: ${shape})`)
  if (errors.length === 0 && warns.length === 0) console.log('   OK')
  for (const message of errors) console.log(`   ERROR ${message}`)
  for (const message of warns) console.log(`   WARN  ${message}`)
  errorCount += errors.length
  warnCount += warns.length
}

console.log(`\n== 合计 ${files.length} 篇：${errorCount} 个 error，${warnCount} 个 warn ==`)
process.exit(errorCount > 0 ? 1 : 0)
