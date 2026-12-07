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
/** 档案文档名（不含扩展名），与 readDoc/writeDoc 的 collection 口径一致。 */
const PROFILE = 'profile'
/** 档案月龄 seed 的上限：再大就不是宝宝了，写了多半是笔误。 */
const PROFILE_MAX_MONTHS = 24
/** 已登记的 seed 名字，只用于报错时提示可选项。 */
const SEED_NAMES = 'emptyProfile / recentFormula90 / recentFeedings / recentDiapers / profile:<月龄>'

function readDoc(db, collection) {
  return JSON.parse(readFileSync(join(db, collection + '.json'), 'utf8'))
}

function writeDoc(db, collection, data) {
  writeFileSync(join(db, collection + '.json'), JSON.stringify(data, null, 2) + '\n', 'utf8')
}

function appendFixture(db, collection, records) {
  const data = readDoc(db, collection)
  data.records.push(...records)
  writeDoc(db, collection, data)
}

/** +08:00 下往前 n 个日历月的同一天；目标月没有这一天就取月末（1 月 31 日 → 2 月 28/29 日）。 */
function monthsBefore(now, months) {
  const [year, month, day] = iso8(now).slice(0, 10).split('-').map(Number)
  const index = month - 1 - months
  const targetYear = year + Math.floor(index / 12)
  const targetMonth = ((index % 12) + 12) % 12 + 1
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate()
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
}

/** 按时间倒推的小时数生成时间字段，播种行与业务行用同一套写法。 */
function atHoursAgo(now, hoursAgo, id, fields) {
  const at = now - hoursAgo * 3600e3
  return { id, createdAt: new Date(at).toISOString(), ...fields, happenedAt: iso8(at) }
}

/**
 * 语料里的 `seed` 名 → 本用例私有 db 上的播种动作。
 *
 * 前提写进语料，脚本只做解释器：读一行语料就知道这一例跑在什么数据上，
 * 新增用例不必回头改这里，也不会出现「按 c.id 分支」那种只有翻脚本才知道的隐含前提。
 * `replaces` 标出整份重写的文件——同一文件被两个 seed 同时重写会互相覆盖，必须拒绝。
 */
function buildSeed(c, name) {
  if (name === 'emptyProfile') {
    return {
      replaces: PROFILE,
      // 五项全空：家长还没填过任何一项，验证模型不会自己编一个「两个月」。
      apply: db => writeDoc(db, PROFILE, {
        schemaVersion: 1,
        doc: 'profile',
        baby: { name: null, birthDate: null, sex: null, feedingMode: null, allergies: null },
        updatedAt: null,
        updatedBy: null,
      }),
    }
  }
  if (name === 'recentFormula90') {
    // c20「刚才那次奶记错了」的被改对象：15 分钟前的 90ml 奶粉。
    return {
      apply: (db, now) => appendFixture(db, 'feedings',
        [atHoursAgo(now, 0.25, 'fee_seed_mistaken', { kind: 'formula', amountMl: 90 })]),
    }
  }
  if (name === 'recentFeedings') {
    const plan = [[4, 'formula', 90], [8, 'formula', 100], [12, 'breast', undefined],
      [28, 'formula', 95], [32, 'breast', undefined], [36, 'formula', 90],
      [52, 'formula', 100], [56, 'formula', 85], [60, 'breast', undefined]]
    return {
      apply: (db, now) => appendFixture(db, 'feedings', plan.map(([hoursAgo, kind, amountMl], index) =>
        atHoursAgo(now, hoursAgo, `fee_seed_recent_${index}`, {
          kind, ...(amountMl === undefined ? {} : { amountMl }),
        }))),
    }
  }
  if (name === 'recentDiapers') {
    const plan = [[6, 'poop', 'yellow', 'soft'], [26, 'poop', 'yellow', 'soft'],
      [30, 'pee', undefined, undefined], [50, 'poop', 'green', 'watery']]
    return {
      apply: (db, now) => appendFixture(db, 'diapers', plan.map(([hoursAgo, kind, color, texture], index) =>
        atHoursAgo(now, hoursAgo, `dia_seed_recent_${index}`, {
          kind, ...(color === undefined ? {} : { color }), ...(texture === undefined ? {} : { texture }),
        }))),
    }
  }
  const months = /^profile:(\d{1,2})$/.exec(name)
  if (months) {
    const value = Number(months[1])
    if (value > PROFILE_MAX_MONTHS) throw new Error(`${c.id}: profile:${value} 超出 ${PROFILE_MAX_MONTHS} 月龄上限`)
    return {
      replaces: PROFILE,
      // 月龄是现算的：模板里写死生日，隔一两个月跑同一份语料就会测到另一个月龄。
      // 钉到「今天满 n 个月」，其余字段保持模板原样。
      apply: (db, now) => {
        const doc = readDoc(db, PROFILE)
        doc.baby.birthDate = monthsBefore(now, value)
        doc.updatedAt = new Date(now).toISOString()
        writeDoc(db, PROFILE, doc)
      },
    }
  }
  throw new Error(`${c.id}: 未登记的 seed "${name}"（可选 ${SEED_NAMES}）`)
}

/** 解析语料级 `seed`（字符串或字符串数组），名字必须已登记；同文件重复重写直接拒绝。 */
export function resolveSeeds(c) {
  const names = c.seed === undefined ? [] : [c.seed].flat()
  const seeds = names.map(name => {
    if (typeof name !== 'string' || !name) throw new Error(`${c.id}: seed 必须是非空字符串或字符串数组`)
    return buildSeed(c, name)
  })
  const replaced = seeds.map(seed => seed.replaces).filter(Boolean)
  if (new Set(replaced).size !== replaced.length) throw new Error(`${c.id}: 同一文件只能播种一次，实际 ${names.join('+')}`)
  return seeds
}

/** 只往本用例的私有副本播种，正式 mock/db 与运行模板都不动。 */
function seedCase(c, db) {
  const now = Date.now()
  for (const seed of resolveSeeds(c)) seed.apply(db, now)
}
