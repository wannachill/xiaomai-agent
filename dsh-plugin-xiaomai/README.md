# dsh-plugin-xiaomai

提供记录、查询、更正、知识检索及聊天卡片。安装、profile 边界和通用验收见[根 README](../README.md)；契约治理见[真源表](../docs/pitfalls.md#关键真源速查)，人设与医疗边界见 AGENTS。

## Host 模块

| 文件 | 职责 |
|---|---|
| `index.js` | 注册循环与执行管道：校验、会话目录、取消信号、时间及单位归一化 |
| `contract.js` | 从 spec 读取 schema、校验支持的关键字及跨字段规则 |
| `tools.js` | handler 表、输出视图；新工具在 spec 声明输入，在此提供 handler |
| `storage.js` | JSON 集合 I/O、ID 前缀、Session cwd |
| `time.js` | 执行时解析 now 哨兵，日界与输出固定 +08:00 |
| `records.js` | 插入、单位兜底、精确 recordId 更正；禁止改 id/deletedAt/deletedReason |
| `query.js` | 时间筛选及宿主汇总：总量、日分布、间隔、便便分布、最新生长值 |
| `profile.js` | 只读的宝宝档案：五项校验、月龄现算、按月龄派生 `focus`（文档/关键词/里程碑）、原子写（写只给 BFF，插件不写） |
| `knowledge-text.js` | Markdown 解析、分块、切词、摘要 |
| `knowledge.js` | 文件指纹缓存、BM25 排序、按 docId 读全文 |
| `client.js` | 工具卡片字段规格、专用覆盖及回合汇总 |

数据目录为 `<Session cwd>/mock/db`，知识目录为 `<Session cwd>/knowledge`。没有 agent/session 时保留进程 cwd 回退。一次写入只动一个集合；eval 用私有 Session cwd 隔离，见[跑测说明](../eval/README.md)。

## 输入与输出

当前 dsh-tools 0.2.2-rc.5 的 defineTool 参数 DSL 会丢失或拒绝 min/max/length，故注册表直接接收完整 JSON Schema，执行前用 contract 校验。输出通过官方 valueSchemaSpecToJsonSchema 投影，render 为单个 JSON 文本块。check-contract 在真实 Electron 内核对完整 schema/描述，并验证故意漂移会失败。

range 的执行语义见 time.js：today 到当前时刻，week 为过去七天，month 为从上月同一时刻至今；明确日历区间传 custom/from/to。时间策略只在[AGENTS](../AGENTS.md#时间)维护，其余引用它。

## 知识检索

无需额外 key、embedding 或向量服务。索引读取 md/markdown/txt，跳过 `_`/`.` 开头项及维护文件；按标题分块，长节上限与[知识规范](../docs/knowledge-style-guide.md#与检索配置的对应关系)配套。中文单字/二元组和英文数字词参与 BM25，查询过滤泛词，标题加权，弱单字擦到不算命中；同篇最多两段。

缓存用路径/mtime/size 指纹，下次检索自动生效；全文上限 12000 字。K1=1.2、B=0.75 沿用既有值，未留选值实验，不宣称最优。维护和模板见根 README 的知识文档链接。

## Client 卡片

浏览器用 window.__ModuleLoader__.load，通过模块表取得 React，向 keyed tool.call.toolview 注入工具行；普通字段由 CARD_FIELDS 通用构造，查询/修改/搜索用 CARD_OVERRIDES。加载、错误、空结果均有回退，样式保持一行。

工具行不另建 ConversationNodeDefinition，避免和 Chat 内置 tool 节点重复。汇总卡使用 xiaomai-turn-summary，只消费顶层 tool/call、按 callId 去重，写库不足两条不产卡；渲染在同名 conversation.chat.node 槽。依据为 dsh-client-ui-conversation/src/client/contract/conversation.ts 与 workflow-run 的 definition/index 实例。

locale 命名空间 xiaomai，中英文按键并列生成字典；t 缺失、抛错或返回 key 时回落中文。业务枚举标签仍是中文，未扩展国际化。`tools/check-client.mjs --baseline <旧 client.js>` 比较注册、渲染树/样式和事件归约，证据不冒充浏览器像素截图。

## 加载与依赖

bundle patch 的相对 ./index.js 由 loadOverlayPatches → anchorInsertedPluginNames 锚定。peerDependencies 声明 dsh-tools，使 linked 包经 app-boot/src/profile-resolution/resolver.ts 的 routeLinked 使用安装包 SDK；optional 防止 pnpm 再安装副本。插件不持有 Host 注册表、审批栈、持久化或模型路由；卸载时注册随 fiber dispose。

改 Host 插件后重启要求见[踩坑录 P05](../docs/pitfalls.md#p05-插件装了不生效)。本轮没有安装依赖或改 Host/profile 配置。
