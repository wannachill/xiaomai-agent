# 小迈 dsh 本地验证工作台

「一迈一记」家庭助手小迈的 DeepSeek Harness 桌面版工作台：验证自然语言登记、查询、更正和知识库建议。只操作本地测试数据，不读取、复制、修改或部署相邻的 SlowNote、slownote-agent。

## 目录与职责

| 路径 | 职责 |
|---|---|
| `AGENTS.md` | 人设、纪律、时间与医疗边界；生成 preset persona 的输入 |
| `.dsh/skills/xiaomai-record/SKILL.md` | 按需操作手册；生成 preset skill 的输入 |
| `preset-source/xiaomai/` | 可分发的 preset bundle：persona、skill、只读工具与 ask_user |
| `dsh-plugin-xiaomai/` | 业务工具、知识检索、聊天卡片；模块说明见[插件文档](dsh-plugin-xiaomai/README.md) |
| `spec/tools.json` | 输入契约；治理规则见[踩坑录真源表](docs/pitfalls.md#关键真源速查) |
| `spec/intent-taxonomy.md` | 意图、便便枚举映射及消歧口径 |
| `mock/db/*.json` | 本地数据；跑测只读基线，不在正式集合播种 |
| `mock/tools.mjs` | 契约参考实现，由 check-contract 消费；不替代桌面插件验收 |
| `knowledge/` | 家长维护的 Markdown 正文；[规范](docs/knowledge-style-guide.md)、[维护](docs/knowledge-maintenance.md)、[模板](docs/knowledge-template.md)在 docs |
| `corpus/cases.sample.jsonl` | 单轮回归语料与机器可读 check，当前 34 条（默认跑 33 条，c33 联网组单独验收） |
| `eval/` | 每例独立会话/工作区的并发 live 驱动与证据；见[跑测说明](eval/README.md) |
| `tools/` | 契约检查、生成同步、召回、知识 lint、卡片等价、语音验收 |
| `docs/` | [踩坑录](docs/pitfalls.md)、历史结果、[优化报告](docs/optimization-20261205.md)、[流式识别](docs/streaming-asr.md) |

## 四步跑通

1. 在 dsh 桌面版打开本仓库 workspace。
2. 安装下节两个 bundle，重启 dsh，新建会话选择「小迈」。
3. 修改人设/手册后运行 `node tools/sync-sources.mjs`；用 `--check` 确认 persona 和 skill 均 identical。
4. 运行 `node eval/run.mjs --jobs 4`，结果追加到 `docs/run-YYYYMMDD.md`；参数、隔离与证据路径见[跑测说明](eval/README.md)。

## clone 后安装

本机已验证 dsh **0.2.2-rc.5**。可加载的 preset 安装状态属于本机 profile，**不随 Git 分发**；仓库保存的是 bundle 源文件。当前版使用 `package.json` + `cordis.patch.yml`，不再读取旧的 `~/.dsh/.agent-presets/<id>/{preset.yml,agent.cordis.yml}`。依据为安装包内 `@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/compositions.md` 的 Migrate a legacy preset。

在 GUI **Plugins → 添加插件**中分别选以下目录，或由具备该能力的 agent 调用 `plugin_manager` 的 `action: install_bundle`，target 填各自绝对路径：

| 目录 | 包名 | 提供 |
|---|---|---|
| `preset-source/xiaomai` | `@local/dsh-xiaomai-preset` | 人设、skill 和通用只读能力 |
| `dsh-plugin-xiaomai` | `dsh-plugin-xiaomai` | 记录/查询/更正与知识工具、业务卡片 |

安装后自检与重启要求见[踩坑录 P05](docs/pitfalls.md#p05-插件装了不生效)。`link:` 记住本机绝对路径，仓库换盘或重新 clone 后需在新路径重装。卸载用 Plugins 移除对应 bundle，或 `action: remove_bundle`，源文件保留。

工具插件目前在 profile 根注册，因此其他 preset 也能看到工具；若以后限定为小迈，需另行调整 group 挂载，避免重复注册。preset 组合不拥有工具注册表、模型路由、沙箱、审批或持久化栈。

desktop 配置由 Electron 管理，CLI 的 web/headless 是不同 profile；核查方法见[踩坑录 P31](docs/pitfalls.md#p31-桌面版配置---dump-config-看不到)，不要用 web 的 dump 冒充 desktop 生效证明。

### 提交前钩子（clone 后必做一次）

钩子脚本入库在 `.githooks/pre-commit`，但 `core.hooksPath` 属于**本机 git 配置、不随仓库分发**，所以新克隆必须执行一次：

```bash
node tools/setup-hooks.mjs
```

它会设置 `core.hooksPath=.githooks`，并立刻试跑一遍钩子。串联四道检查、约 1.5 秒：`lint-db`（真实库必须 0 error）→ `lint-knowledge` → `check-contract --self-test` → `sync-persona --check`。**全量 `eval/run.mjs` 刻意不进钩子**（约 80 秒，慢钩子只会换来 `--no-verify`）。

跳过：`SKIP_HOOKS=1 git commit ...`，仅限「只改文档/报告、不碰 `mock/db`、`knowledge/`、人设、`spec/`」的提交，理由见[踩坑录 P38](docs/pitfalls.md#p38-校验规则把审计时间当业务时间护栏上线当天就堵死全部提交)。

## 手机页（H5）

给「一迈一记」做的手机端聊天页，小程序样式，**不改 dsh 一行**——把 dsh 当引擎，前端自己控制。

```bash
node app/server.mjs                 # http://127.0.0.1:8787
node app/server.mjs --host 0.0.0.0  # 手机同局域网可访问
```

`app/web/` 是前端（视觉变量收在 `style.css` 的 `:root`），`app/server.mjs` 是 BFF（一句话 → 一次 headless 调用 → SSE），`app/overlay.yml` 负责把模型路由切到账号通道并关掉编码工具。细节、事件表与改动方式见[手机页说明](app/README.md)。

语音是**本机离线**的：流式 zipformer 边说边出字、SenseVoice 松手后精修，两遍都在 CPU 上跑，不花钱不联网。clone 后先 `node tools/setup-asr.mjs` 抽出运行时，模型与协议见[流式识别](docs/streaming-asr.md)。

**它不是第二个 agent**：人设、9 个工具、知识库、`mock/db` 全部与桌面版同一套，页面说的每句话都真实写库。测试完要还原就 `git checkout -- mock/db`。

## 联网兜底
能力分为 **9 个本地工具 + dsh 提供的 web_search / web_fetch**，网络后端由已安装的 provider 提供，不在小迈插件重复注册。知识库优先，命中就不联网；仅未收录、会变的信息、明确最新或明显过期时兜底，医疗禁区仍优先，网络来源单独标注。完整纪律见 AGENTS.md。

**工具可见性是两层，缺一层就「装而不见」**：profile 的 `dsh.profile.bundles` 装的是后端（provider），`preset-source/xiaomai/cordis.patch.yml` 的 `plugins:` 才是模型最终看到的工具集合，而且是**全集而非增量**——不列 `tool-web` 就永远没有 `web_search`，哪怕市场里显示已安装、Key 也测通了。详见[踩坑录 P36](docs/pitfalls.md#p36-preset-的-plugins-是全量白名单不列就没有)。

跑测默认 eval/overlay.yml 禁用 tool-web，跳过 net 标签，不消耗搜索额度。联网组用独立 overlay，仍须对应 headless 环境具备可用后端；桌面已配置不代表 headless 自动继承。项目不保存或复制 API Key，也不改桌面 providerOrder。

```powershell
node eval/run.mjs --jobs 4  # 33 条，跳过 c33
node eval/run.mjs --net    # 只验 c33：真实搜索来源、网络引用、零写入
```

## 验收

```powershell
node tools/check-contract.mjs --self-test
node tools/sync-sources.mjs --check
node tools/lint-knowledge.mjs knowledge
node tools/check-recall.mjs
node eval/check-isolation.mjs
node eval/run.mjs --jobs 4
node tools/test-asr-stream.mjs /tmp/zh.wav   # 语音：真实音频应有 partial → final → refined
node tools/test-asr-stream.mjs --silence     # 语音：静音不得产出任何文本
```

| 检查 | 要求 |
|---|---|
| 全量功能回归 | 默认应为 33/33、1 skipped（c33）；联网单独 1/1，真实 dsh live，不以离线或 replay 代替 |
| 工具选择 / 必填 / 数值单位 | 产品门槛 ≥90% / 100% / ≥95%，具体 check 见语料 |
| 澄清、禁记症状、缺省字段 | 不猜、不额外写入；以真实调用及私有数据库判定 |
| 知识引用 | 真检索、真来源，没命中明说未收录；纪律见 AGENTS |
| 契约与生成物 | 完整注册 schema 一致，漂移负向测试有效；persona/skill identical |
| 知识格式与召回 | lint 0 error、召回冒烟 16/16，正文未经本轮优化改写 |
| 数据隔离 | 每例独立会话/目录，正式 mock/db 哈希前后不变 |

实际成绩与局限见[本轮报告](docs/optimization-20261205.md)；12 月 3 日的历史 25/25、30/30 见[历史记录](docs/run-20261203.md)，不混作当前成绩。并发 4 曾实测 58.827 秒，后续有 70–95 秒波动，≤60 秒目标不保证持续达到。
