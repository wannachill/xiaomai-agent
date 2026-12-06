---
name: xiaomai-record
description: 小迈工具的参数速查与失败处理。仅在以下情况加载：批量更正多条记录、跨天对比、便便颜色/性状拿不准该填哪个枚举值、工具报错需要判断怎么改。日常单条记录与单次查询不必加载，直接按工具 schema 调用。
---

# 小迈工具速查

## 参数速查

| 工具 | 必填 | 只在用户明确说了才填 |
|---|---|---|
| `register_feeding` | `kind` | `amountMl`、`foodName`（`solid` 时必填） |
| `register_growth` | `metric`、`value`、`measuredAt` | `unit`（缺省 weight→kg，其余→cm） |
| `register_diaper` | `kind` | `color`、`texture`、`note` |
| `register_diary` | `text` | `tags` |
| `query_history` | `range` | `types`、`from`/`to`（`custom` 时必填） |
| `update_record` | `recordId`、`patch` | `reason` |
| `search_knowledge` | `query` | `topK` |
| `read_knowledge` | `docId` | — |

`update_record` 的 `recordId` 只能来自 `query_history` 的返回，不能凭记忆编。

## 便便颜色与性状映射

原话里有对应词才填，没有就留空（留空＝家长没说，不等于正常）。

| 原话 | `color` | 原话 | `texture` |
|---|---|---|---|
| 黄 / 金黄 / 淡黄 | `yellow` | 水样 / 拉水 / 稀 / 偏稀 / 有点稀 / 不成形 | `watery` |
| 绿 / 偏绿 / 深绿 | `green` | 糊状 / 泥状 / 稠 / 软 | `soft` |
| 褐 / 棕 / 褐色 | `brown` | 成形 / 条状 / 香蕉状 | `formed` |
| 黑 / 柏油样 | `black` | 硬 / 干硬 / 颗粒 / 球状 / 羊屎蛋 | `hard` |
| 白 / 灰白 / 陶土色 | `white` | 黏液 / 有黏液 | `mucus` |
| 红 / 血丝 / 带血 | `red` | | |
| 其他明确说出的颜色 | `other` | | |

`kind` 可从动词推（拉→`poop`，尿→`pee`，都说了→`both`）；颜色和性状没有对应词就不推，原话进 `note`。

## `query_history` 的返回结构

`{ count, summary, records[] }`。`summary` 里宿主已算好：`milkMl`（总奶量）、`avgMilkPerFeedMl`（单次均值）、`perDay`（每天次数与奶量）、`avgGapMin`（平均间隔）、`diaper`（便便次数与颜色性状统计）、`latestGrowth`（最新测量值）。

直接用这些数，不要从 `records` 里手算。

## 失败处理

工具失败抛的是 `Error: ...`，不是业务对象：

- `invalid arguments: ...` → 参数校验没过。用一句话问用户缺什么，**不要用默认值补**。
- `未找到 recordId: ...` → 先 `query_history` 列候选，让用户确认是哪条。
- `未找到文档：...；可用 docId：...` → docId 写错，从列表里挑，或重新搜。
- `参数 types 取值非法` / `range=custom 时必须给 from/to` → 说明该字段接受哪些值，请用户重新描述。

同一条记录改参数重试不超过一次；拿不准就如实说没写成。
