# 工程优化实测 · 2026-12-05

按用户逐批授权执行 P0→P1→P2；每批源文件与报告合计不超过 5 个，eval/out 为验证产物。以下按时间保留原始成绩与失败，不把历史“尚未执行”状态当作当前状态；最终状态见文末。

## 第一批：输入契约派生

文件（5 个）：`dsh-plugin-xiaomai/contract.js`、`dsh-plugin-xiaomai/index.js`、`mock/tools.mjs`、`tools/check-contract.mjs`、本报告。

- 插件注册的 name、description、parameters 直接来自 `spec/tools.json`；删除手写输入 DSL 和数值、长度约束表。
- 插件与 mock 共用递归校验器，覆盖当前 spec 的 required、additionalProperties、enum、数值范围、字符串长度、数组及元素限制；不支持的新关键字启动时报错。
- 保留辅食 foodName、自定义区间 from/to、知识文档定位等跨字段规则，未改存储、时间处理、查询汇总或修改语义。
- `check-contract` 捕获实际 `apply(ctx)` 注册定义，用官方 `projectToolSchema` 投影后逐字段比较完整契约（含逐字 description），并执行非法输入检查。mock 作为输入契约参考接入此检查，不扩充其业务实现。

运行环境：桌面 dsh/tools `0.2.2-rc.5`，内嵌 Node `24.21.0`；开发 Node `22.23.5`。SDK 依据为本机 `D:/appDownload/DeepSeekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/`。该版本 `defineTool` 的 DSL 不接受范围和长度关键字；公共 registry 的原始 parameters 可保留这些字段，因此使用原始注册，并在 execute 入口严格校验。未改 SDK、未安装依赖。

### 验证

```text
node --check dsh-plugin-xiaomai/index.js
node --check dsh-plugin-xiaomai/contract.js
node --check mock/tools.mjs
node --check tools/check-contract.mjs
均退出 0

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node eval/run.mjs c01 c10 c23
3/3；21.61 秒

node eval/run.mjs
== 通过 31/31（100%），失败 0 ==
EXIT=0 WALL_SECONDS=357.92
ranAt: 2026-12-05T08:49:01.826Z

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==

node tools/sync-persona.mjs --check
identical: true
```

负向测试在系统临时目录构造独立预期 spec，将 diary.text.maxLength 从 500 改成 499，与真实注册定义比较，必须退出 1；没有修改正式 spec。正式 spec 合法调整后，运行时应自动跟随，不维护第二份固定快照。

全量结果逐条检查 `eval/out/results.json` 的 pass，而非只看进程退出码。跑完业务数据与本次跑前 fixture 一致。与更早初始哈希快照比较，4 个业务文件一致，diapers.json 不同（当前与跑前 fixture 均为 `0954f9697d87796b492ea36ae8f4bddec08897c398a553695006e2d13f0e7b0c`，文件修改时间仍为 12 月 3 日）；无法据此宣称与更早快照零差异，不覆盖现有记录。第二批前另存完整哈希用于严格前后核对。14 篇知识正文未改。执行期间现有语料增加 c31（现有运行文档亦有记录），语料哈希与最初快照不同；本轮未编辑或回退该文件、expect、check，按实际 31 条验收。人设沿用当前 AGENTS，未编辑。

### 规模对照

行数按去掉末尾换行后分行计数；新增检查脚本不用于宣称总代码减少。

| 指标 | 改前 | P0 第一批后 |
|---|---:|---:|
| index.js | 712 行 | 535 行 |
| mock/tools.mjs | 151 行 | 136 行 |
| contract.js | 无 | 83 行 |
| check-contract.mjs | 无 | 120 行 |
| 输入标量契约维护来源 | spec、DSL、常量表、mock 校验 | spec 1 份 |
| 注册输入 JSON 字符数 | 任务书约 6693，未独立复测 | 4702（JSON.stringify(spec.tools)） |
| persona 字符数 | 本轮未编辑 | 当前 3133，源与生成物一致 |
| 全量 wall time | 任务书 30 条 138 秒，仅参考 | 31 条 357.92 秒 |

当前语料规模、外部人设变更和服务延迟不同，不能把上述 wall time 当作性能收益；并发提速属于尚未授权的 P1。

文档压缩未做。下表列出快照与当前值；README、pitfalls 的增加为执行期间现有外部变更，本轮未编辑这些文件。

| 文档 | 最初快照字节 | 当前字节 |
|---|---:|---:|
| README.md | 13533 | 14005 |
| docs/pitfalls.md | 37703 | 39568 |
| docs/run-20261203.md | 32974 | 32974 |
| spec/intent-taxonomy.md | 6382 | 6382 |
| eval/README.md | 4225 | 4225 |
| dsh-plugin-xiaomai/README.md | 6821 | 6821 |

回滚副本与第一批结果保存在系统临时目录 `C:/Users/11423/AppData/Local/Temp/xiaomai-p0-DDQmun`。未访问相邻项目及归档，未改模型、路由或推理档位。

## 第二批：persona 与 skill 同步

第一批全绿后开始。文件（4 个）：新增 `tools/sync-sources.mjs`、修改 `tools/sync-persona.mjs` 为兼容入口、本报告、`docs/run-20261205.md` 的 P0 追加记录。

选择脚本而非 symlink：Windows 无需链接权限，clone 后能直接运行，生成文件保持普通文件。

- `AGENTS.md` 为 persona 源；`.dsh/skills/xiaomai-record/SKILL.md` 为 skill 源。一次运行同时生成并分别比对，persona 反向解析逐行检查，skill 按字节比对。
- `--check` 只读，任一不一致退出 1；旧 `node tools/sync-persona.mjs --check` 命令继续可用，但同时检查 skill，避免遗忘第二份。
- `--self-test` 先检查实际副本，再在系统临时目录分别改坏生成 persona、skill。每种漂移须退出 1，验证检查模式不写文件，再验证写入模式修复、与原夹具逐字节相等。正式源和副本不受负向测试影响。

```text
node tools/sync-sources.mjs --self-test
persona identical: true (3133 characters)
skill identical: true (2824 bytes)
identical: true
preset-source/xiaomai/cordis.patch.yml: negative drift identical: false, exit 1; read-only check + repair PASS
preset-source/xiaomai/skills/xiaomai-record/SKILL.md: negative drift identical: false, exit 1; read-only check + repair PASS

node tools/sync-sources.mjs
persona identical: true (3133 characters)
skill identical: true (2824 bytes)
identical: true

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==
```

```text
node eval/run.mjs
== 通过 31/31（100%），失败 0 ==
EXIT=0 WALL_SECONDS=216.52
ranAt: 2026-12-05T08:55:28.829Z

node tools/sync-persona.mjs --check
node tools/sync-sources.mjs --check
两条均输出：
persona identical: true (3133 characters)
skill identical: true (2824 bytes)
identical: true

前后 SHA-256：protectedFiles=26, changed=[]
mock/db == pre-run fixture: true (5 files)
```

26 个保护文件包括 5 个业务 JSON、14 篇知识、语料、AGENTS、spec、源 skill、生成 skill、生成 persona 和 eval overlay；第二批跑前后均无变化。结果逐条检查为 31/31，无重试筛分；本 runner 不产出 runId，以 ranAt 和事件流作为本次标识。两批结果另存临时回滚目录的 `batch1-results.json`、`batch2-results.json`，当前 `eval/out/results.json` 对应第二批。

同步脚本由原 112 行改为 3 行兼容入口 + 116 行统一脚本；生成 persona 3133 字符、skill 2824 字节，本轮同步未改变正式生成内容。P0 两批验收完成。

## 未执行范围

P1 的并发隔离、职责拆分和卡片重构，以及 P2 的文档压缩、mock 完整取舍及注释整理均未执行，因为当前授权仅 P0。没有宣称性能提速，也没有调整模型配置救分。mock 仅接入共享契约检查，其知识库工具业务实现仍非桌面插件的替代品。

## P1 第 1 批：串行跑测工作区隔离

后续用户批准 P1 第 1 批；上节是 P0 收尾时的范围记录。本批仅改 5 个源文件（含文档）：

| 文件 | 改动 |
|---|---|
| `eval/run.mjs` | 用私有 cwd 启动每例独立 dsh 会话；删除正式数据库的 restore 写回；记录 runId、workspace、sessionId 和输入哈希 |
| `eval/workspaces.mjs`（新增） | 每次运行创建固定输入快照，各例复制独立业务数据、AGENTS、spec、skill、知识库；既有种子仅写入对应副本 |
| `eval/check-isolation.mjs`（新增） | 在桌面 dsh 内嵌运行时调用真实插件，验证隔离及失败场景，不调用模型 |
| `docs/optimization-20261205.md` | 本节结果与对照 |
| `docs/run-20261205.md` | 追加跑测记录 |

仍为串行，未加入并发、未拆插件、未改卡片。插件本来就按 Session 的 workingDirectory 取 `mock/db`，因此不需要新增环境变量或改变插件规则。模型、路由、推理档、overlay、业务契约与判分断言全部沿用。

### 隔离方式及证据位置

- 运行开始将允许的输入复制到系统临时目录的 `template/`，逐文件比对 SHA-256，检测快照时发生的变化。拒绝输入中的符号链接，不链接回正式业务数据。
- 每例从同一个 template 复制 `cases/<id>/`，独立 `mock/db`；c20、recentFeedings、recentDiapers 的种子格式与数量保持原样。禁止路径穿越和重复 ID。
- 每例仍新建 dsh 进程、不传续接会话参数。检查事件流中的真实 sessionId 不重复、真实 cwd 等于私有目录，并将两者写入汇总。隔离检查不满足时该例失败。
- 正式 `mock/db` 仅作为快照输入，不再被 restore 或工具写入。收尾重新比较源与 template；若出现变化则报错，不用旧快照覆盖现有源文件。
- 临时目录、失败数据与 manifest 保留，方便核查。事件流改为 `eval/out/isolated/<runId>/runs/<id>.jsonl`，该运行完整汇总放在旁边的 `results.json`；`eval/out/results.json` 仍是最近一次汇总。此前 `eval/out/runs/`、`eval/out/fixture/` 的历史产物未删除，也不再作为本批结果依据。

### 验证

```text
node --check eval/run.mjs
node --check eval/workspaces.mjs
node --check eval/check-isolation.mjs
均退出 0

node eval/check-isolation.mjs
isolation checks: 11/11; source unchanged: true; no model calls
```

11 项包含初始字节一致、危险/重复路径、真实写入互不串用、真实查询隔离、真实修改隔离、非法参数零变更、三类种子隔离、失败子进程保留私有证据、真实知识库检索、源漂移检测及模板/源终检。源漂移负向测试仅修改临时夹具，不修改正式 AGENTS。

```text
node eval/run.mjs c01 c20 c23 c27
== 通过 4/4（100%），失败 0 ==
EXIT=0 WALL_SECONDS=32.54
runId: xiaomai-eval-7aeI7y

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==

node tools/sync-sources.mjs --check
node tools/sync-persona.mjs --check
两条均 persona identical: true、skill identical: true、identical: true
```

```text
node eval/run.mjs
== 通过 31/31（100%），失败 0 ==
EXIT=0 WALL_SECONDS=234.11
runId: xiaomai-eval-SUcsWJ
ranAt: 2026-12-05T09:26:44.334Z

逐条核对：passed=31,total=31,uniqueSessionIds=31
privateCwdVerified=true,privateStoredRecordsVerified=true
expectAndCheckUnchanged=true
保护文件：protectedFiles=36,changed=[]
```

全量仅执行一次，无 replay、无失败重跑筛分。核对每例事件流 sessionId 和 cwd、工具返回记录在私有数据库真实存在，汇总中的 expect/check 与现有语料一致。保护范围涵盖正式 5 个业务 JSON、知识正文、spec、AGENTS、skill/preset、插件、overlay、语料及 mock/tools，36 个文件 SHA-256 与本批开始完全一致。判分函数 `judge` / `matchCall` 与备份逐字相同。

另在临时夹具中固定 Date.now，以原跑测代码与新模块分别播种，c20、recentFeedings、recentDiapers 三类输出逐字节一致（3/3），没有把测试时钟或种子写进正式数据。

| 指标 | 本批前 | 本批后 |
|---|---:|---:|
| eval/run.mjs | 396 行 | 327 行 |
| eval/workspaces.mjs | 无 | 104 行 |
| eval/check-isolation.mjs | 无 | 156 行 |
| 正式 mock/db 的跑测写回 | 每例 restore、播种、业务写入，最后 restore | 0（只读输入） |
| 会话、数据目录 | 独立会话，共享数据目录 | 31 个独立会话、31 个独立数据目录 |
| 全量 live | P0 第二批 31/31，216.52 秒 | 31/31，234.11 秒 |

该批解决隔离，不是提速；wall time 包含服务延迟，不宣称性能收益。并发 3–4 和 ≤60 秒目标仍留给第 2 批。原 runner 的进程失败/超时归因及失败退出码问题也留给第 2 批，本批判定全绿依据为逐项结果、实际事件流与文件核对，并非仅看退出码。第 2 批尚未实施。

本批回滚副本及保护文件哈希：`C:/Users/11423/AppData/Local/Temp/xiaomai-p1-batch1-2hTGab`。未读取或修改相邻项目及归档。

## P1 第 2 批：有界并发与进程故障归因

用户批准后执行，本批仅改 4 个源文件（含文档）：

| 文件 | 改动 |
|---|---|
| `eval/run.mjs` | 并发任务池、CLI 参数校验、进程超时与异常归因、原始 stdout/stderr 保留、失败退出码 |
| `eval/check-isolation.mjs` | 保留原 11 项检查，增加并发顺序/上限、参数、进程故障、超时回收和实际 runner 失败退出检查 |
| `docs/optimization-20261205.md` | 本节结果与性能对照 |
| `docs/run-20261205.md` | 追加本批验证记录 |

### 行为与使用方式

- `node eval/run.mjs` 默认并发 3；`--jobs 1` 串行，`--jobs 4` 使用本批实测达到性能目标的并发数；上限 4，拒绝非法参数和未知用例 ID。
- `--timeout-ms 240000` 为默认每例超时，可显式调整。启动失败、非零退出、信号退出、超时、缺少 `final`、非 completed 的结束原因均判失败；超时后终止子进程并等到 close 才释放名额。
- 结果按原语料顺序输出到 JSON，控制台按实际完成顺序显示。任何用例失败或源输入漂移，runner 退出 1；不自动重试，不从失败中筛选成绩。
- 沿用第一批的独立会话、私有 cwd 和每例独立业务数据；每例保存原始 `.stdout.txt`、`.stderr.txt`、事件 `.jsonl`。异常证据与临时工作区保留。
- 模型、路由、推理档、overlay、插件及种子逻辑均未改；`judge` / `matchCall` 与本批备份逐字相同，未改语料 expect/check。

### 验证命令与结果

```text
node --check eval/run.mjs
node --check eval/check-isolation.mjs
均退出 0

node eval/check-isolation.mjs
isolation checks: 16/16; source unchanged: true; no model calls

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==

node tools/sync-sources.mjs --check
persona identical: true (3133 characters)
skill identical: true (2824 bytes)
identical: true
```

新增基础设施检查使用真实子进程验证启动失败、退出 7、原始输出保留、缺少完成标记、超时后进程已回收；以不同延时的任务验证并发 1/3/4 上限及结果顺序。另用明确标记的合成 CLI 调用实际 runner，分别模拟进程异常、断言失败、超时，三次 runner 均退出 1。合成证据 runId 为 `xiaomai-eval-8zAfpy`、`xiaomai-eval-bnolWy`、`xiaomai-eval-nFI9Oh`，只计基础设施检查，不计 live 成绩。

| live 命令 | passed/total | wall time | peakActive | runId |
|---|---:|---:|---:|---|
| `node eval/run.mjs --jobs 3 c01 c20 c23 c27` | 4/4 | 18.250 秒 | 3 | `xiaomai-eval-L1THaH` |
| `node eval/run.mjs --jobs 3` | 31/31 | 82.458 秒 | 3 | `xiaomai-eval-9INLfk` |
| `node eval/run.mjs --jobs 4` | 31/31 | 58.827 秒 | 4 | `xiaomai-eval-TVJYRA` |

三次均为实际 dsh live、退出 0，无 replay、无自动重试。两次全量分别完成于 `2026-12-05T09:52:17.423Z`、`2026-12-05T09:53:30.739Z`。原始完整输出见各自 `eval/out/isolated/<runId>/runs/`，完整汇总为同目录 `results.json`；最近汇总 `eval/out/results.json` 对应并发 4。

```text
逐例核对（两次全量各自）：
passed=31,total=31,uniqueSessionIds=31
privateCwdVerified=true,privateStoredRecordsVerified=true,recordsChecked=20
expectAndCheckUnchanged=true,rawEventsMatch=true
所有子进程 exitCode=0、timedOut=false，final.reason.kind=completed
保护文件：protectedFiles=37,changed=[]
judgeAndMatchUnchanged=true
```

37 个保护文件在上一批 36 个的基础上增加 `eval/workspaces.mjs`，包含全部正式业务数据、知识正文、spec、AGENTS、skill/preset、插件、overlay、语料及 mock/tools。原始 stdout 解析后的事件与保存的 JSONL 一致；带 record 的 20 次工具结果逐个与对应私有数据库核对。未访问相邻项目及归档。

### 改前后对照

| 指标 | 第 1 批串行基线 | 第 2 批 |
|---|---:|---:|
| 全量 live | 31/31 | 并发 3、4 各 31/31 |
| wall time | 234.11 秒 | 并发 3：82.458 秒；并发 4：58.827 秒 |
| 会话/业务目录隔离 | 每例独立 | 每例独立，保持不变 |
| 正式业务数据写回 | 0 | 0 |
| eval/run.mjs | 327 行 | 409 行 |
| eval/check-isolation.mjs | 156 行 | 229 行 |
| 静态注入/输入契约 | persona 3133 字符；skill 2824 字节；spec 1 份 | 均未变 |

并发 4 本次达到 ≤60 秒目标，较上述串行实测耗时减少约 74.87%（约 3.98 倍速度）；并发 3 本次未达到 60 秒。服务延迟会波动，该对照是实际运行记录，不是持续性能保证。默认保留 3，可通过 `--jobs 4` 使用本次验证的目标配置。

本批回滚副本与保护哈希保存在 `C:/Users/11423/AppData/Local/Temp/xiaomai-p1-batch2-y3Y4u6`。第 2 批收尾；插件职责拆分、卡片重构及 P2 均未执行，等待后续批次授权。

## P1 第 3 批：抽离存储与时间（live 验收未全绿）

本批实现已完成，**尚未通过整批验收**：完整 live 为 30/31，c06 未调用工具却声称记下了；同轮换回本批前的 index.js 做对照，也复现相同失败。没有修改人设、模型配置或断言来救分，没有把后续单跑成绩拼入全量。

### 文件与改动

本批恰好 5 个工作区源文件（含文档），未新增依赖：

| 文件 | 范围 | 行数：改前 → 改后 |
|---|---|---:|
| `dsh-plugin-xiaomai/index.js` | 删除迁出定义，改为引用 storage/time；保留其余业务逻辑及注册 | 535 → 372 |
| `dsh-plugin-xiaomai/storage.js`（新增） | 会话目录、集合 JSON 读写、显式 ID 前缀 | 无 → 60 |
| `dsh-plugin-xiaomai/time.js`（新增） | now 哨兵、+08:00 格式、参数时间归一化、查询区间 | 无 → 109 |
| `docs/optimization-20261205.md` | 本节结果及验收阻碍 | 追加 |
| `docs/run-20261205.md` | 追加实测命令与 runId | 追加 |

迁移函数体和常量保持原样，不调整时间区间语义、缺省单位、存储格式、删除过滤、修改限制或返回结构。index 仍有 372 行，尚未达到最终 ≤150 行目标；查询汇总、记录业务与工具注册的继续拆分留到后续批次。client/knowledge 未改，未宣称已达到整个 P1 的单文件行数目标。

### 代码及离线验证

```text
node --check dsh-plugin-xiaomai/index.js
node --check dsh-plugin-xiaomai/storage.js
node --check dsh-plugin-xiaomai/time.js
均退出 0

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node eval/check-isolation.mjs
isolation checks: 16/16; source unchanged: true; no model calls

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==

node tools/sync-sources.mjs --check
persona identical: true (3133 characters)
skill identical: true (2824 bytes)
identical: true

node tools/check-recall.mjs
== 16/16 命中预期 ==
```

额外的新旧行为对照在系统临时目录运行 `check-equivalence.mjs`，由 Node spawnSync 以 `ELECTRON_RUN_AS_NODE=1` 启动本机 dsh Electron（带 `--expose-internals`），使用真实 SDK、不调用模型：

```text
baseline equivalence checks: 11/11; real dsh runtime; no model calls
```

11 项覆盖：8 个导出函数体及私有 startOfDay 与基线一致；相对/绝对/非法时间及错误一致；顶层/patch 归一化不改输入；跨午夜、月末、闰年、年末的所有 range 一致；会话目录与无 agent 的回退目录一致；四个 ID 前缀与未知集合报错一致；缺文件/写入字节/读回一致；损坏 JSON 仍报错；所有注册输入、输出 schema 及 JSON render 一致；四类真实写入及单位一致；查询汇总、精确修改及不可修改字段限制一致。固定时钟与随机数仅用于该临时对照进程，不注入正式插件或 live 跑测。

隔离检查中的三次合成故障证据为 `xiaomai-eval-bsmVuX`、`xiaomai-eval-0CtxXh`、`xiaomai-eval-56SfWU`，只计离线检查，不计 live。

### 全部 live 结果（含失败）

| 代码/命令 | passed/total | wall time | 退出码 | runId |
|---|---:|---:|---:|---|
| 拆分版：`node eval/run.mjs --jobs 4` | 30/31 | 90.861 秒 | 1 | `xiaomai-eval-mHzci9` |
| 拆分版：`node eval/run.mjs --jobs 1 c06` | 0/1 | 4.837 秒 | 1 | `xiaomai-eval-VXd5Nj` |
| 本批前 index.js 对照：同一条 c06、同一命令 | 0/1 | 6.303 秒 | 1 | `xiaomai-eval-mLTU7e` |

完整 live 完成于 `2026-12-05T10:05:53.794Z`。唯一失败输入为「喂了一点奶粉，他不太想喝」，期望 register_feeding(kind=formula)，不填 amountMl。实际调用数组为空，却回复「记下了：18:04 配方奶，量没写」。定向重现仍是空调用；旧版对照同样空调用，却回复「记下了：18:12 配方奶（毫升数没填）」。这违反已有“没写成就不要说记下了”，但失败不依赖本次拆分，且没有进入业务执行函数；当前证据不足以通过修改 storage/time 解决。

旧版对照仅临时替换本批已授权修改的 index.js，使用 try/finally 恢复，恢复后的 SHA-256 与拆分版完全一致。其他文件、模型/路由/推理档、overlay、语料和私有数据隔离方式未变。对照详情及代码哈希保存在回滚目录的 `baseline-c06-result.json`；不会把该对照冒充拆分版成绩。没有继续重复全量等待绿色结果。

完整 live 的证据核查：31 个真实 sessionId 各不相同，cwd 各自对应私有目录；19 个带 record 的调用结果与各自私有数据库相同；原始 stdout 与事件 JSONL 一致；所有进程退出 0 且 final=completed，没有超时，runner 因 c06 断言失败正确退出 1；expect/check 与原语料逐项一致。c06 私有业务文件与 template 逐字节一致，确实零写入。

所有运行保留在 `eval/out/isolated/<runId>/`。最近 `eval/out/results.json` 对应最后一次旧版 c06 对照；评估拆分版全量请使用 `eval/out/isolated/xiaomai-eval-mHzci9/results.json`，不覆盖失败证据。

### 边界与未完成项

源文件全量哈希对照：55 个既有文件中，仅 index.js 和本批两份文档变化，另外新增 storage.js/time.js；其余 **52 个文件 SHA-256 不变**，无文件删除。正式业务数据、知识正文、spec、AGENTS、skill/preset、模型配置、语料、runner、契约、client 均未改；未访问相邻项目或归档。

本次 90.861 秒未达到此前并发 4 实测的 60 秒目标，不宣称性能保持达标。代码等价及离线检查通过，live 仍有未解决的模型漏调用，**本批验收未通过**；不扩大到人设或模型行为修复，不开始下一批。回滚副本、全量源哈希、可复跑的对照脚本及其输出保存在 `C:/Users/11423/AppData/Local/Temp/xiaomai-p1-batch3-DKlzS3`。

## c06 漏调用专项修复（用户确认后执行）

用户确认最小方案后执行，未开始下一批。修改范围恰好 4 个工作区源文件（含文档）：`AGENTS.md`、脚本生成的 `preset-source/xiaomai/cordis.patch.yml`、本报告、`docs/run-20261205.md`。插件、schema、runner、语料、模型配置均未编辑。

### 原因与改动

诊断依据为原三次失败：事件流只有文本而无 tool_call，进程正常完成、零写入；旧版 index 对照仍失败。相同合法参数不填 amountMl 可通过契约，之前也有成功记录。因此失败定位到模型决策阶段；“缺少明确的模糊量喂养执行示例”是待验证解释，不能当作已读到模型内部原因。

仅在硬纪律 2 的可选字段规则后增加 96 字符：

> 喂养已经发生、种类明确时，“一点/几口/没说毫升”只表示 amountMl 缺失：仍须调用 register_feeding，不折算数量，原话放 note；工具返回 ok:true 后再确认。

通过 `node tools/sync-sources.mjs` 同步生成 persona：3133 → 3229 字符；skill 仍为 2824 字节且未变。去掉该句后的 AGENTS 和生成 persona 分别与已记录的修复前 SHA-256 相同，确认没有改其他人设内容；未更改缺必填先澄清、医疗拒答或时间纪律。

### 实测：预先固定次数，不筛分

| 命令 | passed/total | wall time | runId |
|---|---:|---:|---|
| `node eval/run.mjs --jobs 1 c06`，第 1 次 | 1/1 | 7.293 秒 | `xiaomai-eval-I8fgkp` |
| 同上，第 2 次 | 1/1 | 5.942 秒 | `xiaomai-eval-vVRod0` |
| 同上，第 3 次 | 1/1 | 6.287 秒 | `xiaomai-eval-GUrm90` |
| `node eval/run.mjs --jobs 4 c04 c21 c22 c23 c24` | 5/5 | 13.273 秒 | `xiaomai-eval-z8o1zb` |
| `node eval/run.mjs --jobs 4`，全量仅一次 | 31/31 | 95.341 秒 | `xiaomai-eval-XGDYY7` |

全部是实际 dsh live，全部退出 0，不是 replay。全量完成于 `2026-12-05T10:39:49.195Z`。定向 c06 三次均实际 register_feeding(kind=formula, happenedAt=now)，均不含 amountMl，工具返回 ok:true 后才出现“记下了”。五条边界覆盖辅食模糊量、缺种类、裸数值歧义、绿便混合诊断及发烧拒答；c21/c22 无工具调用，c24 无工具调用，未放宽边界。

```text
node tools/sync-sources.mjs
node tools/sync-sources.mjs --check
persona identical: true (3229 characters)
skill identical: true (2824 bytes)
identical: true

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==
```

五次运行事件核对均与原始 stdout 一致，正常 final=completed，无超时/进程异常；结果 expect/check 与原语料相同。全量 31 个真实 sessionId 和私有 cwd 独立，20 个带 record 的工具结果与私有业务文件逐一一致。全量 c06 note 保留整句「喂了一点奶粉，他不太想喝」，amountMl 缺失，确实落库；当前 results.json 对应该全量。

### 证据限制与残留表现

- 第一次 note 为「喂了一点，不太想喝」，第二次为「喂了一点，不太想喝（未说毫升数）」，第三次及全量为整句。核心描述保留，但前两次不是整句逐字保留。一次额外的“note 必须等于整句”人工断言因此失败；原语料检查未改，也没有用补跑替换它。不能把核心用例通过扩张成“备注逐字保留已彻底解决”。
- 成功回复仍有额外追问，个别回复超过一行；全量 c23 还有三次知识检索。这些是现有 check 未覆盖的表现，本轮未扩大修复，不宣称所有风格纪律已满足。
- 本轮初始临时备份 `xiaomai-c06-fix-483HW8` 及前几次 live 临时工作目录在收尾时已不可读取，原因未确定；没有将其写成“可回滚点仍存在”。前三次 c06 的私有文件曾在目录消失前核对过，收尾不可复查；边界用例仅有持久事件/返回记录可查。全量的 31 个私有目录仍可读取，并已核验 20 个 record。所有事件、原始输出、逐次 results 仍在仓库 eval/out/isolated 中。
- 无法复核初始完整 57 文件哈希表，未宣称全工程前后零漂移。可复核的运行快照包含 23 个输入：五次输入完全一致、与收尾源一致；与修复前快照相比只有 AGENTS 变化，另外 22 个输入（含正式 5 个业务 JSON、14 篇知识、spec、skill）不变。语料 SHA-256 与修复前记录一致；人设与生成 persona 均验证只增加批准的一句。收尾源哈希留在 `eval/out/isolated/xiaomai-eval-XGDYY7/c06-fix-audit.json`。
- 全量 95.341 秒未达到 ≤60 秒目标；提示词改善不保证后续每次模型都调用工具。未反复全量等待达标，未改模型/推理档救分。

本次 c06 专项所约定的三次定向、边界和完整 live 功能验收均通过，P1 第 3 批拆分后的全量功能回归恢复到 31/31；原失败证据和上节历史结论保留。性能目标仍未达标，未开始下一批，未读取或修改相邻项目及归档。

## P1 第 4 批：记录与查询职责拆分

- 范围恰好 5 个源文件（含两份报告）：index.js、新增 records.js/query.js、本报告及另一份跑测记录。index 372→141 行；records 72 行、query 168 行。7 个迁移函数体逐字一致，未改选择、汇总、单位或修改限制。
- `node --check` 三个模块、`node tools/check-contract.mjs --self-test`（8 个完整契约一致、78/78、负向漂移退出 1）、`node eval/check-isolation.mjs`（16/16）、`node tools/check-recall.mjs`（16/16）、知识 lint（14 篇、0 error/0 warn）、`node tools/sync-sources.mjs --check` 均通过。
- 实际 `node eval/run.mjs --jobs 4`：31/31、77.938 秒、退出 0，runId `xiaomai-eval-1ZBX98`。每条独立会话/目录，正式输入未变；耗时仍未达 60 秒，不以调模型救分。完整事件见 `eval/out/isolated/xiaomai-eval-1ZBX98/`。
- 回滚与审计保存在 `eval/out/optimization/P1-4-safe/`。首次生成备份因 Windows 分隔符排除失效已中止，未用于验收；自动审批拒绝清理该生成目录，留在 eval/out/optimization/P1-4，不冒充有效备份。没有访问相邻项目、归档或 holdout。下一批只收拢工具定义。

## P1 第 5 批：工具定义归位

- 4 个文件：index.js、新增 tools.js、两份报告。index 141→55 行，只保留注册、契约校验与公共执行管道；tools 90 行集中输出视图和 handler。添加工具在 spec 声明输入并在 tools.js 提供 handler，无需再手写输入 schema 或修改注册循环。原输出 schema、JSON render 和执行顺序保持不变。
- 语法、契约 8 个完整 schema/78 个非法输入/负向漂移、隔离 16/16、召回 16/16、lint 14 篇 0/0、persona/skill 同步均通过。
- `node eval/run.mjs --jobs 4` 实际 live 31/31，75.285 秒，退出 0，runId `xiaomai-eval-aKD3IN`；独立会话与正式输入未变。未达到 ≤60 秒目标。回滚/哈希见 `eval/out/optimization/P1-5/`，事件见该 runId 的 isolated 目录；未动知识正文、语料、模型配置或相邻项目。下一批拆开知识解析与索引。

## P1 第 6 批：知识解析与检索拆分

- 4 个文件：knowledge.js、新增 knowledge-text.js、两份报告。原 468 行拆成 287/185 行；缓存、I/O、打分留在 knowledge，解析、切块、切词及摘要归入纯函数模块。同步补上 MAX_CHUNK 与 250–600 字符规范的耦合注释；K1 保留原值并说明无选值实验，不虚构最优结论。
- 新旧直接输出对照 71/71：19 组查询 × topK 1/5/10，加 14 篇全文，分数/排序/摘要完全相同。语法、契约 78/78、隔离 16/16、召回 16/16、lint 14 篇 0/0、persona/skill 同步全绿。
- 实际 `node eval/run.mjs --jobs 4`：31/31、70.218 秒、退出 0，runId `xiaomai-eval-qV28z0`。仍未达到 ≤60 秒，不调模型救分。回滚、71 项对照及哈希见 `eval/out/optimization/P1-6/`；未改知识正文或语料。下一批只做卡片规格表及等价验证脚本。

## P1 第 7 批：声明式卡片与事件/渲染对照

- 4 个文件：client.js、新增 tools/check-client.mjs、两份报告。client 437→299 行（减少 31.6%）；记录及全文卡片采用字段规格表 + 通用构造器，查询/更正/检索保留专用覆盖。中英字典按键并列、汇总计数与槽位注册去重，样式与文案保持不变。Host 文件也全部 ≤300 行，index 55 行。
- `node tools/check-client.mjs --baseline eval/out/optimization/P1-7/before/dsh-plugin-xiaomai/client.js`：335/335 渲染树（含样式/文案/时间/备注）及事件归约一致。覆盖 8 个工具 × 4 种翻译模式 × 10 种状态、5 组真实形状的 tool/call 序列（含去重、子调用排除、多记录汇总）；前后 JSON 留在 eval/out/client-snapshots。属于离线等价，不冒充浏览器截图或模型成绩。
- 语法、契约 78/78、隔离 16/16、召回 16/16、lint 14 篇 0/0、同步检查全绿。实际 `node eval/run.mjs --jobs 4`：31/31、94.485 秒、退出 0，runId `xiaomai-eval-NdBJFd`。独立会话与正式输入未变；未达 60 秒目标。
- P1 功能/拆分/卡片目标完成，持续 ≤60 秒性能目标未保证，不靠调模型或重跑筛分。回滚/哈希见 eval/out/optimization/P1-7。按用户授权继续 P2，下一批只整理三份 README 与报告。

## P2 第 1 批：README 分工与过时说明清理

- 恰好 5 个文件：根 README、eval/README、插件 README、两份报告。根文档只留定位/目录/安装/验收；eval 专讲参数、隔离、判分、证据；插件专讲模块与 Host/Client 机制。删除重复安装验证、过时 defineTool 输入 DSL 和 30 条/正式库 restore 说法。mock 明确为 check-contract 消费的契约参考，非桌面验收实现。
- 字节：根 14005→4928（-64.8%），eval 4225→4247（+0.5%，补隔离/失败/路径），插件 6821→4174（-38.8%）。22 个本地链接目标均存在。文档没加载进 runner 的模型输入，未改行为配置。
- 契约 78/78、同步、lint 0/0、召回 16/16、卡片 335/335 均通过；额外篡改卡片标签的生成夹具被 check-client 检出并退出 1。实际 `node eval/run.mjs --jobs 4`：31/31、84.658 秒、退出 0，runId `xiaomai-eval-ZTn8Mk`。未达 60 秒目标，不筛分补跑。
- 回滚/哈希见 eval/out/optimization/P2-1；未触碰知识正文/语料/相邻项目。下一批压缩踩坑录和历史流水、去掉 taxonomy 的旧时间口径。

## P2 第 2 批：踩坑录、历史证据与时间口径去重

- 恰好 5 个文件：docs/pitfalls.md、docs/run-20261203.md、spec/intent-taxonomy.md、两份报告。pitfalls 39568→33561 字节；34 条出处逐字节一致、编号/顺序不变（P33/P34仍在第二节末尾）。全部 ≤600 字符，9条400–600，其余保留短述，不为凑下限填字。P10误写“偏稀→soft”已纠为watery，P15不再泛化禁记症状可检索，当前行为引用AGENTS。治理定义只留真源表，历史任务书/日志保留当时事实。
- 历史日志32974→19036字节：保留全部9个原代码块、113行原表格及顺序，结论/失败/原始ID/路径/未验证项保留，流程转结论与证据表。taxonomy6382→5146字节：删会话NOW自行换算等过时副本，时间/医疗边界改引用AGENTS，八类意图标题不再误称七类。未改AGENTS、persona或语料。
- 契约78/78、同步、lint14篇0/0、召回16/16、卡片335/335、本地24个链接目标检查均通过。

| 本批实际live | passed/total | wall秒 | runId |
|---|---:|---:|---|
| 首次全量 | 30/31 | 81.833 | xiaomai-eval-Z9RvcT |
| c02 当前文档对照1 | 1/1 | 7.052 | xiaomai-eval-ksMsON |
| c02 改前文档对照1 | 1/1 | 7.360 | xiaomai-eval-C4stQk |
| c02 当前文档对照2 | 1/1 | 6.487 | xiaomai-eval-6PgjcW |
| c02 改前文档对照2 | 1/1 | 7.154 | xiaomai-eval-RekwvA |
| 预先声明仅一次全量确认 | 31/31 | 81.509 | xiaomai-eval-3YmaIy |

- 首次失败c02：无任何工具调用，却直接回复“记下了：09:30 配方奶 100ml”，私有库零写入，runner正确退出1。固定当前/旧文档交替各2次对照全部通过，不能据此宣称缺陷根除，也未证明与本批有关。对照仅暂换本批3个文档，finally逐字节恢复；无改prompt、模型/路由/推理档或判分救分。之后只做一次全量确认，未把单条成绩拼成全量，首轮失败原样保留。
- 最后全量31/31退出0；正式输入未漂移，31独立会话、20个record与私有文件一致。81.509秒仍未达60秒。完整失败/对照/确认事件均在对应runId的isolated目录；比较和回滚见eval/out/optimization/P2-2。继续P2最后一批注释与规范对齐，保留间歇漏调用为未根除项。

## P2 第 3 批及收尾：规范、注释与最终验证

- 恰好5个文件：docs/knowledge-style-guide.md、mock/tools.mjs、dsh-plugin-xiaomai/cordis.patch.yml、两份报告。mock/bundle只改注释，去掉易过期工具数量并明确契约参考定位，去注释后可执行文本与本批前逐字相同。规范区分自研700原文字符切片和历史面板800配置，纠正“短节都会合并、标题只跟第一片”的失实描述；lint的非空白长度不等于分块原始长度，不保证每节永远一块。
- MAX_CHUNK耦合与K1注释已在P1第6批完成：保留1.2/0.75以保持既有排序，无选值实验不编“最优参数”出处。未调整检索分数、阈值或知识正文。
- 验证命令：node --check mock/tools.mjs；node tools/check-contract.mjs --self-test（8工具完整契约一致，78/78，maxLength漂移退出1）；node tools/sync-sources.mjs --self-test（persona/skill均identical，两类生成漂移均退出1并修复）；node eval/check-isolation.mjs（16/16，合成异常均退出1）；node tools/check-recall.mjs（16/16）；node tools/lint-knowledge.mjs knowledge（14篇0error/0warn）；node tools/check-client.mjs --baseline eval/out/optimization/P1-7/before/dsh-plugin-xiaomai/client.js（335/335），全部退出0。
- node mock/tools.mjs list输出8项；query_history只读调用返回ok:true、range:today、count:0、records:[]。首次直接PowerShell传JSON因参数引号被剥离返回JSON解析错误、退出1；通过Node spawnSync的结构化argv再次调用成功。只修命令传参，未改mock的解析或业务实现。原始成功输出在eval/out/optimization/P2-3/mock-query.stdout.txt。
- 最终实际 node eval/run.mjs --jobs 4：31/31，80.144秒，退出0；runId：xiaomai-eval-rBKfV5。31例真实独立会话、正式源未变，事件、stdout/stderr、汇总均在eval/out/isolated/xiaomai-eval-rBKfV5/。没有用离线/replay代替live，没有跑holdout。

### 最终规模与证据

| 指标 | 任务起点/历史参考 | 当前实测 |
|---|---:|---:|
| 插件入口index.js | 原712行；本轮续作起点372 | 55行，仅注册与公共执行管道 |
| knowledge.js | 468行 | 287行 + knowledge-text185行 |
| client.js | 437行 | 299行，减少31.6% |
| 插件单文件上限 | 多个>300行 | 10个JS全部≤300行 |
| 输入标量契约维护来源 | spec/DSL/常量/mock多处 | spec一份，运行时派生，mock共用校验 |
| persona | c06修复前3133字符 | 3229字符，源码/生成物一致；本轮续作未改 |
| 工具输入JSON | 任务书约6693，未独立重测 | 4702字符，JSON.stringify(spec.tools) |
| 按需skill | 2824字节 | 2824字节，未改 |
| 实际串行/并发全量 | P1串行234.110秒，31/31 | 最终并发4为80.144秒，31/31；未达≤60秒 |

文档只统计任务点名的六份，报告/新规范说明不是删减收益：

| 文件 | 本次P2前字节 | 最终字节 |
|---|---:|---:|
| README.md | 14005 | 4928 |
| docs/pitfalls.md | 39568 | 33561 |
| docs/run-20261203.md | 32974 | 19036 |
| spec/intent-taxonomy.md | 6382 | 5146 |
| eval/README.md | 4225 | 4247 |
| dsh-plugin-xiaomai/README.md | 6821 | 4174 |
| 合计 | 103975 | 71092（减少31.6%） |

- 时间口径只维护AGENTS全文，taxonomy/插件说明改引用；契约维护位置集中pitfalls真源表，README/mock引用。原任务书与历史日志的旧表述作为证据保留，不把全文grep次数冒充当前维护源数量。实际标量契约派生和完整schema自动核对是“一份执行来源”的依据。
- 34条踩坑出处及顺序不变；9条正文400–600字符，其余短条不填字，均不超过600。历史日志9个代码块、113行表格逐字与顺序保持。原始文件与逐批回滚在eval/out/optimization/<batch>/before；最终度量见final-metrics.json。
- 对续作起点的28个保护文件逐一SHA256不变：14篇知识正文、5个业务JSON、AGENTS、spec/tools、skill/preset生成物、语料、runner、workspaces与overlay。每批源变更列表含报告均≤5，无删除；未访问SlowNote、slownote-agent、归档，未安装依赖、提交Git或部署。

### 仍未解决及本轮不扩展的内容

- 持续≤60秒未达成。并发4历史仅一次58.827秒，本轮70–95秒，服务延迟/模型额外调用仍占主导；不改模型档、推理档或共享会话换数字。
- 模型偶发“没调工具却说记下了”未根除。P2第2批c02首轮30/31已保留，固定当前/旧文档各2次与后一次完整确认通过，不能据此宣称稳定性修复。c06前两次note未逐字、额外追问/多行/知识检索次数等原局限仍在；最终c14还额外写了一条diary，当前check未禁止，因此31/31不代表零额外写入。本轮不改断言或追加行为提示掩盖它。
- 卡片证据为完整React渲染树/样式与事件等价，未运行本轮桌面像素截图验收；枚举标签仍中文。未测多轮或新holdout，不冒充已测。
- 首次备份排除失效产生的eval/out/optimization/P1-4为无效生成目录，清理曾被自动审批拒绝，保留未使用；有效回滚从P1-4-safe开始。没有永久删除或绕过拒绝。

P1职责拆分/声明式卡片与P2文档/注释整理均已完成；当前功能与离线检查通过，上述性能和模型概率性问题明确保留。逐批全部live（包括失败）在前文可追溯，不合并或抹掉失败成绩。

## 剩余目标收尾：性能诊断与独立预算门槛

用户要求核对并执行所有剩余项。对照原优化任务书，P0 两批、P1 七批与 c06 专项、P2 三批均已有完整记录；未达到的是 P1-1 全量 ≤60 秒，未另设 P3。已有偶发漏调用与额外写入只列为行为局限，不借本轮重写人设或判分。

本批 5 个源文件（含报告）：eval/run.mjs、新增 tools/check-performance.mjs、eval/README.md、两份运行/优化报告。只补只读计时与独立性能门槛，未调整模型、推理、路由、工具开关、会话隔离、业务逻辑或语料。runProcess 用单调时钟记录事件到达毫秒数，并用 UTF-8 流解码处理跨块汉字；原始 stdout、事件、错误和完成判定保留。预算脚本分别给出功能、隔离和性能判定，超 60000ms 退出 1，不把功能通过冒充性能通过。

先做固定 c01/c26 两条 live 诊断，再做同两条编译缓存试验；不是完整 31 条成绩。无缓存 runId xiaomai-eval-0V5W9M：会话建立 4722/4605ms，退出收尾 127/196ms；有缓存 xiaomai-eval-XrJLc2：5607/7225ms，收尾 4594/135ms。缓存未显示收益，未接入、不修改 dsh。缓存只存编译结果，不共享业务数据，但本轮最终运行仍不用新增缓存。无缓存 c01 的首个模型步骤约 11 秒，说明服务往返也有波动；不把会话到 final 全部归为模型耗时。原始输出、计时在 eval/out/optimization/P1-performance/，timings-no-cache.json 保留原始基线，timings-cache.json 是试验，timings-before.json 已被试验覆盖，不作为无缓存证据。

旧最终全量 rBKfV5 的单例工作量为 303958ms，并发 4 时在固定这些耗时条件下的下限为 75990ms，距实际 80144ms 只余约 4.154 秒排程空间；单改顺序不足以达到 60 秒。这个条件下限不代表未来服务延迟不能下降。

### 本批实测与剩余状态

```text
node --check eval/run.mjs
node --check tools/check-performance.mjs
均退出 0

node tools/check-performance.mjs --self-test
performance checks: 5/5; no model calls

node tools/check-contract.mjs --self-test
registered contracts identical: true (8 tools; full schemas + verbatim descriptions)
runtime invalid-input probes: 78/78; mock contract reference: PASS
negative maxLength drift: rejected (exit 1); original spec untouched

node tools/sync-sources.mjs --check
persona identical: true (3229 characters)
skill identical: true (2824 bytes)
identical: true

node eval/check-isolation.mjs
isolation checks: 16/16; source unchanged: true; no model calls

node tools/check-recall.mjs
== 16/16 命中预期 ==

node tools/lint-knowledge.mjs knowledge
== 合计 14 篇：0 个 error，0 个 warn ==

node tools/check-client.mjs --baseline eval/out/optimization/P1-7/before/dsh-plugin-xiaomai/client.js
client snapshots identical: 335/335; 8 tool cards, 4 locale modes, 10 states; 5 event sequences

node eval/run.mjs --jobs 4
== 通过 31/31（100%），失败 0 ==
wallMs=105673 jobs=4 peakActive=4
runId: xiaomai-eval-ZkEVYn
退出 0；仅执行一次全量，没有补跑筛分

node tools/check-performance.mjs
functionalPass: true
isolationPass: true
budgetPass: false
pass: false
退出 1；105673ms > 60000ms，性能未通过
```

31/31 例计时有效，原始 stdout 解析与已保存事件逐条相等，无乱码或 JSON 损失。每例真实 sessionId/cwd 独立，c06 实际 register_feeding。41 个保护文件（业务数据、知识正文、AGENTS、spec、skill/preset、插件、语料及 overlay/workspaces）与本批前逐字节一致。新增脚本 150 行；本批未改变插件或模型输入。逐批回滚、event-audit.json 和 performance-final.json 保存在 eval/out/optimization/P1-performance/。

全量平均会话建立前 6788ms、会话到 final 4867ms、final 到进程关闭 1253ms。这三段是本机观察的边界，不能把第二段都称为网络/模型时间。总工作量 404016ms；固定本次单例耗时的并发4下限 101004ms，排程空间最多 4669ms，不足以弥补 45673ms 的预算缺口。编译缓存定向试验无改善未合入。没有靠提高并发超过4、共享会话、调模型或修改 Host 获取更好数字。

| 原任务项 | 当前状态 |
|---|---|
| P0-1 契约、P0-2 同步 | 完成，完整契约/漂移检查通过 |
| P1-1 并发3–4与独立会话/数据 | 完成，隔离与live通过 |
| P1-1 ≤60秒 | **未达标**；已补诊断和独立失败门槛，不能称为优化目标完成 |
| P1-2 职责拆分、P1-3 声明式卡片 | 完成，文件规模与事件等价满足 |
| P2-1 文档、P2-2 mock取舍、P2-3注释 | 完成，证据在前文 |
| 未安排的 P3、旧holdout、多轮/像素验收 | 未运行，原任务没有追加这些阶段 |

原计划无遗漏代码批次。本批可控诊断和验收补齐；≤60秒以及模型偶发漏调用/额外调用仍未解决，不新增业务闸门、不改答案、不虚称全目标达成。下一步若继续追求≤60秒，需要在 dsh Host 启动/收尾或服务延迟层面另做优化验证；当前只有定位证据，尚无可安全合入且满足预算的实现。
