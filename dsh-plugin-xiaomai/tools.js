/** Output views and handlers; input contracts come exclusively from spec. */
import { readKnowledge, searchKnowledge } from './knowledge.js'
import { readProfile, summarize } from './profile.js'
import { insertRecord, updateRecord } from './records.js'
import { queryHistory } from './query.js'

/** 四个 `register_*` 工具共用的成功返回值 schema。 */
const registerOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true 表示写入成功' },
    tool: { type: 'string', description: '本次调用的工具名' },
    collection: { type: 'string', description: '写入的集合名' },
    record: { type: 'json', description: '落库后的完整记录' },
    total: { type: 'number', description: '该集合写入后的记录总数' },
  },
}

/** `update_record` 的成功返回值 schema。 */
const updateOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true 表示修改成功' },
    tool: { type: 'string', description: '本次调用的工具名' },
    collection: { type: 'string', description: '记录所在集合' },
    record: { type: 'json', description: '修改后的完整记录' },
  },
}

/** `query_history` 的成功返回值 schema。 */
const queryOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true 表示查询成功' },
    tool: { type: 'string', description: '本次调用的工具名' },
    range: { type: 'string', description: '本次查询的时间区间枚举' },
    count: { type: 'number', description: '命中的记录条数' },
    summary: { type: 'json', description: '按类型算好的汇总：喂养总量/日均/日分布、便便次数与性状、最新生长值。给建议时直接用它，不要自己累加' },
    records: { type: 'array', items: { type: 'json' }, description: '按时间升序排列的命中记录' },
  },
}

/** `search_knowledge` 的成功返回值 schema。 */
const searchOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true 表示检索完成（count=0 也算完成）' },
    tool: { type: 'string', description: '本次调用的工具名' },
    query: { type: 'string', description: '实际检索的关键词' },
    count: { type: 'number', description: '命中的片段数' },
    docsIndexed: { type: 'number', description: '知识库当前索引的文档数' },
    chunksIndexed: { type: 'number', description: '知识库当前索引的片段数' },
    hits: { type: 'json', description: '命中片段：docId / title / heading / score / snippet' },
    hint: { type: 'string', description: 'count=0 时的下一步建议' },
  },
}

/** `read_knowledge` 的成功返回值 schema。 */
const readOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true 表示读取成功' },
    tool: { type: 'string', description: '本次调用的工具名' },
    docId: { type: 'string', description: '文档 id' },
    title: { type: 'string', description: '文档标题' },
    path: { type: 'string', description: '相对知识库根的路径' },
    updated: { type: 'string', description: '文档 frontmatter 里的 updated（可能为空）' },
    chars: { type: 'number', description: '正文总字数' },
    truncated: { type: 'boolean', description: '是否因过长被截断' },
    content: { type: 'string', description: '正文（已去掉 frontmatter）' },
    headings: { type: 'array', items: { type: 'string' }, description: '文内小节标题' },
  },
}

/** `read_profile` 的成功返回值 schema。 */
const profileOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true 表示读取成功（档案没填也算成功）' },
    tool: { type: 'string', description: '本次调用的工具名' },
    filled: { type: 'boolean', description: '五项是否都已填写' },
    missing: { type: 'array', items: { type: 'string' }, description: '没填的字段名；缺生日就不谈月龄，缺过敏史就不给确定性结论' },
    baby: { type: 'json', description: '五项原始值；null 表示还没问过，allergies 为 [] 才表示明确无过敏' },
    age: { type: 'json', description: '宿主按 +08:00 算好的 { days, weeks, months, monthDays }；生日没填时为 null，禁止自己换算' },
    focus: { type: 'json', description: '派生：本月龄段该读的文档、起步关键词、临近里程碑；生日没填时为 null。不要自己推算' },
    updatedAt: { type: 'json', description: '档案最后修改时间；null 表示还没保存过（不能声明成 string，空白档案会直接让工具报错）' },
  },
}

export const toolHandlers = {
  register_feeding: { output: registerOutput, run: (a, d) => insertRecord('register_feeding', a, d) },
  register_growth: { output: registerOutput, run: (a, d) => insertRecord('register_growth', a, d) },
  register_diaper: { output: registerOutput, run: (a, d) => insertRecord('register_diaper', a, d) },
  register_diary: { output: registerOutput, run: (a, d) => insertRecord('register_diary', a, d) },
  query_history: { output: queryOutput, run: queryHistory },
  read_profile: { output: profileOutput,
    run: async (_args, dir) => ({ ok: true, tool: 'read_profile', ...summarize(await readProfile(dir)) }) },
  update_record: { output: updateOutput, run: updateRecord },
  search_knowledge: { output: searchOutput, knowledge: true,
    run: async (args, dir) => ({ ok: true, tool: 'search_knowledge', ...await searchKnowledge(dir, args.query, args.topK) }) },
  read_knowledge: { output: readOutput, knowledge: true,
    run: async (args, dir) => ({ ok: true, tool: 'read_knowledge', ...await readKnowledge(dir, args) }) },
}
