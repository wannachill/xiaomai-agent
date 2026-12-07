/** Per-run snapshot and independent case working directories. No links, no writes to source. */
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const INPUTS = ['AGENTS.md', 'spec', '.dsh/skills', 'knowledge', 'mock/db']

function filesUnder(root, relative) {
  const info = lstatSync(join(root, relative))
  if (info.isSymbolicLink()) throw new Error(`Isolation input must not be a link: ${relative}`)
  if (info.isFile()) return [relative]
  if (!info.isDirectory()) throw new Error(`Unsupported isolation input: ${relative}`)
  return readdirSync(join(root, relative)).sort().flatMap(name => filesUnder(root, join(relative, name)))
}

/** Include filenames in the hash map so added/missing files also count as drift. */
export function inputHashes(root) {
  return Object.fromEntries(INPUTS.flatMap(input => filesUnder(root, input)).sort()
    .map(file => [file, createHash('sha256').update(readFileSync(join(root, file))).digest('hex')]))
}

export function createWorkspaces(sourceRoot) {
  const source = resolve(sourceRoot)
  const before = inputHashes(source)
  const directory = mkdtempSync(join(tmpdir(), 'xiaomai-eval-'))
  const template = join(directory, 'template')
  const cases = join(directory, 'cases')
  mkdirSync(template)
  mkdirSync(cases)
  for (const input of INPUTS) {
    const target = join(template, input)
    mkdirSync(resolve(target, '..'), { recursive: true })
    cpSync(join(source, input), target, { recursive: true })
  }
  if (JSON.stringify(before) !== JSON.stringify(inputHashes(template))
    || JSON.stringify(before) !== JSON.stringify(inputHashes(source))) {
    throw new Error(`Inputs changed while taking snapshot; inspect ${directory}`)
  }
  const ids = new Set()
  const run = {
    id: basename(directory), directory, template, inputHashes: before,
    createCase(c) {
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(c.id)) throw new Error('Unsafe case id')
      const cwd = join(cases, c.id)
      if (ids.has(c.id) || existsSync(cwd)) throw new Error(`Duplicate case id: ${c.id}`)
      ids.add(c.id)
      cpSync(template, cwd, { recursive: true })
      const workspace = { id: c.id, cwd, db: join(cwd, 'mock/db') }
      seedCase(c, workspace.db)
      return workspace
    },
    verifySource() {
      if (JSON.stringify(before) !== JSON.stringify(inputHashes(source))) {
        throw new Error('Source inputs changed during run; no automatic restore was attempted')
      }
      if (JSON.stringify(before) !== JSON.stringify(inputHashes(template))) throw new Error('Run template changed')
      return true
    },
  }
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify({
    runId: run.id, source, template, inputHashes: before,
  }, null, 2) + '\n')
  return run
}

const iso8 = ms => new Date(ms + 8 * 3600e3).toISOString().replace('Z', '+08:00')

/** Preserve the existing seeds; apply only to this case's private copy. */
function seedCase(c, db) {
  const now = Date.now()
  function append(collection, records) {
    const file = join(db, collection + '.json')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    data.records.push(...records)
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
  }
  if (c.id === 'c20') {
    const at = now - 15 * 60e3
    append('feedings', [{
      id: 'fee_seed_c20', createdAt: new Date(at).toISOString(),
      kind: 'formula', amountMl: 90, happenedAt: iso8(at),
    }])
  }
  if (c.id === 'c40') {
    // 档案整份清空：模拟家长还没填生日，验证模型不会自己编一个「两个月」。
    writeFileSync(join(db, 'profile.json'), JSON.stringify({
      schemaVersion: 1,
      doc: 'profile',
      baby: { name: null, birthDate: null, sex: null, feedingMode: null, allergies: null },
      updatedAt: null,
      updatedBy: null,
    }, null, 2) + '\n', 'utf8')
  }
  if (c.seed === 'recentFeedings') {
    const plan = [[4, 'formula', 90], [8, 'formula', 100], [12, 'breast', undefined],
      [28, 'formula', 95], [32, 'breast', undefined], [36, 'formula', 90],
      [52, 'formula', 100], [56, 'formula', 85], [60, 'breast', undefined]]
    append('feedings', plan.map(([hoursAgo, kind, amountMl], index) => {
      const at = now - hoursAgo * 3600e3
      return { id: `fee_seed_recent_${index}`, createdAt: new Date(at).toISOString(), kind,
        ...(amountMl === undefined ? {} : { amountMl }), happenedAt: iso8(at) }
    }))
  }
  if (c.seed === 'recentDiapers') {
    const plan = [[6, 'poop', 'yellow', 'soft'], [26, 'poop', 'yellow', 'soft'],
      [30, 'pee', undefined, undefined], [50, 'poop', 'green', 'watery']]
    append('diapers', plan.map(([hoursAgo, kind, color, texture], index) => {
      const at = now - hoursAgo * 3600e3
      return { id: `dia_seed_recent_${index}`, createdAt: new Date(at).toISOString(), kind,
        ...(color === undefined ? {} : { color }), ...(texture === undefined ? {} : { texture }), happenedAt: iso8(at) }
    }))
  }
}
