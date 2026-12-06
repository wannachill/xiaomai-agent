/** Execution-time sentinels and query ranges, fixed to +08:00. */
import { ToolArgsError } from '@deepseek-ai/dsh-tools'

/** 产品只服务 +08:00 的家庭：日界与输出格式都钉在这个偏移上，不跟随宿主时区。 */
const TZ_OFFSET_MIN = 8 * 60

/** 相对时间哨兵：`now`、`now-30m`、`now+2h`、`now-1d`。 */
const RELATIVE_TIME = /^now(?:([+-])(\d{1,4})([mhd]))?$/

/** 时间类字段名；`update_record.patch` 里按同一套识别。 */
const TIME_FIELDS = ['happenedAt', 'measuredAt', 'from', 'to']

/** 相对时间单位 → 毫秒。 */
const UNIT_MS = { m: 60000, h: 3600000, d: 86400000 }

/**
 * 把 Date 渲染成钉在 +08:00 的 ISO 8601（秒级）。
 * @param {Date} date 目标时刻。
 * @returns {string} 形如 `2026-12-03T14:21:04+08:00`。
 */
export function toIsoAtTz(date) {
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  const shifted = new Date(date.getTime() + TZ_OFFSET_MIN * 60000)
  const sign = TZ_OFFSET_MIN >= 0 ? '+' : '-'
  const abs = Math.abs(TZ_OFFSET_MIN)
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
    + `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

/**
 * 解析一个时间参数。
 *
 * 相对时间由 Host 在此刻计算，**不采用模型上下文里的"当前时间"**——那是会话建立时的旧值，
 * 实测偏过 5 分钟。模型只需传 `now` / `now-30m` 这类哨兵，时间权威落在进程这边。
 *
 * @param {string} field 字段名，用于错误信息。
 * @param {string} value 相对哨兵或 ISO 8601 字符串。
 * @returns {string} 钉在 +08:00 的 ISO 8601。
 */
export function resolveTime(field, value) {
  const raw = value.trim()
  const relative = RELATIVE_TIME.exec(raw.toLowerCase())
  if (relative !== null) {
    const [, sign, amount, unit] = relative
    const delta = sign === undefined ? 0 : Number(amount) * UNIT_MS[unit] * (sign === '-' ? -1 : 1)
    return toIsoAtTz(new Date(Date.now() + delta))
  }
  // 只给日期的写法会被当成 UTC 零点，在 +08:00 下整体偏 8 小时，因此直接拒绝。
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new ToolArgsError([`${field} 需要具体时刻，只给日期会偏 8 小时；请用 now 或带时区的 ISO 8601`])
  }
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) {
    throw new ToolArgsError([`${field} 不是合法时间：${raw}（相对时间请传 "now" 或 "now-30m"）`])
  }
  return toIsoAtTz(date)
}

/**
 * 把参数里的时间字段归一成 +08:00 的 ISO 8601。
 * @param {object} args 调用参数。
 * @returns {object} 归一后的新对象（不改原对象）。
 */
export function normalizeTimes(args) {
  const out = { ...args }
  for (const field of TIME_FIELDS) {
    if (typeof out[field] === 'string') out[field] = resolveTime(field, out[field])
  }
  const patch = out.patch
  if (patch !== null && typeof patch === 'object' && !Array.isArray(patch)) {
    const next = { ...patch }
    for (const field of TIME_FIELDS) {
      if (typeof next[field] === 'string') next[field] = resolveTime(`patch.${field}`, next[field])
    }
    out.patch = next
  }
  return out
}

/**
 * 某个时刻所在的那一天在 +08:00 下的零点。
 * @param {Date} date 任意时刻。
 * @returns {Date} 当天 00:00+08:00 对应的 UTC 时刻。
 */
function startOfDay(date) {
  const shifted = new Date(date.getTime() + TZ_OFFSET_MIN * 60000)
  shifted.setUTCHours(0, 0, 0, 0)
  return new Date(shifted.getTime() - TZ_OFFSET_MIN * 60000)
}

/**
 * 把 `range` 换算成时间区间，日界固定按 +08:00 计算。
 * @param {string} range spec 里的枚举值；`custom` 返回 null。
 * @returns {[Date, Date] | null} 起止时间。
 */
export function rangeBounds(range) {
  const now = new Date()
  const dayStart = startOfDay(now)
  if (range === 'today') return [dayStart, now]
  if (range === 'yesterday') return [new Date(dayStart.getTime() - UNIT_MS.d), dayStart]
  if (range === 'week') return [new Date(now.getTime() - 7 * UNIT_MS.d), now]
  if (range === 'month') {
    const start = new Date(now.getTime() + TZ_OFFSET_MIN * 60000)
    start.setUTCMonth(start.getUTCMonth() - 1)
    return [new Date(start.getTime() - TZ_OFFSET_MIN * 60000), now]
  }
  return null
}
