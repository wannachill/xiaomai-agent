#!/usr/bin/env node
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ageOf, emptyDoc, FOCUS_BANDS, FOCUS_NEXT, focusOf, summarize } from '../dsh-plugin-xiaomai/profile.js'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const paths = [
  ...FOCUS_BANDS.flatMap(band => band.docs),
  ...FOCUS_NEXT.map(item => item.doc),
]

for (const path of new Set(paths)) {
  assert.ok(existsSync(join(ROOT, 'knowledge', path)), 'focus document is missing: ' + path)
}

const bandCases = [
  [0, '0-1'], [1, '0-1'], [2, '1-3'], [3, '1-3'], [4, '4'],
  [5, '5-6'], [6, '5-6'], [7, '7-9'], [9, '7-9'],
  [10, '10-12'], [12, '10-12'], [13, '12+'],
]
const referenceDate = '2026-12-08'
for (const [months, expected] of bandCases) {
  assert.equal(focusOf({ months, monthDays: 0 }, new Date('2026-12-08T04:00:00Z'), referenceDate).monthBand,
    expected, 'wrong band at ' + months + ' months')
}

const missingAge = ageOf(null, new Date('2026-12-08T04:00:00Z'))
assert.equal(missingAge, null)
assert.equal(focusOf(missingAge, new Date('2026-12-08T04:00:00Z')), null)
assert.equal(summarize(emptyDoc(), new Date('2026-12-08T04:00:00Z')).focus, null)

const boundaryNow = new Date('2025-11-17T16:00:00Z')
const boundaryAge = ageOf('2025-07-02', boundaryNow)
assert.equal(boundaryAge.months, 4)
assert.equal(focusOf(boundaryAge, boundaryNow, '2025-07-02').next.inDays, 45)
const beforeBoundary = new Date('2025-11-17T15:59:00Z')
const beforeAge = ageOf('2025-07-02', beforeBoundary)
assert.equal(focusOf(beforeAge, beforeBoundary, '2025-07-02').next, null)

const monthEndNow = new Date('2025-04-16T04:00:00Z')
const monthEndAge = ageOf('2025-01-31', monthEndNow)
assert.equal(monthEndAge.months, 2)
assert.equal(focusOf(monthEndAge, monthEndNow, '2025-01-31').next.inDays, 45)
const monthEndMilestoneNow = new Date('2025-03-01T04:00:00Z')
const monthEndMilestoneAge = ageOf('2024-10-31', monthEndMilestoneNow)
assert.equal(monthEndMilestoneAge.months, 4)
assert.deepEqual(focusOf(monthEndMilestoneAge, monthEndMilestoneNow, '2024-10-31').next,
  { atMonths: 4, label: '翻身期', doc: 'monthly/02-4月龄.md', inDays: 0 })

console.log('focus document paths: ' + new Set(paths).size + ' exist')
console.log('month bands: ' + bandCases.length + ' boundaries PASS')
console.log('missing birthday, +08:00 45-day boundary, and month-end birthday milestone: PASS')
