/** Read-only history selection and host-computed summaries. */
import { COLLECTION_OF_TOOL } from './records.js'
import { readCollection } from './storage.js'
import { toIsoAtTz, rangeBounds } from './time.js'

/** `query_history.types` 的语义标签映射到物理集合名。 */
const COLLECTION_OF_TYPE = {
  feeding: 'feedings',
  growth: 'growth',
  diaper: 'diapers',
  diary: 'diary',
}

/**
 * 某个时刻在 +08:00 下的日期键，用于按天汇总。
 * @param {string} iso ISO 8601 时间。
 * @returns {string} 形如 `2026-12-03`。
 */
function dayKey(iso) {
  const time = new Date(iso)
  if (Number.isNaN(time.getTime())) return 'unknown'
  return toIsoAtTz(time).slice(0, 10)
}

/** 累加计数。 */
function countBy(map, key) {
  if (typeof key !== 'string' || key === '') return
  map[key] = (map[key] ?? 0) + 1
}

/**
 * 把查询结果按类型汇总，替模型做掉加减法。
 *
 * 模型自己从 records 里累加毫升数、算日均，实测会在十条以上开始出错；这些量都是宿主的
 * 强项，直接在返回值里给结论，模型只负责解释。
 *
 * @param {object[]} hits 已排序的命中记录。
 * @returns {object} 只包含本次实际查到的类型。
 */
function summarizeHits(hits) {
  const summary = {}

  const feedings = hits.filter(row => row.collection === 'feedings')
  if (feedings.length > 0) {
    const byKind = {}
    const perDay = new Map()
    let milkMl = 0
    let waterMl = 0
    let milkAmountCount = 0
    const times = []
    for (const row of feedings) {
      countBy(byKind, row.kind)
      const amount = typeof row.amountMl === 'number' ? row.amountMl : 0
      const isWater = row.kind === 'water'
      if (isWater) waterMl += amount
      else {
        milkMl += amount
        if (typeof row.amountMl === 'number') milkAmountCount += 1
      }
      const key = dayKey(row.happenedAt ?? row.createdAt)
      const day = perDay.get(key) ?? { date: key, count: 0, milkMl: 0 }
      day.count += 1
      day.milkMl += isWater ? 0 : amount
      perDay.set(key, day)
      const at = Date.parse(row.happenedAt ?? row.createdAt)
      if (!Number.isNaN(at)) times.push(at)
    }
    times.sort((left, right) => left - right)
    const gaps = []
    for (let i = 1; i < times.length; i += 1) gaps.push((times[i] - times[i - 1]) / 60000)
    summary.feeding = {
      count: feedings.length,
      milkMl,
      waterMl,
      avgMilkPerFeedMl: milkAmountCount > 0 ? Math.round(milkMl / milkAmountCount) : null,
      byKind,
      perDay: [...perDay.values()].sort((left, right) => left.date.localeCompare(right.date)),
      lastAt: times.length > 0 ? toIsoAtTz(new Date(times[times.length - 1])) : null,
      avgGapMin: gaps.length > 0 ? Math.round(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length) : null,
    }
  }

  const diapers = hits.filter(row => row.collection === 'diapers')
  if (diapers.length > 0) {
    const byKind = {}
    const colors = {}
    const textures = {}
    for (const row of diapers) {
      countBy(byKind, row.kind)
      countBy(colors, row.color)
      countBy(textures, row.texture)
    }
    summary.diaper = { count: diapers.length, byKind, colors, textures }
  }

  const growth = hits.filter(row => row.collection === 'growth')
  if (growth.length > 0) {
    const latest = {}
    for (const row of growth) {
      const at = Date.parse(row.measuredAt ?? row.createdAt)
      const previous = latest[row.metric]
      if (previous !== undefined && !(at > previous.at)) continue
      latest[row.metric] = {
        at: Number.isNaN(at) ? 0 : at,
        value: row.value,
        unit: row.unit,
        measuredAt: row.measuredAt ?? row.createdAt,
      }
    }
    summary.growth = {
      latest: Object.fromEntries(Object.entries(latest).map(([metric, value]) => [
        metric,
        { value: value.value, unit: value.unit, measuredAt: value.measuredAt },
      ])),
    }
  }

  const diary = hits.filter(row => row.collection === 'diary')
  if (diary.length > 0) summary.diary = { count: diary.length }

  if (hits.length === 0) summary.note = '区间内没有记录'
  return summary
}

/**
 * 查询历史记录（`query_history`）。
 * @param {object} args 参数。
 * @param {string} dir 数据库目录。
 * @returns {Promise<object>} 成功返回值。
 */
export async function queryHistory(args, dir) {
  let targets
  if (args.types !== undefined && args.types.length > 0) {
    targets = args.types.map((type) => {
      const collection = COLLECTION_OF_TYPE[type]
      if (collection === undefined) throw new Error(`参数 types 取值非法: ${type}`)
      return collection
    })
  } else {
    targets = Object.values(COLLECTION_OF_TOOL)
  }

  const bounds = args.range === 'custom'
    ? [new Date(args.from), new Date(args.to)]
    : rangeBounds(args.range)
  if (bounds === null) throw new Error('range=custom 时必须给 from/to')
  const [from, to] = bounds

  const hits = []
  for (const collection of targets) {
    const db = await readCollection(dir, collection)
    for (const record of db.records) {
      if (record.deletedAt && args.includeDeleted !== true) continue
      const time = new Date(record.measuredAt ?? record.happenedAt ?? record.createdAt)
      if (time >= from && time <= to) hits.push({ collection, ...record })
    }
  }
  const timeOf = row => Date.parse(row.measuredAt ?? row.happenedAt ?? row.createdAt)
  hits.sort((left, right) => timeOf(left) - timeOf(right))
  return {
    ok: true,
    tool: 'query_history',
    range: args.range,
    count: hits.length,
    summary: summarizeHits(hits),
    records: hits,
  }
}

