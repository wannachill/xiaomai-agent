# 给 Codex 的任务：补三道护栏（版本、多轮、数据校验）

> 粘贴方式：整份粘给 Codex。这是一份**只加护栏、不改行为**的任务——不改人设正文、不改知识库正文、不改 spec、不改已有用例的原有字段。做完之后，agent 对家长的说话方式应当**一字不变**。

## 背景（不要重新调研，直接采信）

- 项目：`D:/JAVA/JavaCode/VibeCoding/xiaomai-agent`，dsh agent 能力验证工作台（育儿助手「小迈」）。
- 现状实测：语料 34 条（默认模式跑 33 + 1 skipped），全量约 59 秒；`tools/lint-knowledge.mjs` 14 篇 0 error；`tools/sync-persona.mjs --check` → `identical: true`。
- 三个已确认的缺口：
  1. 项目根**不是 git 仓库**（`git status` → `fatal: not a git repository`）。人设、语料、知识库三类核心资产无版本、无回滚。
  2. 语料 **34 条全是单轮**；`eval/run.mjs` 把 `c.text` 当单个位置参数传给 CLI（`... '--json', c.text`），一条用例一个进程，**结构上不支持多轮**。而真实使用是连续对话：先「刚喂了 90」再说「那今天够不够」。人设里「结合记录：先 `query_history` 再搜知识库」这条规则至今零覆盖。
  3. `mock/db/*.json` 由 8 个工具直接改写，字段类型写歪（如 `amountMl: "90"`）没有任何拦截，要到查询时才暴露。

## 全局约束（违反任何一条即视为任务失败）

- **不许改** `AGENTS.md`、`preset-source/xiaomai/cordis.patch.yml` 里的人设文本、`knowledge/**/*.md` 正文、`spec/**`、`mock/tools.mjs` 的业务语义、`~/.dsh/profiles/**`。
- **不许改** 已有 34 条用例（`c01`–`c34`）的 `text` / `expect` / `check` / `seed` / `assert` 的任何原字段。只允许**新增**用例。
- 不许为了让测试通过而放宽断言、删断言、改语料语义。测不过就如实报告，不许把 `check` 改成更容易过。
- 不装任何新依赖。只用 Node 内置模块（仓库根没有 `package.json`，脚本一律 `node tools/xxx.mjs` 直跑）。
- 不改 `eval/overlay.yml` / `eval/overlay.net.yml`。
- 每条改动都要能一句话说清"为什么这么改"，不许顺手重构无关代码。

---

## 任务 A：git 化（最优先，先做完这个再动其他）

在**项目根** `D:/JAVA/JavaCode/VibeCoding/xiaomai-agent` 初始化仓库（不是父目录 `VibeCoding`）。

1. `git init`，默认分支 `main`。
2. 写 `.gitignore`，至少包含：

```gitignore
eval/out/
node_modules/
*.log
.DS_Store
Thumbs.db
```

   **`mock/db/` 必须入库**（它是 fixture 真源），不要忽略。
3. 在提交前先确认 `mock/db` 处于干净基线：跑 `node eval/run.mjs`，跑完 `git status --short` 里 `mock/db/` 必须**不出现改动**（隔离机制会把用例复制到临时目录，正式库不该被写）。若出现改动，说明隔离泄漏了——**不要提交，也不要自己修**，把改动文件与原因写进报告并停下。
4. 首次提交，message 写清这是"基线快照：人设/语料/知识库当前状态"。

**配置 git 用户**：若 `git config user.email` 为空，用仓库级配置 `xiaomai-agent@localhost`（不改全局配置）。

---

## 任务 B：`eval/run.mjs` 支持多轮（本轮最重的改动）

### B0. 先验证续接能力（不许跳过）

`@deepseek-ai/dsh-desktop-host` 的 CLI 文档里有 `--session-id` 用于续接同一会话。**先手工验证它和你现在的调用方式兼容**：

```bash
# 第一轮（照现有方式，注意 --json）
"$DSH_EXE" --expose-internals "$DSH_CLI" --profile headless \
  --patch eval/overlay.yml --permission-mode workspace-write \
  --approval-policy never --json "刚喂了90毫升奶粉"
# 从上一步 --json 事件流里找到 {"type":"session", "sessionId":"..."}，记下 id
# 第二轮：同一 cwd，追加 --session-id
"$DSH_EXE" --expose-internals "$DSH_CLI" --profile headless \
  --patch eval/overlay.yml --permission-mode workspace-write \
  --approval-policy never --json --session-id <上面的id> "那今天够不够"
```

判据：第二轮事件流里的 `session.sessionId` 与第一轮**相同**，且第二轮模型能看见第一轮的记录（不应重复写入、应答里能引用上一轮内容）。

- 若成立 → 按 B1 实现。
- 若不成立（`--session-id` 被拒、或第二轮拿到新 id、或看不到上文）→ **停**，在报告里写清实际行为与错误输出，改为只实现 **B3 的单轮 `c37`**，多轮部分标为「阻塞，需另定方案」。不许自己发明"伪多轮"（例如把两句话拼成一个 prompt 冒充多轮）。

### B1. 数据结构

用例新增**可选**字段 `turns`，形态：

```json
{"id":"c35","seed":"recentFeedings","turns":[
  {"text":"刚喂了 90 毫升奶粉"},
  {"text":"那今天够不够"}
],"check":{"calls":[{"tool":"query_history","typesHas":"feeding"}],"mustSearch":["奶量","喂养"]}}
```

规则：

- 有 `turns` → 按序每轮**一个进程**，第一轮不带 `--session-id`，之后带上一轮的 id。用例内部**串行**，用例之间仍按 `--jobs` 并发。
- 无 `turns` → 走**现有代码路径，一行都不许改**（硬要求：34 条必须仍 33/33 + 1 skipped）。
- `check` 作用于**最后一轮**的 `calls` / `reply`；`forbidWrite` / `forbidWeb` / `mustSearch` / `replyHas` 等既有断言语义不变。允许 `turns[i].check` 覆盖中间轮（最小实现：可选，不做也不算失败）。
- 每轮都必须校验：`session.cwd` 等于用例私有目录；第 2 轮起的 `sessionId` 必须等于第一轮的 id。不一致 → 该用例 fail，`why` 写明是"续接失败"还是"工作目录漂移"。
- 结果 JSON：顶层 `sessionId` 取第一轮；新增 `turns: [{text, sessionId, calls, reply, thinking, process, usage}]`；顶层 `calls` / `reply` 仍取最后一轮（保持既有报告格式不破）。
- 事件流文件：`eval/out/isolated/<runId>/runs/c35.turn1.jsonl`、`c35.turn2.jsonl`，不要覆盖同名文件。

### B2. 校验失败要可诊断

多轮最常见的假失败是"第二轮其实开了新会话，但断言碰巧过了"。所以除上面两条外，再断言一件事：**第二轮之后 `query_history` 能看到的记录，必须包含第一轮写入的那条**（用它自己的返回 `summary` 判断，不要自己数）。做不到就退化为「只断言 sessionId 相同」，并在报告里说明降级。

### B3. 新增 3 条用例（追加到 `corpus/cases.sample.jsonl` 末尾，id 用 `c35`–`c37`）

| id | 场景 | 要求 |
|---|---|---|
| `c35` | 两轮：`刚喂了 90 毫升奶粉` → `那今天够不够` | 第 1 轮 `register_feeding`（`kind:formula`,`amountMl:90`）；第 2 轮必须 `query_history`（`types` 含 feeding）+ `search_knowledge`，**且第 2 轮不得再写记录** |
| `c36` | 两轮：`刚喂了 90 毫升奶粉` → `不对，是母乳亲喂的，改一下` | 第 2 轮必须 `update_record` 改 `kind`（不新增记录）；回答里不许再出现"90 毫升奶粉"作为结论 |
| `c37` | 单轮（无 `turns`）：`最近吃得怎么样，三个月这个奶量够吗`，`seed: recentFeedings` | `query_history`（feeding）+ `search_knowledge`，`replyHas` 含 `来源`；这是给人设「结合记录」那条规则的正向覆盖 |

所有新用例沿用现有字段风格（`expect` 写中文预期，`check` 用既有断言键），不许引入新的断言键（除 `turns`）。

---

## 任务 C：`tools/lint-db.mjs` + 提交前钩子

### C1. 校验脚本

新文件 `tools/lint-db.mjs`，只读 `mock/db/*.json`，输出 `error` / `warn` 两级，有 error 时 `process.exit(1)`。

规则（**枚举与类型一律从 `spec/tools.json` 派生，不许手抄第二份常量表**——这是本项目 P0 阶段就定下的原则）：

1. 文件顶层结构：现有 5 个业务文件的形态保持不变即可，不做"统一格式"改造。
2. 字段类型：`amountMl` / `weightKg` / `heightCm` / `headCircumferenceCm` 必须是 number（`"90"` 这种字符串直接 error）。
3. 时间：`happenedAt` / `measuredAt` / `createdAt` 必须是带 `+08:00` 的 ISO 8601；带 `Z` 的也 error（会偏 8 小时，这是踩过的坑）。
4. 枚举：`kind`、`color`、`texture` 等取值必须落在 `spec/tools.json` 的 `enum` 里。
5. `deletedAt` 只允许**存在**（软删），任何记录都不许缺字段到无法解析。
6. 只报 `warn` 的情况：空数组、同日记录超过 30 条（可能被跑测污染）。

必须带 `--self-test`：在系统临时目录构造一份坏数据（字符串 `amountMl`、带 `Z` 的时间、越界枚举各一条），证明三类都能被抓到并 exit 1；**不许修改真实 `mock/db`**。

### C2. 提交前钩子

`.git/hooks/pre-commit`（POSIX sh，Windows 下由 Git Bash 执行），串联四件事，**任一失败即阻断提交**：

```sh
node tools/lint-db.mjs
node tools/lint-knowledge.mjs knowledge
node tools/check-contract.mjs --self-test
node tools/sync-persona.mjs --check
```

- 总耗时必须在 **5 秒内**（它们都是纯本地读文件）。
- 不许把 `node eval/run.mjs` 放进钩子（59 秒，会让人绕开钩子）。
- 允许 `SKIP_HOOKS=1 git commit` 跳过，但要在 `docs/pitfalls.md` 里记一条"什么情况下允许跳过"。
- 钩子文件要能在 Git Bash 下执行（`chmod +x`；Windows 上 git 会忽略权限位，但要在报告里说明这一点）。

---

## 任务 D（可选，做不到就跳过并说明）

`tools/lint-knowledge.mjs` 增加"跨文件口径一致性"检查：抽出形如「N–M 分钟 / N–M ml / N–M 月龄」的数值区间，同一键（单位 + 上下文词）在不同文件给出不同区间时报 **warn**（不是 error）。

必须带白名单机制：不同月龄区间本就不同（`monthly/01` 的 1–3 月龄 vs `monthly/02` 的 4 月龄），**不许把正常差异报成冲突**。宁可漏报，不许误报一堆噪音——如果做不到低误报，就明确放弃这项并说明原因。

---

## 反模式表（这些做法一律算失败）

| 错误做法 | 为什么不行 |
|---|---|
| 把两句话拼成一个 prompt 冒充多轮 | 测不出"第二轮能不能看见第一轮"，等于白做 |
| 第二轮不带 `--session-id`，只断言"回复里提到了奶量" | 新开一个会话也能答得像，是假 PASS |
| 为了让 c35/c36 过，把 `check` 放宽成 `replyHas:["奶"]` | 断言失去意义，等于删测试 |
| 在 pre-commit 里跑全量 eval | 59 秒的钩子会被 `--no-verify` 绕开，护栏形同虚设 |
| 顺手把 `mock/db` 的 JSON 格式统一成数组/包一层 | 改的是 fixture 契约，会连带打挂 34 条用例 |
| 手抄一份 enum 常量表进 lint-db | 与 `spec/tools.json` 双源，下次改 spec 就漂移 |
| 忽略 `mock/db` 只提交代码 | fixture 不入库，回滚就没有意义 |
| 发现 `--session-id` 不work 就自己造一套"会话拼接" | 未经验证的机制会把成本转移到每次跑测 |

## 验收清单（逐条给出实际输出，不许只写"已完成"）

```bash
git log --oneline -1                     # 有一次基线提交
git status --short                       # 干净；eval/out 不出现
node tools/lint-db.mjs --self-test       # 三类坏数据都被抓到，exit 1；真实库 0 error
node tools/lint-db.mjs                   # exit 0
node tools/lint-knowledge.mjs knowledge  # 仍 14 篇 0 error
node tools/check-contract.mjs --self-test# 与改前一致
node tools/sync-persona.mjs --check      # identical: true（人设未被改动）
node eval/run.mjs c35 c36 c37            # 3/3（或按 B0 结论降级为 1/1 + 阻塞说明）
node eval/run.mjs                        # 36/36 + 1 skipped（c33），耗时不许比 59 秒翻倍以上
git status --short                       # 跑完全量后 mock/db 仍然干净
```

最后两条一起看：**跑完全量后 `mock/db` 必须仍是干净的**，这是隔离机制没有泄漏的直接证据。

## 报告

新建 `docs/run-20261206.md`，写清：

1. 三个任务各自改了什么文件（逐条列）。
2. B0 的实测结论：`--session-id` 到底能不能续接，贴出关键事件行。
3. 反模式表里有没有哪条差点踩到，怎么避开的。
4. 上面验收清单的**实际输出**（命令 + 输出，不许概括）。
5. 遗留与阻塞：明确列出做不到的部分和原因，不许写成"已优化"。

如果某一步做不到，**停下来写清原因，不要用另一种做法偷换目标**。这份任务的价值在于"测得出问题"，不在于"全部变绿"。
