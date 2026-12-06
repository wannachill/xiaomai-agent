#!/usr/bin/env node
/**
 * 知识库召回冒烟测试。
 *
 * 为什么需要它：知识库一变大，最容易出的事不是「搜不到」，而是「搜到了隔壁那篇」。
 * 文档改完跑一遍，能立刻看出有没有把别人的问法抢走。
 *
 * 用法：
 *   node tools/check-recall.mjs              # 跑内置用例集
 *   node tools/check-recall.mjs "三个月要练什么"   # 只测自己给的问句（只打分，不判定）
 *
 * 退出码：1 表示有用例 top1 没命中预期文档。
 */
import { searchKnowledge } from '../dsh-plugin-xiaomai/knowledge.js'

/** dir 相对仓库根，脚本从任意 cwd 调用都按仓库根算。 */
const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w):/, '$1:')
const DIR = `${ROOT}knowledge`

/** 内置用例：家长真实问法 → 期望命中的文档（只看 top1）。 */
const CASES = [
  ['宝宝三个月了现在要干什么', 'monthly/01-1到3月龄'],
  ['三个月要练趴吗', 'monthly/01-1到3月龄'],
  ['满三个月要准备什么', 'monthly/01-1到3月龄'],
  ['什么时候会翻身', 'milestone/01-大运动与趴翻坐爬'],
  ['四个月夜醒突然变多', 'monthly/02-4月龄'],
  ['几个月加辅食', 'feeding/02-辅食添加'],
  ['八个月吃什么性状', 'monthly/04-7到9月龄'],
  ['一岁前不能吃什么', 'feeding/02-辅食添加'],
  ['红屁股怎么办', 'care/02-日常护理'],
  ['穿多少合适', 'care/02-日常护理'],
  ['拍嗝拍不出来', 'care/02-日常护理'],
  ['怎么睡最安全', 'safety/01-睡眠安全与居家防护'],
  ['安全座椅怎么装', 'safety/01-睡眠安全与居家防护'],
  ['发烧38度怎么办', 'illness/01-常见不适与就医信号'],
  ['拉肚子要不要补水', 'illness/01-常见不适与就医信号'],
  ['两个月一次喝多少奶', 'feeding/01-奶量参考'],
]

const extra = process.argv.slice(2)

if (extra.length > 0) {
  for (const q of extra) {
    const { hits } = await searchKnowledge(DIR, q, 3)
    console.log(`\n${q}`)
    for (const h of hits) console.log(`  ${h.score.toFixed(2).padStart(6)}  ${h.docId}  ${h.heading}`)
  }
  process.exit(0)
}

let bad = 0
for (const [q, expect] of CASES) {
  const { hits } = await searchKnowledge(DIR, q, 3)
  const top = hits[0]
  const second = hits[1]
  const ok = top && top.docId === expect
  if (!ok) bad += 1
  const mark = ok ? 'PASS' : 'MISS'
  const head = top ? `${top.docId} ${top.score.toFixed(1)}` : '（无结果）'
  const near = second ? `  次选 ${second.docId} ${second.score.toFixed(1)}` : ''
  console.log(`${mark}  ${q}  →  ${head}${near}`)
  if (!ok) console.log(`      期望 ${expect}`)
}

console.log(`\n== ${CASES.length - bad}/${CASES.length} 命中预期 ==`)
process.exit(bad > 0 ? 1 : 0)
