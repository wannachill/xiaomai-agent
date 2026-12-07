/** Records, queries, corrections and knowledge tools.
 * Input schemas and scalar constraints are read from spec/tools.json via contract.js.
 * Relative time sentinels are resolved at execution time.
 */

import { join } from 'node:path'
import { valueSchemaSpecToJsonSchema, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { toolHandlers } from './tools.js'
import { toolSpecs, specViolations } from './contract.js'
import { dataDir, fingerprint, cleanupReceipts } from './storage.js'
import { fillUnits, withRecordContext } from './records.js'
import { normalizeTimes } from './time.js'

/** Loader 行名。 */
export const name = 'xiaomai-tools'

/** 需要的 Host 服务：工具注册表与会话工作目录。 */
export const inject = ['tools', 'workingDirectory']

/** 知识库相对于 Session 工作目录的位置：家长自己维护的 Markdown。 */
const KNOWLEDGE_SUBDIR = 'knowledge'

/**
 * 把规范返回值渲染成模型可见文本。
 * @param {unknown} _args 调用参数（未使用）。
 * @param {unknown} value 已校验的规范返回值。
 * @returns {import('@deepseek-ai/dsh-llm').ContentBlock[]} 单个 JSON 文本块。
 */
function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

/** Register spec-derived model schemas without the lossy author DSL.
 * dsh 0.2.2-rc.5's registry accepts raw parameters. defineTool rejects
 * min/max/length keywords, so execute validates the complete contract here.
 */
export function apply(ctx) {
  const maintenance = new Map()
  for (const spec of toolSpecs) {
    const handler = toolHandlers[spec.name]
    if (!handler) throw new Error('No handler for ' + spec.name)
    ctx.tools.register({
      name: spec.name,
      description: spec.description,
      parameters: structuredClone(spec.parameters),
      output: { schema: valueSchemaSpecToJsonSchema(handler.output), render: renderJson },
      async execute(args, exec) {
        const violations = specViolations(spec.name, args)
        if (violations.length) throw new ToolArgsError(violations)
        const { cwd, dir } = dataDir(ctx, exec)
        exec.signal.throwIfAborted()
        if (!maintenance.has(dir)) {
          const ready = cleanupReceipts(dir).catch(error => { maintenance.delete(dir); throw error })
          maintenance.set(dir, ready)
        }
        await maintenance.get(dir)
        // Installed SDK types/batch.js supplies callId; agent.session.id is the durable session identity.
        const sessionId = exec.agent?.session?.id
        const key = sessionId && exec.callId ? fingerprint([sessionId, exec.callId]) : undefined
        return withRecordContext({ key, fingerprint: fingerprint([spec.name, args]), signal: exec.signal }, () =>
          handler.run(fillUnits(spec.name, normalizeTimes(args)), handler.knowledge ? join(cwd, KNOWLEDGE_SUBDIR) : dir))
      },
    })
  }
}
