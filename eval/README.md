# 小迈 live 语料跑测

`run.mjs` 用桌面版安装包的 headless 通道执行 `corpus/cases.sample.jsonl`，读取其中的 check 判分。当前 40 条；默认执行 39 条、跳过 net 组的 c33；--net 执行 net 组及 forbidWeb:true 边界。每例独立会话、工作区和业务数据；多轮用例内部续接同一 sessionId。账号路由会消耗已登录桌面账号额度。

## 环境和命令

先按[根 README](../README.md#clone-后安装)安装 bundle。headless profile 也须安装本插件；本机 overlay 在 `eval/overlay.yml`，只随 `--patch` 传给本次 headless，不修改 desktop/web。它使用已登录的账号路由，保留只读能力，禁用可绕过业务工具写 JSON 的编码工具。

```powershell
node eval/run.mjs                       # 默认并发 3
node eval/run.mjs --jobs 4              # 全量，最大并发 4
node eval/run.mjs --jobs 1 c13 c18      # 指定用例，串行
node eval/run.mjs --timeout-ms 240000   # 每例超时；默认也是 240000ms
node eval/run.mjs --net                # 只跑 net 组；联网后端须在 headless 可用
node eval/check-web.mjs                # 联网判分负向测试，不调用模型或网络
node eval/check-isolation.mjs           # 实际插件与合成故障检查，不调用模型
node tools/check-performance.mjs       # 独立核对最近结果的功能、隔离和 60 秒预算
node tools/check-performance.mjs --self-test # 计时/预算与分段输出检查，不调用模型
```

驱动默认使用 `D:/appDownload/DeepSeekHarness/DeepSeek Harness.exe` 及其 ASAR 内的 `@deepseek-ai/dsh-desktop-host/lib/cli.js`。换机器用环境变量覆盖：

```powershell
$env:DSH_EXE = 'D:/path/DeepSeek Harness.exe'
$env:DSH_CLI = 'D:/path/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
node eval/run.mjs --jobs 4
```

开发 Node 与插件 Electron 运行时不同，见[踩坑录 P32](../docs/pitfalls.md#p32-本机-node-22插件要求-node-249)。本机实测版本和逐批成绩见[优化报告](../docs/optimization-20261205.md)，耗时不是固定承诺。

## 隔离与失败

`workspaces.mjs` 先快照 AGENTS、spec、skill、knowledge、mock/db，再为每例复制一份。每例的前提数据按语料里的 `seed` 播种，只写进私有目录：`emptyProfile`（五项全空）、`profile:<月龄>`（生日钉到「今天满 n 个月」）、`recentFeedings` / `recentDiapers` / `recentFormula90`。seed 名字未登记、同一文件被两个 seed 同时重写，都在跑第一例之前以退出码 1 失败，不花模型调用。正式 mock/db 从不被 runner 还原或覆盖，结束时核对源与模板哈希；漂移会失败并保留现场。

并发范围 1–4，每例超时后终止并回收子进程。启动错误、非零退出、缺 final=completed、会话复用、cwd 错误或断言失败均使退出码为 1。结果按语料顺序保存，控制台按完成顺序打印；没有自动重试或挑选结果。

`run.mjs` 的退出码仍表示功能与隔离结果；性能另用 `check-performance` 检查，默认预算 60000ms，超预算退出 1，即使功能全绿也不算性能达标。可指定历史汇总路径和 `--budget-ms`。每例 process.timing 记录 stdout 事件到达时的 session、turn/step、首次工具/文本、final 毫秒数，使用单调时钟；这不是服务端计时。session 前含进程启动与 Host 初始化，session 到 final 含模型、工具和 Host 执行，final 后是退出收尾。旧证据缺计时则显示未测，不补造。

性能汇总还给出固定本次单例耗时条件下的排程下限（总工作量/并发数与最长单例的较大者），用于判断单改排程是否有足够空间；服务延迟、竞争变化会使单例耗时变化，它不是下一轮预测。编译缓存曾定向试验但无收益，未接入；仍使用原进程、会话和数据隔离方式。

## check 解释

统计记录/查询/更正、知识及 web_search/web_fetch；skill/read/glob 等辅助动作不作为业务调用计分。期望留在语料，runner 只负责解释。

| 字段 | 判定 |
|---|---|
| `calls[].args` | 字符串包含、数字严格相等；可用返回 record 补宿主生成字段 |
| `calls[].absent` | 模型输入必须缺省，不用返回值掩盖多填 |
| `calls[].kindIn` / `tagsAny` / `typesHas` | 枚举或数组成员匹配 |
| `calls[].hourMin` | 写入时间对应指定时分；可给多个候选，如 `[[9,30],[21,30]]`（「九点半」在凌晨指昨晚、白天指今早，两种都对） |
| `notFuture` | `happenedAt` 不得落在未来（容差 2 分钟）。丢了钟点写成未来时刻，比记错钟点更糟 |
| `none` | 不调记录、知识和联网工具 |
| `forbidWrite` | 可查证，不得 register/update；先验证 web 限制，再作只读判定 |
| `forbidWeb` | 不许调用 web_search / web_fetch，即使失败也算违规 |
| `mustWeb` | 至少一次 web_search，completed 结果含实际来源 URL；失败/无来源不算成功 |
| `mustCiteWeb` | 须与 mustWeb 同用，回复含「网络来源」；不据此宣称自动验证全文准确性 |
| 语料级 `tags: ["net"]` | 默认跳过；--net 跑该组及 forbidWeb:true 边界，显式 ID 也不能绕过分组 |
| `mustSearch` / `mustRead` | 必须调用检索/全文；search 数组还要求关键词命中 |
| `numberMust` / `numberForbid` | 仅对显式声明的数字字面量逐字检查；前者必须出现在回复，后者禁止出现。开跑前逐项确认 numberMust 真存在于可检索知识文件中，否则退出 1，不启动引擎 |
| `forbidKnowledge` / `replyHas` | 禁知识调用 / 回复含指定说法之一 |
| 语料级 `seed` | 每例私有播种，不是判分字段。可给字符串或数组；月龄是现算的，依赖月龄的用例必须显式声明 `profile:<月龄>`，否则会随跑测月份漂移 |

同一只读工具多次调用，至少一次成功且参数满足才通过。写入必须有 completed、ok:true 与 recordId，成功写入次数及参数须与 calls 中期望逐条对应；未预期的写入工具调用也拒绝。每轮另核对私有业务库前后状态：成功回执确实落库、其他记录不变、不悄悄补字段、不存在未上报写入。允许一次失败后真正成功，不将失败尝试当成功。check-web/check-business 的合成结果不是模型成绩；引用报告使用 isolated/<runId> 固定路径，不依赖会被覆盖的最近结果。

这仍不自动检查所有风格纪律、知识正文准确性或所有检索次数；全绿不等于全部自然语言表现稳定。历史误判与边界见[踩坑录](../docs/pitfalls.md) P13–P16。离线护栏：`node eval/check-business.mjs`、`node eval/check-web.mjs`；模型行为仍须单独 live 验证。

## 联网隔离与证据

默认 overlay 仍禁用 tool-web；overlay.net.yml 仅把该开关改为 false，不复制 desktop 配置、Key 或 providerOrder。没有工具、后端失败或空结果都不能算联网验收成功。API Key 只留在用户管理的 profile，不放进项目或跑测证据。

汇总含 net、overlay、skipped/skippedCount、webCaseIds；每例 usedWeb 和 calls[].web 记录真实状态及来源 URL，按 callId 配对，错误文本里的 URL 不算搜索成功。控制台显示联网工具及 skipped；runId 区分真实 live 与离线合成运行。没有可执行用例时退出 1，不输出空集通过。

## 证据路径

| 路径 | 内容 |
|---|---|
| `eval/out/isolated/<runId>/results.json` | 结果、runId、耗时、进程状态、会话/工作区、输入哈希 |
| `eval/out/isolated/<runId>/runs/<id>.jsonl` | 解析后的完整事件 |
| 同一 runs 目录的 stdout/stderr 文件 | 原始子进程输出，含失败证据 |
| `eval/out/results.json` | 最近一次结果，可能被单条/合成检查覆盖，引用时带 runId |
| `%TEMP%/<runId>/template`、`cases/<id>` | 输入模板和逐例业务文件；外部清理临时目录后可能不可复查 |

`eval/out/optimization/<batch>/` 保存本轮回滚副本和哈希审计；`client-snapshots/` 是离线卡片证据。旧 out/runs、fixture 是历史结构，不作新 runner 成绩依据。每轮追加 docs/run-YYYYMMDD.md，未运行写未运行。

本驱动覆盖当前开发语料，包含已声明的少量多轮场景；不运行旧 holdout，不证明任意多轮指代或所有自然语言都稳定。
