/** Pure Markdown parsing, tokenization and result snippets; no dsh dependency. */

/** 按 docs/knowledge-style-guide.md 的每节 250–600 字符留出余量；700 是长节切片上限。
 * 调整本值时须同时核对该规范与 lint，不合并相邻标题段，也不重写知识正文。 */
const MAX_CHUNK = 700

/**
 * 查询里的「泛词」：几乎每篇育儿文都会出现，留着只会把不相关的问题也顶出结果。
 * 只作用于查询侧，不影响索引；命中这些词不算「有效命中」。
 */
const QUERY_STOP_BIGRAMS = new Set([
  '宝宝', '孩子', '婴儿', '可以', '怎么', '什么', '时候', '这个', '那个', '一个',
  '有没', '没有', '需要', '如何', '为什', '我们', '你们', '他们', '是不', '不是',
  '能不', '的话', '现在', '今天', '最近', '一下', '多少', '正常', '问题', '情况',
])

/** 单字查询词里的语气词/助词。 */
const QUERY_STOP_CHARS = new Set(['的', '了', '吗', '呢', '吧', '啊', '呀', '哦', '是', '有', '在'])

/**
 * 解析 YAML frontmatter 里的简单标量字段。
 * 只支持 `key: value`，够用即可；不为了知识库引入 YAML 依赖。
 * @param {string} raw 文件原文。
 * @returns {{meta: Record<string, string>, body: string}} 元数据与正文。
 */
export function parseFrontmatter(raw) {
  if (!raw.startsWith('---')) return { meta: {}, body: raw }
  const end = raw.indexOf('\n---', 3)
  if (end < 0) return { meta: {}, body: raw }
  const meta = {}
  for (const line of raw.slice(3, end).split(/\r?\n/)) {
    const match = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(line.trim())
    if (match) meta[match[1]] = match[2].replace(/^["']|["']$/g, '').trim()
  }
  return { meta, body: raw.slice(end + 4).replace(/^\r?\n/, '') }
}

/**
 * 把一段过长的正文按段落切开，单段仍超长时硬切。
 * @param {string} text 正文。
 * @returns {string[]} 切片。
 */
function splitLong(text) {
  if (text.length <= MAX_CHUNK) return [text]
  const out = []
  let buffer = ''
  for (const part of text.split(/\n{2,}/)) {
    if (part.length > MAX_CHUNK) {
      if (buffer) {
        out.push(buffer)
        buffer = ''
      }
      for (let i = 0; i < part.length; i += MAX_CHUNK) out.push(part.slice(i, i + MAX_CHUNK))
      continue
    }
    const next = buffer ? `${buffer}\n\n${part}` : part
    if (next.length > MAX_CHUNK) {
      out.push(buffer)
      buffer = part
    } else {
      buffer = next
    }
  }
  if (buffer) out.push(buffer)
  return out
}

/**
 * 按 Markdown 标题切 chunk，chunk 带上标题路径（如「喂养 / 奶量参考」）。
 * @param {string} body 正文（已去 frontmatter）。
 * @param {string} title 文档标题。
 * @returns {{heading: string, text: string}[]} chunk 列表。
 */
export function chunkMarkdown(body, title) {
  const chunks = []
  const trail = []
  let heading = title
  let lines = []

  const flush = () => {
    const text = lines.join('\n').trim()
    if (!text) return
    for (const piece of splitLong(text)) chunks.push({ heading, text: piece })
  }

  for (const line of body.split(/\r?\n/)) {
    const match = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line)
    if (match === null) {
      lines.push(line)
      continue
    }
    flush()
    lines = []
    const level = match[1].length
    trail.length = Math.max(0, level - 1)
    trail[level - 1] = match[2].trim()
    heading = trail.filter(Boolean).join(' / ') || title
  }
  flush()
  return chunks
}

/** 词频表加一。 */
function bump(map, term) {
  map.set(term, (map.get(term) ?? 0) + 1)
}

/**
 * 切词：拉丁/数字按词，中文按单字 + 二元组。
 * @param {string} text 原文。
 * @returns {{tf: Map<string, number>, length: number}} 词频与总词数。
 */
export function analyze(text) {
  const tf = new Map()
  let length = 0
  const re = /[a-z0-9]+|[\u4e00-\u9fff]+/gi
  let match
  while ((match = re.exec(text)) !== null) {
    const token = match[0].toLowerCase()
    if (/^[a-z0-9]/.test(token)) {
      bump(tf, token)
      length += 1
      continue
    }
    for (const char of token) {
      bump(tf, char)
      length += 1
    }
    for (let i = 0; i + 1 < token.length; i += 1) {
      bump(tf, token.slice(i, i + 2))
      length += 1
    }
  }
  return { tf, length }
}

/**
 * 查询词权重：二元组/英文词是主力，单字只做补充。
 * @param {string} query 用户/模型给的关键词。
 * @returns {Map<string, number>} 词 → 权重。
 */
export function queryTerms(query) {
  const weights = new Map()
  const re = /[a-z0-9]+|[\u4e00-\u9fff]+/gi
  let match
  while ((match = re.exec(query)) !== null) {
    const token = match[0].toLowerCase()
    const put = (term, weight) => weights.set(term, Math.max(weights.get(term) ?? 0, weight))
    if (/^[a-z0-9]/.test(token)) {
      put(token, 1.6)
      continue
    }
    if (token.length === 1) {
      if (!QUERY_STOP_CHARS.has(token)) put(token, 1.2)
      continue
    }
    for (let i = 0; i + 1 < token.length; i += 1) {
      const bigram = token.slice(i, i + 2)
      if (!QUERY_STOP_BIGRAMS.has(bigram)) put(bigram, 1)
    }
    for (const char of token) {
      if (!QUERY_STOP_CHARS.has(char)) put(char, 0.25)
    }
  }
  return weights
}

/**
 * 从 chunk 文本里截一段包含查询词的摘要。
 * @param {string} text chunk 正文。
 * @param {string[]} terms 查询词，按权重降序。
 * @returns {string} 不超过 180 字的摘要。
 */
export function snippetOf(text, terms) {
  const flat = text.replace(/\s+/g, ' ').trim()
  let index = -1
  for (const term of terms) {
    const at = flat.toLowerCase().indexOf(term)
    if (at >= 0 && (index < 0 || at < index)) index = at
  }
  if (index < 0) return flat.slice(0, 160)
  const start = Math.max(0, index - 40)
  const end = Math.min(flat.length, index + 140)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

