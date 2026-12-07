/** 宝宝档案：五项字段的唯一读写实现。
 *
 * 档案是家长在页面手填的权威数据，不是模型从对话里总结的东西。所以：
 * - agent 侧只有一个只读工具 `read_profile`，没有写入通道；
 * - 写入只走 BFF 的 `PUT /api/profile`，保证同一时刻只有一个写者
 *   （storage.js 的集合是整文件 read-modify-write，没有锁，两个进程同时写会丢更新）；
 * - 落盘用 tmp + rename，避免写到一半崩掉留下半截 JSON——档案坏了整条产品线都失准。
 *
 * 字段与枚举全部来自 spec/tools.json 的 profile 节，这里不复制一份。
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const PROFILE_SPEC = JSON.parse(readFileSync(new URL('../spec/tools.json', import.meta.url), 'utf8')).profile
export const PROFILE_FILE = PROFILE_SPEC.file
/** 五项字段，顺序即页面与 missing 的展示顺序。 */
export const FIELDS = Object.keys(PROFILE_SPEC.fields)

/** 月龄段 → 该读的文档与起步关键词；这是动态适配的唯一映射源。 */
export const FOCUS_BANDS = [
  { max: 1, band: '0-1', docs: ['monthly/01-1到3月龄.md'], keywords: ['月龄', '奶量', '睡眠'] },
  { max: 3, band: '1-3', docs: ['monthly/01-1到3月龄.md'], keywords: ['月龄', '奶量', '肠胀气', '趴'] },
  { max: 4, band: '4', docs: ['monthly/02-4月龄.md'], keywords: ['4月龄', '翻身', '睡眠倒退'] },
  { max: 6, band: '5-6', docs: ['monthly/03-5到6月龄.md'], keywords: ['5月龄', '辅食准备', '靠坐'] },
  { max: 9, band: '7-9', docs: ['monthly/04-7到9月龄.md'], keywords: ['7月龄', '爬', '辅食进阶'] },
  { max: 12, band: '10-12', docs: ['monthly/05-10到12月龄.md'], keywords: ['10月龄', '扶走', '语言'] },
  { max: Infinity, band: '12+', docs: ['growth/01-生长与儿保.md'], keywords: ['幼儿', '生长', '儿保'] },
]

/** 仅在临近 45 天内出现的里程碑提醒。 */
export const FOCUS_NEXT = [
  { atMonths: 4, label: '翻身期', doc: 'monthly/02-4月龄.md' },
  { atMonths: 6, label: '准备辅食', doc: 'feeding/02-辅食添加.md' },
  { atMonths: 12, label: '周岁体检', doc: 'growth/01-生长与儿保.md' },
]

/** 产品只服务 +08:00 的家庭：月龄的日界固定在 +08:00，不跟随宿主时区。 */
const TZ_OFFSET_MIN = 8 * 60
/** 生日下限：再早就是手误（1024 这种），不是真的宝宝。 */
const EARLIEST_BIRTH = '2000-01-01'

/** 空档案：五项全 null，表示「一项都还没问过」。 */
export function emptyDoc () {
  return {
    schemaVersion: 1,
    doc: PROFILE_SPEC.doc,
    baby: { name: null, birthDate: null, sex: null, feedingMode: null, allergies: null },
    updatedAt: null,
    updatedBy: null,
  }
}

function text (value) {
  return typeof value === 'string' ? value.trim() : value
}

function isDate (value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value + 'T00:00:00+08:00')
  if (!Number.isFinite(time)) return false
  // 2026-02-31 能被 Date 解析成 3 月 3 日，必须回读比对才拦得住。
  const [y, m, d] = value.split('-').map(Number)
  const back = new Date(time + TZ_OFFSET_MIN * 60000)
  return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d
}

/** +08:00 下的今天，形如 2026-12-07。 */
export function todayAtTz (now = new Date()) {
  const shifted = new Date(now.getTime() + TZ_OFFSET_MIN * 60000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * 校验并归一化一份档案。
 * 未知字段直接拒绝——档案是权威数据，多出来的键往往是前端或调用方写错了名字，
 * 静默丢掉比报错更难查。
 *
 * @param {object} input 待校验的 baby 对象。
 * @param {Date} [now] 当前时刻，用于「生日不能是未来」。
 * @returns {{baby: object, errors: string[]}} 归一化结果与错误列表。
 */
export function normalizeBaby (input, now = new Date()) {
  const errors = []
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { baby: null, errors: ['baby 必须是对象'] }
  }
  for (const key of Object.keys(input)) {
    if (!FIELDS.includes(key)) errors.push(`baby.${key} 不是档案字段（只有 ${FIELDS.join('/')}）`)
  }
  const spec = PROFILE_SPEC.fields
  const baby = {}

  const name = text(input.name)
  if (name === undefined || name === null || name === '') {
    baby.name = null
  } else if (typeof name !== 'string') {
    errors.push('name 必须是字符串或 null')
    baby.name = null
  } else if ([...name].length < spec.name.minLength || [...name].length > spec.name.maxLength) {
    errors.push(`name 长度需在 ${spec.name.minLength}-${spec.name.maxLength} 个字符之间`)
    baby.name = null
  } else {
    baby.name = name
  }

  const birthDate = text(input.birthDate)
  if (birthDate === undefined || birthDate === null || birthDate === '') {
    baby.birthDate = null
  } else if (!isDate(birthDate)) {
    errors.push('birthDate 必须是 YYYY-MM-DD 的真实日期')
    baby.birthDate = null
  } else if (birthDate > todayAtTz(now)) {
    errors.push('birthDate 不能是未来')
    baby.birthDate = null
  } else if (birthDate < EARLIEST_BIRTH) {
    errors.push(`birthDate 最早 ${EARLIEST_BIRTH}`)
    baby.birthDate = null
  } else {
    baby.birthDate = birthDate
  }

  for (const field of ['sex', 'feedingMode']) {
    const value = text(input[field])
    if (value === undefined || value === null || value === '') {
      baby[field] = null
    } else if (!spec[field].enum.includes(value)) {
      errors.push(`${field} 只能是 ${spec[field].enum.join('/')} 或 null`)
      baby[field] = null
    } else {
      baby[field] = value
    }
  }

  const allergies = input.allergies
  if (allergies === undefined || allergies === null) {
    // null = 没问过，和「问过、确认没有」必须区分开，否则过敏建议会反着给。
    baby.allergies = null
  } else if (!Array.isArray(allergies)) {
    errors.push('allergies 必须是数组或 null')
    baby.allergies = null
  } else {
    const kinds = new Set()
    const items = []
    allergies.forEach((item, index) => {
      const label = `allergies[${index}]`
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`${label} 必须是 { kind, note? } 对象`)
        return
      }
      for (const key of Object.keys(item)) {
        if (key !== 'kind' && key !== 'note') errors.push(`${label}.${key} 不是过敏字段（只有 kind/note）`)
      }
      const kind = text(item.kind)
      if (!spec.allergies.items.properties.kind.enum.includes(kind)) {
        errors.push(`${label}.kind 只能是 ${spec.allergies.items.properties.kind.enum.join('/')}`)
        return
      }
      if (kinds.has(kind)) {
        errors.push(`${label}.kind 重复：${kind}`)
        return
      }
      kinds.add(kind)
      const note = text(item.note)
      if (note === undefined || note === null || note === '') {
        items.push({ kind })
      } else if (typeof note !== 'string') {
        errors.push(`${label}.note 必须是字符串`)
        items.push({ kind })
      } else if ([...note].length > spec.allergies.items.properties.note.maxLength) {
        errors.push(`${label}.note 最多 ${spec.allergies.items.properties.note.maxLength} 个字符`)
        items.push({ kind })
      } else {
        items.push({ kind, note })
      }
    })
    baby.allergies = items
  }

  return { baby, errors }
}

/**
 * 读档案文件。文件不存在返回空档案，不抛错——首次使用时还没有这个文件是正常的。
 * @param {string} dir 数据库目录。
 * @returns {Promise<object>} 档案文档。
 */
export async function readProfile (dir) {
  const file = join(dir, PROFILE_FILE)
  if (!existsSync(file)) return emptyDoc()
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    if (!doc || typeof doc !== 'object' || !doc.baby || typeof doc.baby !== 'object') return emptyDoc()
    return { ...emptyDoc(), ...doc }
  } catch {
    // 半截 JSON 当空档案处理：宁可退回「没填」，也不要让每次调用都 500。
    return emptyDoc()
  }
}

/**
 * 写档案：先写 .tmp 再 rename，避免中途崩掉得到半截文件。
 * @param {string} dir 数据库目录。
 * @param {object} baby 已归一化的 baby 对象。
 * @param {string} [by] 写入方，默认 page。
 * @returns {Promise<object>} 落盘后的完整文档。
 */
export async function writeProfile (dir, baby, by = 'page') {
  const doc = {
    schemaVersion: 1,
    doc: PROFILE_SPEC.doc,
    baby,
    updatedAt: new Date().toISOString(),
    updatedBy: by,
  }
  await mkdir(dir, { recursive: true })
  const target = join(dir, PROFILE_FILE)
  await writeFile(target + '.tmp', JSON.stringify(doc, null, 2) + '\n', 'utf8')
  await rename(target + '.tmp', target)
  return doc
}

/**
 * 按月龄口径算年龄。出生当天算 0 天（不是 1 天），满月按日历月算：
 * 1 月 31 日出生，2 月 28 日算满 0 个月（未到 3 月 31 日），3 月 31 日算满 2 个月。
 *
 * @param {string|null} birthDate 生日 YYYY-MM-DD。
 * @param {Date} [now] 当前时刻。
 * @returns {{days: number, weeks: number, months: number, monthDays: number}|null} 生日未填时返回 null。
 */
export function ageOf (birthDate, now = new Date()) {
  if (!birthDate || !isDate(birthDate)) return null
  const [y, m, d] = birthDate.split('-').map(Number)
  // 用 UTC 承载「日历日」，只做日期差，不受宿主时区影响。
  const born = Date.UTC(y, m - 1, d)
  const shifted = new Date(now.getTime() + TZ_OFFSET_MIN * 60000)
  const today = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate())
  const days = Math.floor((today - born) / 86400000)
  if (days < 0) return null

  let months = (shifted.getUTCFullYear() - y) * 12 + (shifted.getUTCMonth() - (m - 1))
  if (shifted.getUTCDate() < d) months -= 1
  if (months < 0) months = 0

  const anchorIndex = (m - 1) + months
  const anchorY = y + Math.floor(anchorIndex / 12)
  const anchorM = (anchorIndex % 12) + 1
  const daysInAnchor = new Date(Date.UTC(anchorY, anchorM, 0)).getUTCDate()
  const anchor = Date.UTC(anchorY, anchorM - 1, Math.min(d, daysInAnchor))
  const monthDays = Math.max(0, Math.floor((today - anchor) / 86400000))

  return { days, weeks: Math.floor(days / 7), months, monthDays }
}

function addCalendarMonths (date, months) {
  const index = date.getUTCMonth() + months
  const year = date.getUTCFullYear() + Math.floor(index / 12)
  const month = ((index % 12) + 12) % 12
  const day = Math.min(date.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate())
  return new Date(Date.UTC(year, month, day))
}

/** 找到 ageOf 首次达到指定月龄的 +08:00 日历日，兼容 29–31 日生日。 */
function milestoneDate (birthDate, months) {
  const [year, month, day] = birthDate.split('-').map(Number)
  const candidate = addCalendarMonths(new Date(Date.UTC(year, month - 1, day)), months)
  for (let offset = 0; offset <= 31; offset++) {
    const target = new Date(candidate.getTime() + offset * 86400000)
    const atStartOfDay = new Date(target.getTime() - TZ_OFFSET_MIN * 60000)
    if (ageOf(birthDate, atStartOfDay)?.months >= months) return target
  }
  return candidate
}

/** 从已由 ageOf 算好的月龄中派生当前适配文档与临近里程碑，不写入档案。 */
export function focusOf (age, now = new Date(), birthDate = null) {
  if (age === null) return null
  const band = FOCUS_BANDS.find(item => age.months <= item.max)
  if (!band) return null

  const [year, month, day] = todayAtTz(now).split('-').map(Number)
  const today = new Date(Date.UTC(year, month - 1, day))
  const anchor = new Date(today.getTime() - age.monthDays * 86400000)
  const validBirthDate = typeof birthDate === 'string' && isDate(birthDate)
  const next = FOCUS_NEXT.map(item => {
    const target = validBirthDate
      ? milestoneDate(birthDate, item.atMonths)
      : addCalendarMonths(anchor, item.atMonths - age.months)
    const inDays = Math.round((target.getTime() - today.getTime()) / 86400000)
    return { ...item, inDays }
  }).filter(item => item.inDays >= 0 && item.inDays <= 45)
    .sort((a, b) => a.inDays - b.inDays)[0] || null

  return {
    monthBand: band.band,
    docs: [...band.docs],
    keywords: [...band.keywords],
    next,
  }
}

/**
 * 把文档整理成工具返回值：补上 filled / missing / age。
 * @param {object} doc 档案文档。
 * @param {Date} [now] 当前时刻。
 * @returns {{filled: boolean, missing: string[], baby: object, age: object|null, focus: object|null, updatedAt: string|null}} 摘要。
 */
export function summarize (doc, now = new Date()) {
  const baby = doc.baby || {}
  const missing = FIELDS.filter(field => baby[field] === null || baby[field] === undefined)
  const age = ageOf(baby.birthDate ?? null, now)
  return {
    filled: missing.length === 0,
    missing,
    baby: {
      name: baby.name ?? null,
      birthDate: baby.birthDate ?? null,
      sex: baby.sex ?? null,
      feedingMode: baby.feedingMode ?? null,
      allergies: baby.allergies ?? null,
    },
    age,
    focus: focusOf(age, now, baby.birthDate ?? null),
    updatedAt: doc.updatedAt ?? null,
  }
}
