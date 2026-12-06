# 修复任务：联网兜底的三处收尾

> 上一轮的实现已验收通过（默认 33/33 + 1 skipped，`--net c33` PASS）。这份只修三处，不要重做已完成的部分。

## 0. 先读

1. `AGENTS.md` 第 24-51 行（知识库与建议、联网兜底、五条硬纪律）
2. `eval/run.mjs` 第 210-250 行（`parseOptions`、`selectCases`）
3. `eval/check-web.mjs` 第 68-76 行（分组断言，会被你的改动影响）
4. `docs/codex-task-web-search.md`（上一轮的任务说明，作为背景）

## 1. 项目与本次范围

小迈（家庭喂养助手）已接上联网兜底：`web_search` / `web_fetch` 由 dsh 的 `tool-web` 提供，桌面版有、跑测默认禁用，`--net` 用 `eval/overlay.net.yml` 打开。

本次只做三件事，**别的都不要动**。

## 2. 修复 1（P0，真缺口）：`forbidWeb` 端到端空转

**现状**：`eval/run.mjs:237`

```js
const enabled = c => Boolean(c.tags?.includes('net')) === options.net
```

`c32`（知识库覆盖但禁止联网）、`c34`（剂量禁区禁止联网）都带 `check.forbidWeb: true`，但不带 `net` 标签。于是：

- 默认模式：跑了，但 `tool-web` 是禁用的，**根本不可能联网** → `forbidWeb` 永远 PASS，等于没测
- `--net` 模式：被跳过（我实测 `node eval/run.mjs --net c32` → "没有符合当前分组的用例"，退出 1）

结论：**「知识库命中时忍得住不联网」这条纪律，从未在真实 agent 上被验证过**，只有 `check-web.mjs` 的合成 calls 验过判定逻辑。

**改成**：`--net` 模式下除了 `net` 组，还要跑所有 `forbidWeb: true` 的用例——这些正是「有工具但不能越界」的场景，只有在工具存在时才测得出来。

```js
const enabled = c => options.net
  ? (Boolean(c.tags?.includes('net')) || c.check?.forbidWeb === true)
  : !Boolean(c.tags?.includes('net'))
```

`skipped` 的 `reason` 要跟着说清楚（`--net` 模式下不再是笼统的「非 net 分组」，应体现「既非 net 组、也不带 forbidWeb」）。

**验收**：

- `node eval/run.mjs --net` → 跑 **3 条**（c33、c32、c34），全 PASS
- 其中 c32、c34 的 `calls` 里**不得出现 `web_search` 或 `web_fetch`**（这是这条修复的全部意义）
- `node eval/run.mjs` → 仍是 33 通过 + 1 skipped（c33）

**配套改测试**：`eval/check-web.mjs:68-76` 的断言 `net group is opt-in` 现在只用了 `{ id:'local' }` 和 `{ id:'net', tags:['net'] }`。新增一个 `{ id:'local-forbid', check:{ forbidWeb:true } }`，并断言：

- 默认模式选中 `local`、`local-forbid`
- `--net` 选中 `net`、`local-forbid`
- 原来的「显式 ID 不能绕过分组」仍然成立（`--net local` 不选中 `local`）

## 3. 修复 2（P1，文风）：不要把检索策略讲给家长

**现状**：`--net c33` 的真实回复开头是

> 知识库里没有流感疫苗的接种年龄。这问题属于"政策/会变"类，可以联网查一次，最多一次。知识库里没有流感疫苗的月龄这一条。联网查到的信息如下：

两句话说了同一件事（「知识库里没有」×2），还把内部策略念了出来（「属于政策/会变类」「最多一次」）。家长不需要知道自己被分到哪一类、你被允许搜几次。

**改 `AGENTS.md`**：

1. 「联网兜底」一节（第 35-43 行）的「用法与限次」那条末尾补一句：

> 分类依据、检索次数、是否允许联网这些都是内部约束，**不对家长解释**，也不在回复里复述「知识库里没有」两遍：说过一次就直接给结论。

2. 「回复模板」（第 68 行往后）的「联网答案」那条补成：

> 联网答案：先结论，末尾 `（网络来源：xxx.com）`；不确定就说明不确定。**不说明「我在联网」「查了几次」「这属于某类问题」**。

保留「知识库里没有这条」这句本身——那是透明的，有价值；要去掉的是它的重复和后面的策略解释。

**验收**：`node eval/run.mjs --net c33`，读回复，不得出现「最多一次」「属于……类」「联网查一次」这类表述。

## 4. 边界：这些不要动

1. **`AGENTS.md` 第 14 行（`register_diary` 那段）不要动。** 它超出上一轮提示词范围，但是否保留属于产品决策，等用户定。你既不删也不改。
2. **不改 `knowledge/` 正文**。
3. **不改 `corpus` 前 31 条的任何原字段**。
4. **不把 API Key 写进项目任何文件**（Key 只在 `~/.dsh/profiles/desktop/cordis.patch.yml`）。
5. **不改桌面 profile 的 `providerOrder`**（默认已正确：baidu 在前，因前三个引擎无 Key 被跳过）。
6. **不动 `eval/overlay.yml` 里的 `tool-web: disabled: true`**，也不要给它加 provider 配置。
7. **不改 `docs/pitfalls.md` 的既有编号**；如果这次改动值得记一条，用 P36。
8. 不碰 `D:/JAVA/JavaCode/VibeCoding/slownote-agent`。

## 5. 验证顺序（每步都要看输出，别攒到最后）

```bash
node tools/sync-sources.mjs --check      # 改完 AGENTS.md 必须 identical: true
node eval/check-web.mjs                  # 改完 run.mjs 先跑这个，快且不调模型
node eval/run.mjs --net                  # 3 条，c32/c34 不得有 web 调用
node eval/run.mjs                        # 33 通过 + 1 skipped
node tools/lint-knowledge.mjs knowledge   # 0 error
```

## 6. 交付物

- 改动清单（文件 + 行号 + 为什么）
- 五条命令的实际输出摘要（尤其 `--net` 那 3 条各自的工具链）
- `docs/run-20261205.md` 追加一节：这次修的是什么、为什么 `forbidWeb` 之前是空转、修完实测
- 一句结论：c32/c34 在工具可用的环境下是否真的没联网

## 7. 容易想错的地方

| 你可能想 | 实际 |
|---|---|
| 「`forbidWeb` 已经 PASS 了，说明它在工作」 | 默认环境没有联网工具，它必然 PASS，是空转 |
| 「`--net` 只该跑 net 组，这是设计」 | 原设计有缺口：有工具时「不许联网」才测得出来 |
| 「`c32` 加个 `net` 标签最省事」 | 不行。加了它就只在 `--net` 跑，默认 33 条的基线会少一条 |
| 「回复里说清楚策略更负责」 | 家长要的是结论。「最多一次」是约束你自己的，说出来只是噪音 |
| 「顺手把 `register_diary` 那段也修一下」 | 不要。那是产品决策，等用户定 |
