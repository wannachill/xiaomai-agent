/** Tool input contracts: spec/tools.json is read at module load, never copied by hand. */
import { readFileSync } from 'node:fs'

export const SPEC = JSON.parse(readFileSync(new URL('../spec/tools.json', import.meta.url), 'utf8'))
export const toolSpecs = SPEC.tools
export function specOf(name) {
  const spec = toolSpecs.find(tool => tool.name === name)
  if (!spec) throw new Error(`未知工具: ${name}`)
  return spec
}

/** Validate the subset used by the spec; reject new keywords instead of silently ignoring them. */
const supported = new Set([
  'type', 'description', 'default', 'properties', 'required', 'additionalProperties',
  'enum', 'items', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minLength', 'maxLength', 'minItems', 'maxItems',
])
function assertSchema(schema, path) {
  for (const key of Object.keys(schema)) {
    if (!supported.has(key)) throw new Error(`不支持的契约关键字: ${path}.${key}`)
  }
  for (const [key, child] of Object.entries(schema.properties ?? {})) assertSchema(child, `${path}.${key}`)
  if (schema.items) assertSchema(schema.items, `${path}[]`)
}
for (const tool of toolSpecs) assertSchema(tool.parameters, tool.name)
if (new Set(toolSpecs.map(tool => tool.name)).size !== toolSpecs.length) throw new Error('工具名重复')

export function schemaViolations(schema, value, path = 'args') {
  const errors = []
  const fail = message => errors.push(`${path} ${message}`)
  const object = value !== null && typeof value === 'object' && !Array.isArray(value)
  const validType = schema.type === 'object' ? object
    : schema.type === 'array' ? Array.isArray(value)
      : schema.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : schema.type === 'integer' ? Number.isInteger(value)
          : schema.type === 'null' ? value === null : typeof value === schema.type
  if (!validType) return [`${path} must be ${schema.type}`]
  if (schema.enum && !schema.enum.includes(value)) fail(`must be one of ${schema.enum.join('/')}`)
  if (typeof value === 'number') {
    for (const [key, bad] of [
      ['minimum', value < schema.minimum], ['maximum', value > schema.maximum],
      ['exclusiveMinimum', value <= schema.exclusiveMinimum], ['exclusiveMaximum', value >= schema.exclusiveMaximum],
    ]) if (bad) fail(`violates ${key} ${schema[key]}`)
  }
  if (typeof value === 'string') {
    // JSON Schema lengths count Unicode code points, not UTF-16 code units.
    const length = [...value].length
    if (length > schema.maxLength) fail(`must be at most ${schema.maxLength} characters`)
    if (length < schema.minLength) fail(`must be at least ${schema.minLength} characters`)
  }
  if (Array.isArray(value)) {
    if (value.length > schema.maxItems) fail(`must have at most ${schema.maxItems} items`)
    if (value.length < schema.minItems) fail(`must have at least ${schema.minItems} items`)
    if (schema.items) value.forEach((item, i) => errors.push(...schemaViolations(schema.items, item, `${path}[${i}]`)))
  }
  if (schema.type === 'object') {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key) || value[key] === undefined) errors.push(`${path}.${key} is required`)
    }
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties ?? {}, key)) {
        errors.push(...schemaViolations(schema.properties[key], item, `${path}.${key}`))
      } else if (schema.additionalProperties === false) errors.push(`${path}.${key} is not declared`)
    }
  }
  return errors
}

/** Cross-field product rules complement (but never duplicate) scalar constraints in the spec. */
export function specViolations(name, args) {
  const errors = schemaViolations(specOf(name).parameters, args)
  if (errors.length) return errors
  if (name === 'register_feeding' && args.kind === 'solid' && args.foodName === undefined) {
    errors.push('foodName is required when kind is "solid"')
  }
  if (name === 'query_history' && args.range === 'custom' && (args.from === undefined || args.to === undefined)) {
    errors.push('from and to are required when range is "custom"')
  }
  if (name === 'read_knowledge' && args.docId === undefined && args.path === undefined) {
    errors.push('docId or path is required')
  }
  return errors
}
