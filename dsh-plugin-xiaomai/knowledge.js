/**
 * 小迈的知识库检索（RAG 的「检索」一半）。
 *
 * 设计取向：
 *   · 知识库就是家长自己维护的 Markdown 目录（默认 `<workspace>/knowledge`），不引入向量库、
 *     不调外部 embedding——没有额外 key、没有额外服务，改完文件下一次检索就生效。
 *   · 中文按「单字 + 二元组」切词，配 BM25；标题里的词额外加权。小规模（几十篇）够用，
 *     且检索结果可解释（命中哪个词、哪一段）。
 *   · 索引在内存里缓存，每次调用用 (路径, mtime, size) 指纹判断是否需要重建。文件多了以后
 *     可以换成落盘索引，但当前规模没必要。
 *
 * 本文件不 import dsh，可以单独 `node -e` 验证。
 *
 * @module dsh-plugin-xiaomai/knowledge
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { parseFrontmatter, chunkMarkdown, analyze, queryTerms, snippetOf } from './knowledge-text.js'

/** 参与索引的扩展名。 */
const SUPPORTED_EXT = new Set(['.md', '.markdown', '.txt'])

/** 不索引的文件：维护说明与模板不参与检索，避免每次搜索都命中「怎么用」。 */
const SKIP_FILES = new Set(['readme.md', 'index.json'])

/** `read_knowledge` 单次返回的内容上限。 */
const MAX_CONTENT = 12000

/** 默认/最大返回条数。 */
const DEFAULT_TOP_K = 5
const MAX_TOP_K = 10

/** BM25 词频饱和与长度归一化。保留现有 1.2/0.75，避免重构改变排序；
 * 仓库未留选值实验记录，不宣称 1.2 是本语料最优值。 */
const K1 = 1.2
const B = 0.75

/** 索引缓存：目录 + 指纹 → chunks。文件变动后自动重建。 */
let cache = null
/** 并发调用时只建一次索引。 */
let building = null

/**
 * 递归列出可索引文件，跳过 `_`/`.` 开头的文件与维护文档。
 * @param {string} dir 知识库根目录。
 * @returns {Promise<string[]>} 绝对路径列表。
 */
async function walk(dir) {
  dir = resolve(dir)
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await walk(full))
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase()
      if (SUPPORTED_EXT.has(ext) && !SKIP_FILES.has(entry.name.toLowerCase())) files.push(full)
    }
  }
  return files.sort()
}

/**
 * 文档 id：相对路径去掉扩展名，统一正斜杠。人对它可读，模型也能直接引用。
 * @param {string} dir 知识库根目录。
 * @param {string} file 文件绝对路径。
 * @returns {string} 形如 `feeding/01-奶量参考`。
 */
function docIdOf(dir, file) {
  const rel = file.slice(resolve(dir).length + 1).split(sep).join('/')
  return rel.replace(/\.(md|markdown|txt)$/i, '')
}

/**
 * 计算索引指纹：文件列表 + mtime + size。任一变化即重建。
 * @param {string[]} files 文件列表。
 * @returns {Promise<string>} 指纹。
 */
async function signatureOf(files) {
  const parts = [String(files.length)]
  for (const file of files) {
    const info = await stat(file)
    parts.push(`${file}:${info.mtimeMs}:${info.size}`)
  }
  return parts.join('|')
}

/**
 * 建索引。
 * @param {string} dir 知识库根目录。
 * @returns {Promise<{dir: string, signature: string, docs: object[], chunks: object[]}>} 索引。
 */
async function buildIndex(dir) {
  let files
  try {
    files = await walk(dir)
  } catch (error) {
    if (error?.code === 'ENOENT') return { dir, signature: 'missing', docs: [], chunks: [] }
    throw error
  }
  const signature = await signatureOf(files)
  const docs = []
  const chunks = []
  for (const file of files) {
    const raw = await readFile(file, 'utf8')
    const { meta, body } = parseFrontmatter(raw)
    const h1 = /^#\s+(.+)$/m.exec(body)
    const docId = docIdOf(dir, file)
    const title = meta.title || (h1 ? h1[1].trim() : docId.split('/').pop())
    const doc = {
      docId,
      path: file.slice(resolve(dir).length + 1).split(sep).join('/'),
      title,
      tags: (meta.tags ?? '').replace(/^\[|\]$/g, '').split(/[,，\s]+/).filter(Boolean),
      updated: meta.updated ?? '',
      headings: [],
    }
    for (const { heading, text } of chunkMarkdown(body, title)) {
      const { tf, length } = analyze(`${heading}\n${text}`)
      chunks.push({ docId, path: doc.path, title, heading, text, tf, length })
      if (!doc.headings.includes(heading)) doc.headings.push(heading)
    }
    docs.push(doc)
  }
  return { dir, signature, docs, chunks }
}

/**
 * 取索引；缓存失效时重建。
 * @param {string} dir 知识库根目录。
 * @returns {Promise<object>} 索引。
 */
async function getIndex(dir) {
  const files = await walk(dir).catch(error => {
    if (error?.code === 'ENOENT') return []
    throw error
  })
  const signature = files.length === 0 ? 'missing' : await signatureOf(files)
  if (cache !== null && cache.dir === resolve(dir) && cache.signature === signature) return cache
  if (building !== null) return building
  building = buildIndex(dir)
    .then(index => {
      cache = index
      return index
    })
    .finally(() => {
      building = null
    })
  return building
}

/**
 * 检索知识库。
 * @param {string} dir 知识库根目录。
 * @param {string} query 关键词（短词优于整句）。
 * @param {number} [topK] 返回条数，1..10。
 * @returns {Promise<object>} 可直接作为工具返回值的对象。
 */
export async function searchKnowledge(dir, query, topK = DEFAULT_TOP_K) {
  const text = String(query ?? '').trim()
  if (text === '') throw new Error('query 不能为空；请给 1-3 个关键词，如「2月龄 奶量」')
  const limit = Math.min(MAX_TOP_K, Math.max(1, Math.trunc(Number.isFinite(topK) ? topK : DEFAULT_TOP_K)))
  const index = await getIndex(dir)
  const terms = queryTerms(text)
  if (index.chunks.length === 0 || terms.size === 0) {
    return {
      query: text,
      count: 0,
      docsIndexed: index.docs.length,
      chunksIndexed: 0,
      hits: [],
      hint: '知识库还没有可检索的内容：把 Markdown 放进 knowledge/ 目录后再试；或者直接说明知识库未收录。',
    }
  }

  // 文档频率
  const df = new Map()
  for (const chunk of index.chunks) {
    for (const term of terms.keys()) {
      if (chunk.tf.has(term)) df.set(term, (df.get(term) ?? 0) + 1)
    }
  }
  const total = index.chunks.length
  const avgLength = index.chunks.reduce((sum, chunk) => sum + chunk.length, 0) / total
  const scored = []
  for (const chunk of index.chunks) {
    let score = 0
    let strong = false
    for (const [term, weight] of terms) {
      const tf = chunk.tf.get(term)
      if (tf === undefined) continue
      if (weight >= 1) strong = true
      const n = df.get(term) ?? 0
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5))
      score += weight * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * chunk.length) / avgLength)))
      if (chunk.heading.toLowerCase().includes(term)) score += weight * idf * 0.35
      if (chunk.title.toLowerCase().includes(term)) score += weight * idf * 0.5
    }
    // 只被单字擦到（权重 0.25）不算命中：那种结果几乎全是噪声。
    if (strong && score >= 1) scored.push({ chunk, score })
  }
  scored.sort((left, right) => right.score - left.score)

  // 同一篇最多取 2 段，避免一篇文档把整个结果占满。
  const perDoc = new Map()
  const hits = []
  for (const { chunk, score } of scored) {
    const used = perDoc.get(chunk.docId) ?? 0
    if (used >= 2) continue
    perDoc.set(chunk.docId, used + 1)
    hits.push({
      docId: chunk.docId,
      title: chunk.title,
      path: chunk.path,
      heading: chunk.heading,
      score: Number(score.toFixed(2)),
      snippet: snippetOf(chunk.text, [...terms.keys()]),
    })
    if (hits.length >= limit) break
  }

  const result = {
    query: text,
    count: hits.length,
    docsIndexed: index.docs.length,
    chunksIndexed: index.chunks.length,
    hits,
  }
  if (hits.length === 0) {
    result.hint = '知识库没有匹配内容。换更短的关键词（如「奶量」「辅食」）再试一次；仍然没有就直说知识库未收录，不要编造出处。'
  }
  return result
}

/**
 * 读一篇知识库文档的全文。
 * @param {string} dir 知识库根目录。
 * @param {{docId?: string, path?: string}} target 文档 id 或相对路径。
 * @returns {Promise<object>} 可直接作为工具返回值的对象。
 */
export async function readKnowledge(dir, target) {
  const index = await getIndex(dir)
  const wantedId = typeof target.docId === 'string' ? target.docId.trim().replace(/\\/g, '/') : ''
  const wantedPath = typeof target.path === 'string' ? target.path.trim().replace(/\\/g, '/') : ''
  const doc = index.docs.find(item =>
    (wantedId !== '' && item.docId === wantedId)
    || (wantedPath !== '' && (item.path === wantedPath || item.docId === wantedPath.replace(/\.(md|markdown|txt)$/i, ''))),
  )
  if (doc === undefined) {
    const available = index.docs.map(item => item.docId).slice(0, 30)
    throw new Error(
      `未找到文档：${wantedId || wantedPath || '(空)'}`
      + (available.length ? `；可用 docId：${available.join('、')}` : '；知识库为空，请先在 knowledge/ 下放 Markdown'),
    )
  }

  // 路径来自索引而不是用户输入，但仍做一次越界校验，避免将来改实现时出洞。
  const root = resolve(dir)
  const file = resolve(root, doc.path)
  if (!file.startsWith(root + sep)) throw new Error('文档路径越界，已拒绝')

  const raw = await readFile(file, 'utf8')
  const { body } = parseFrontmatter(raw)
  const content = body.trim()
  return {
    docId: doc.docId,
    title: doc.title,
    path: doc.path,
    updated: doc.updated,
    chars: content.length,
    truncated: content.length > MAX_CONTENT,
    content: content.length > MAX_CONTENT ? `${content.slice(0, MAX_CONTENT)}\n\n…（已截断，共 ${content.length} 字）` : content,
    headings: doc.headings,
  }
}

/**
 * 清缓存（测试用）。
 * @returns {void}
 */
export function resetKnowledgeCache() {
  cache = null
  building = null
}
