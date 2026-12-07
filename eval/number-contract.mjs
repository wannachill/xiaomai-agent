/** Only explicitly declared numeric quotations are checked; never infer numbers from prose. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function validateNumbers(cases, knowledgeDir) {
  const texts = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (/^[._]/.test(entry.name) || ['readme.md', 'index.json'].includes(entry.name.toLowerCase())) continue
      if (entry.isDirectory()) walk(join(dir, entry.name))
      else if (/\.(md|markdown|txt)$/i.test(entry.name)) texts.push(readFileSync(join(dir, entry.name), 'utf8'))
    }
  }
  walk(knowledgeDir)
  for (const c of cases) for (const check of [c.check, ...(c.turns || []).map(t => t.check)]) {
    if (check?.numberMust === undefined) continue
    if (!Array.isArray(check.numberMust) || !check.numberMust.length
      || check.numberMust.some(n => typeof n !== 'string' || !n.trim() || !/\d/.test(n))) {
      throw new Error(`${c.id}: numberMust 必须为非空数字字面量数组`)
    }
    for (const literal of check.numberMust) {
      if (!texts.some(text => text.includes(literal))) throw new Error(`${c.id}: numberMust 不存在于知识库: ${literal}`)
    }
  }
}

export function numberViolation(check, reply) {
  const missing = (check.numberMust || []).find(literal => !reply.includes(literal))
  if (missing) return `回复缺少声明数值: ${missing}`
  const forbidden = (check.numberForbid || []).find(literal => reply.includes(literal))
  return forbidden ? `回复出现篡改数值: ${forbidden}` : ''
}
