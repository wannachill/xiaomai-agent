# Codex 任务：一迈一记工程整体优化

> 交给 Codex 时整份粘贴。所有路径相对仓库根 `D:\JAVA\JavaCode\VibeCoding\xiaomai-agent`。

## 0. 先读，再动手（约 15 分钟）

按顺序读，读完先用三句话写清「我理解的目标 + 我打算改的顺序 + 我认为不该改的地方」：

1. `README.md` —— 项目定位、安装与验收标准
2. `AGENTS.md` —— 注入模型的人设与 5 条硬纪律（**改它必须走脚本同步**）
3. `docs/pitfalls.md` —— 33 条真实踩坑。重点 P01（唯一真源）、P05（`link:` 装完必须重启）、P12（跑测每条独立会话）、P19（静态开销）、P33（可选字段不阻塞）
4. `spec/tools.json` —— 8 个工具的契约
5. `dsh-plugin-xiaomai/index.js`（712 行）→ `knowledge.js`（468 行）→ `client.js`（437 行）
6. `eval/run.mjs`（396 行）+ `corpus/cases.sample.jsonl`（30 条）

## 1. 这是什么项目

一句话：**DSH（DeepSeek Harness）桌面版助手「小迈」的能力验证工作台**。不是小程序，不是 Web 服务，没有后端。

场景：一个 2 月龄男宝的家庭。爸爸用自然语言说「刚喂了 90 的奶粉」，助手要落库、能查、能改、能按家长自维护的知识库给建议。核心难点不在 CRUD，而在**模型的工具调用准不准**：该记的有没有记、没说的有没有瞎填、查知识库有没有真查真引用。

三层产物：

| 层 | 位置 | 作用 |
|---|---|---|
| preset | `preset-source/xiaomai/` | 人设（`cordis.patch.yml` 的 `prefix:` 块）+ `skills/xiaomai-record/SKILL.md` |
| 插件 | `dsh-plugin-xiaomai/` | 8 个模型侧工具（4 记录 / 1 查 / 1 改 / 2 知识库）+ 自研 BM25 检索 |
| 语料 | `corpus/` + `eval/` | 30 条用例，每条独立会话、`check` 断言驱动 |

数据：`mock/db/*.json`（模拟宝宝真实数据，跑测基线）。知识库：`knowledge/`（5 篇家长语料，按检索特性写成固定格式）。

**边界**：不要碰 `../slownote-agent`，也不要为 SlowNote 小程序做任何改动。本仓库只验证 dsh 助手。

## 2. 目录（只列你会动的）

```
AGENTS.md                      人设与硬纪律（人读；机器读 preset 里的同一份）
spec/tools.json                8 个工具的契约（自称唯一真源，实测不是，见 P0-1）
spec/intent-taxonomy.md        意图与时间口径的书面定义
corpus/cases.sample.jsonl      30 条用例，每行带 check 断言
eval/run.mjs                   跑测驱动：spawn dsh、还原基线、按 check 判分
eval/overlay.yml               只作用于 headless 跑测的配置覆盖
knowledge/{feeding,sleep,care,growth}/   5 篇知识库（正文不要改）
mock/tools.mjs                 8 个工具的另一套实现（活/死待判，见 P2-2）
mock/db/*.json                 数据基线
preset-source/xiaomai/         分发的 preset（persona + skill）
.dsh/skills/xiaomai-record/    工作区自带的 skill 副本（与 preset 里那份完全重复）
dsh-plugin-xiaomai/            插件：index.js 注册、knowledge.js 检索、client.js 渲染
tools/lint-knowledge.mjs       知识库格式校验
tools/sync-persona.mjs         AGENTS.md → persona 同步并逐行 diff
docs/                          规范、跑测记录、踩坑录（见 P2-1 的冗余清单）
```

## 3. 验证：唯一可信的绿灯

```bash
node eval/run.mjs                  # 全量 30 条，串行，约 2m18s。别频繁跑
node eval/run.mjs c23              # 单条。改完某用例相关逻辑先跑这个
node tools/lint-knowledge.mjs knowledge   # 必须 0 error
node tools/sync-persona.mjs --check       # 必须 identical: true
```

跑测路径默认写死在 `eval/run.mjs:35-36`（`DSH_EXE` / `DSH_CLI` 指向桌面版安装目录），可用同名环境变量覆盖。跑测会自己还原 `mock/db` 到基线，跑完不要留下脏数据。

**任何改动的最低门槛：全量 30/30 + lint 0 error + persona identical。**

## 4. 当前基线（2026-12-05 实测，别当成传闻）

- 全量 **30/30**，wall time **2m18s**（≈4.6s/条，串行）
- `lint-knowledge` **0 error / 0 warn**，5 篇各 1437–1514 字
- 每轮静态注入：persona 2951 字符 + 8 个工具 schema ≈4693 字符 + 条件加载的 `SKILL.md` 2824 字节
- `reasoningEffort: off`。该模型只有 `high`/`max`/`off`，`medium` 直接报错（P20）
- 工具数量 8 个；知识库 5 篇；用例 30 条

## 5. 要解决的问题（按优先级）

### P0-1 契约有 3–4 份副本，且已经漂移

请自己核实，别全信这段：

| 位置 | 内容 | 问题 |
|---|---|---|
| `spec/tools.json`（11012 字节） | JSON Schema：`required[]`、`additionalProperties:false`、`minimum/maximum`、`maxLength` | 自称「唯一真源」，**运行时没有任何代码读它** |
| `index.js:585-710` | 手写简化 DSL `{ type, required, description }` | 没有 min/max/maxLength；`kind` 的 `description` 与 spec **措辞已不同** |
| `index.js:46-56` | `MAX_LENGTH` / `NUMBER_RANGE` / `TAG_MAX_*` | 第三次抄约束，spec 改了这里不会跟 |
| `mock/tools.mjs:44` | `validate()`，另有独立的 `nextId` / `rangeBounds` / 时间解析 | 第四次抄 |

后果：加第 9 个工具要改四处；漏改不报错——模型照样调通，只是校验悄悄失效。扩展性差的根就在这里。

**目标**：`spec/tools.json` 真的成为唯一真源。运行时从它派生——模型侧 `parameters` schema（含 required/min/max/maxLength/enum）、`specViolations()` 的数据来源（删掉手写常量表）、`mock/` 侧校验（或让 mock 复用同一份派生代码）。

**验收**：新增 `tools/check-contract.mjs`，断言「运行时注册的 schema」与 `spec/tools.json` 在 `name/description/required/enum/min/max/maxLength` 上完全一致（description 逐字比对），退出码 0。然后故意改坏 spec 里一个 `maxLength`，脚本必须报错——不报错的检查等于没有。

### P0-2 生成物靠手工同步，skill 还漏了一份

persona 已有 `tools/sync-persona.mjs`（写入 + 反向解析逐行 diff，输出 `identical: true`）。但同一份 `SKILL.md` 存在两份完全相同的副本：

- `.dsh/skills/xiaomai-record/SKILL.md`
- `preset-source/xiaomai/skills/xiaomai-record/SKILL.md`

现在靠人记得两处都改。P03 已经证明这类重复一定会漂移，只是时间问题。

**目标**：二选一并说明理由——symlink，或把 `sync-persona.mjs` 扩成 `sync-sources.mjs`（persona + skill 一起生成、各自 diff）。
**验收**：故意只改一份，同步脚本报 `identical: false` 且退出码 1。

### P1-1 跑测 4.6 秒/条，因为是串行的

`eval/run.mjs:341` 是 `for await` 串行循环：每条 `restore()` → `spawn` 一个 dsh 进程 → 等模型往返。30 条就是 30 次进程启动 + 30 次模型往返，两者都不省。

**目标**：并发 3–4，wall time ≤60s。
**不可妥协的前提**：P12 的「每条独立会话 + 每条还原基线」必须保留。这意味着要有**每例一份独立数据目录**（例如 `mock/.runs/<caseId>/` 或临时目录），`mock/db` 只当只读模板。如果插件取数据目录的方式不方便隔离，**先说明阻碍，不要硬改**——宁可这轮不做。
**验收**：全量仍 30/30；跑完 `mock/db` 哈希与跑前一致；报告改前后 wall time。

### P1-2 `index.js` 712 行什么都干

存储读写、时间解析（`resolveTime` / `normalizeTimes` / `toIsoAtTz`）、单位兜底（`fillUnits`）、区间计算（`rangeBounds`）、契约校验（`specViolations`）、查询汇总（`queryHistory` / `summarizeHits`）、8 个工具定义、渲染，全在一个文件里。

**目标**：按职责拆 `storage.js` / `time.js` / `contract.js` / `records.js` / `query.js` / `tools.js`，`index.js` 只做注册（≤150 行）。判断标准是：**加第 9 个工具是否只需「改 spec + 写一个 handler」**。
**验收**：拆完 30/30 不变；`dsh-plugin-xiaomai/` 下单文件 ≤300 行。

### P1-3 `client.js` 的 `summarize()` 是 8 段 if 分支

437 行里 `summarize()`（`client.js:165-228`）用 `if (toolName === '...')` 串了 8 个工具的文案生成，每段都在重复同一件事：从 `record` 里按字段查标签表（`FEEDING_KIND` / `DIAPER_COLOR` / `GROWTH_METRIC` …）拼 `parts`，再取时间字段。加第 9 个工具就要再抄一段。

**目标**：一张字段规格表（工具 → 字段列表 → 标签表 → 时间字段）+ 一个通用组装函数，只有真正特殊的卡片才覆写。
**验收**：行数降 ≥30%，8 张卡片显示不变（用事件流或截图对比，别凭感觉）。

### P2-1 文档冗余（用户明确点名「描述冗余、不简洁」）

原则：**一份文档一个职责，用交叉引用代替复制**。

- `README.md`（13.5KB）的「坑 1 / 坑 2 / 装完怎么验（三处）」与 `docs/pitfalls.md` 的 P05/P06 重复 → README 留一句「装完自检见 P05」，细节归 pitfalls。
- `docs/pitfalls.md`（37.7KB / 33 条）正文多处重复「速查表」已给出的那句话 → 每条压到 400–600 字，但**「出处」字段一个字都不许删**，那是这份文档唯一的可信度来源。
- `docs/run-20261203.md`（33KB）是原始跑测流水 → 保留结论与证据，过程压成表格。
- `spec/intent-taxonomy.md`、`eval/README.md`、`dsh-plugin-xiaomai/README.md` 与 README 之间的重复段，各自收敛。

**验收**：给改前/改后字节数对照表；任取一条「唯一真源」类表述，全仓只剩一处定义加若干引用。

### P2-2 `mock/tools.mjs` 是活的还是死的

它实现了与插件并行的 8 个工具，但没有任何自动化消费者（`eval/` 走的是真插件 + dsh 进程）。
**目标**：给判断。无人用就删（连同 README / AGENTS 里相关表述）；要留就接进 `check-contract.mjs` 当契约测试的参考实现。**不许两留**。
注意 `AGENTS.md:69` 现在写着「不改 `mock/tools.mjs`」，本任务允许改这条纪律，但改了必须同步 persona。

### P2-3 注释在撒谎，常量和规范脱钩

先看这两处已经在误导人的注释——它们就是「描述冗余/不准确」的实例：

- `index.js:2` 写「6 个本地记录工具」，实际是 8 个（4 个 `register_*` + `query_history` + `update_record` + 2 个知识库）。
- `client.js:4` 写「8 个工具（6 个记录 + 2 个知识库）」，实际的 6 是「4 记录 + 1 查 + 1 改」，不是记录工具。

工具数量这种常量写进注释必然过期（P02/P01），改成按「记录 / 查 / 改 / 答」描述动作，或者干脆不写数量。

再对齐两处耦合：

- `knowledge.js:26` 的 `MAX_CHUNK = 700` 与 `docs/knowledge-style-guide.md` 的「每节 250–600 字符」是耦合关系（P25）——把耦合写进常量旁注释，否则一定有人单改一边。
- `knowledge.js:37` 的 `K1 = 1.2` 全仓没有出处，补一行「为什么是 1.2」。

顺手清理过时注释与 `TODO`。

## 6. 硬约束（违反即回滚这次改动）

1. **不改 `knowledge/*.md` 正文措辞**。那 5 篇是按检索特性写的（标题带家长口语别名、每节 300±50 字符、节首结论句），改字就可能掉召回。只允许 lint 层面调整。
2. **不改 `corpus/cases.sample.jsonl` 的 `expect` 与 `check`**。那是产品边界的考题，改断言等于改答案。认为某条断言本身有争议，单独提出来。
3. **不删 persona 的硬纪律**，尤其「必填不等于可以猜」和「可选字段缺了不阻塞」——这两条直接对应 30/30。改 persona 必须 `node tools/sync-persona.mjs` 且 `identical: true`。
4. **不靠共享会话提速**（P12）。独立会话是跑测可信度的前提，省这几分钟不值。
5. **不引入新依赖**，尤其原生编译类（`onnxruntime-node` / `sharp` / `tesseract.js`，P06 已踩过）。
6. **不重排 `docs/pitfalls.md` 编号**。P33 在第二节末尾但编号最大，是刻意如此（编号只增不重排）。
7. **不碰 `../slownote-agent` 与 SlowNote 小程序**。
8. 影响模型行为的配置（模型档、推理档、工具开关）遵守 P17/P21：先 `eval/overlay.yml` 小样本，再全量，最后才谈桌面版。

## 7. 工作方式

1. **先诊断后动手**：读完先输出「理解 + 改动顺序 + 我认为不该改的地方」，等确认再动代码。
2. **分批**：P0 → P1 → P2，每批独立可提交、可回滚。一批做完立刻全量，绿了再进下一批。
3. 单批不要动超过 5 个文件；不要在全绿之前留半成品。
4. 每批报告三件事：**改了什么 / 怎么验证的（贴命令与关键输出）/ 哪些没做以及为什么**。

## 8. 交付物

- 代码改动（分批、可回滚）
- `docs/optimization-20261205.md`：改前/改后对照表——文件行数、静态注入字符数、跑测 wall time、契约副本数（4 → 1）、文档字节数
- 新增脚本（若采纳派生方案）：`tools/check-contract.mjs`
- 结尾一段「还剩什么没优化、为什么现在不做」

## 9. 常见误判（省点时间）

- **别把「回复更啰嗦」当成质量提升**。这个项目的评测只认工具调用与断言；回复越长越可能夹带幻觉字段。
- **别用调参救召回**。检索不准多半是语料写法问题（P22–P25），不是 BM25 参数。
- **别信「装完就生效」**。`link:` 的 bundle 只在启动时加载，改插件必须重启 dsh（P05）；桌面版配置不能用 `--dump-config` 验证（P31）。
- **别把开发机当产品运行时**。本机 Node 22，插件跑在 dsh 内嵌的 Node 24（P32），结论不能直接搬。
