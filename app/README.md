# 小迈手机页（H5）

给「一迈一记」做的手机端聊天页。**不改 dsh 一行**——把 dsh 当引擎用，样式完全自己控制。

```
app/web/            小程序样式的 H5（index.html + app.js + style.css）
app/server.mjs      BFF：一句话 → 一次 dsh headless 调用 → SSE 事件流
app/overlay.yml     运行时 overlay：切账号模型路由、关编码工具、开联网兜底
app/vendor/         从本机 dsh 抽出的 sherpa-onnx 运行时（gitignore，setup-asr.mjs 生成）
lib/streaming-asr.mjs 流式识别：streaming zipformer，边说边出字（第一遍）
lib/local-asr.mjs   整段识别：ffmpeg 解码 → SenseVoice → 文本（第二遍精修）
lib/ws.mjs          零依赖 WebSocket 服务端（项目不带 package.json）
tools/setup-asr.mjs 抽取 sherpa-onnx 运行时（一次性）
tools/test-asr-stream.mjs 流式端到端验收（真实音频 / --silence 静音回归）
```

## 跑起来

```bash
node app/server.mjs                 # http://127.0.0.1:8787
node app/server.mjs --host 0.0.0.0  # 手机同一局域网可访问（Windows 防火墙要放行）
node app/server.mjs --port 9000
```

引擎路径默认指向本机 `D:/appDownload/DeepSeekHarness`，换机器用 `DSH_EXE` / `DSH_CLI` 覆盖。

## 三次实测（2026-12-06 11:39–11:40）

| 输入 | 事件序列 | 耗时 |
|---|---|---|
| 刚喂了90毫升奶粉 | `register_feeding{formula,90,now}` → card → 文字 | 6.8K tok |
| 刚才那次记错了，是80毫升 | `query_history` → `update_record{recordId,80}` → 文字 | 7.2K tok |
| 刚拉了一次，黄色糊状 | `register_diaper{poop,yellow,soft}` → card → 文字 | 6.8K tok |
| 今天一共拉了几次（带 sessionId） | 同一 `sessionId` → `query_history{diaper}` → 「1 次，11:40」 | 7.1K tok |

第 4 条是关键：`sessionId` 续接成立，而且能看见第 3 条刚写的记录。

## BFF 的四个实现约束

**① 对话仍串行，业务写入另有跨进程保护。** `enqueue()` 保留每轮顺序；插件和 mock CLI 对同一个数据库目录采用排它文件锁，锁住完整读改写，并通过临时文件 + sync + rename 原子替换。不要只锁最后的 writeFile，也不要因存储加锁就直接开放同会话并行。

**② `tool_result` 要补工具名。** 引擎的 `tool_result` 事件只带 `callId`，不带工具名；靠 `tool_call` 时建 `callId → tool` 的映射补回来，否则认不出「这是 register_feeding 成功了」，卡片就不会出现。

**③ 联网工具结果是纯文本。** `search_knowledge`、`register_*` 等业务工具返回 JSON 字符串；`web_search` / `web_fetch` 返回纯文本。解析必须按工具分派，不能对联网结果统一 `JSON.parse`。

**④ `sources` 事件发送整轮来源。** BFF 用 `callId → tool` 识别联网结果，按 URL 去重后最多保留 6 条，并在来源变化时发送全量 `items`。前端只渲染通过 HTTP(S) 校验的链接，标题用 `textContent` 写入；来源列表排在记录卡片和知识库来源之后。

## SSE 事件表（前后端唯一契约）

### 重发与结果不明

`POST /api/chat` 可传 `requestId`（16–100 位字母、数字、下划线或短横线）。页面首次发送生成标识，错误卡片的“重发这句”保留它和**原始** sessionId；不要用后来收到的 sessionId 替换原请求身份。

- BFF 在 `app/data/requests/` 保存 pending/completed/uncertain 回执，完成的请求直接重放结果，不再启动引擎。
- 失败且未派发任何业务写工具、引擎已结束或尚未启动时可重试；可能已写入的 uncertain 请求在保留期内拒绝重新执行，提示先查询。未完成 pending 在 15 分钟内拒绝，过期后允许重新领取，并提示「上次未完成，已重新执行」。不同 requestId 是不同操作，不按内容相同去重。
- 旧调用方不传 requestId 仍可调用，但不具备跨 HTTP 重试幂等保护；应同步升级。已有旧页面需刷新后才会发送标识。
- 插件另用 SDK 的 session.id/callId 去重同一调用，回执和记录在同一集合文件提交，不新增模型参数。它不能识别新调用标识下的手工重复登记。
- 回执含家庭记录信息，属于本地私有运行数据，不提交 Git。BFF 请求最多保留 1000 条、30 天；活跃或 uncertain 已满容量时拒绝新请求。插件每个业务集合最多保留 1000 条写入回执、30 天。启动及后续请求/写入时清理，业务记录不裁剪；超过保留窗口的旧请求不再保证重放去重。

进程被强杀时 `.xiaomai-write.lock` 可能残留；后续写入会报忙而非自动抢锁。仅在确认所有写者（桌面、BFF、CLI）已退出后，核查锁中 pid/时间，备份数据库，再人工处理残留锁；不要在活跃写入期间移除。原子替换不等于断电持久性保证，也不提供跨集合多条登记事务。

| 事件 | 前端动作 |
|---|---|
| `session` | 存 sessionId（localStorage），刷新后继续同一会话 |
| `thinking` / `tool` | 状态行显示「在想…」「查知识库…」，避免 5 秒空白像卡死；`thinking` 阶段每 4 秒轮播一句使用提示（见下） |
| `tool_result` | 成功则清掉状态行 |
| `text` | 整段到达，前端做逐字效果（引擎不是逐字流的） |
| `card` | `register_*` 成功时渲染记录卡片 |
| `sources` | BFF 在 `web_search` / `web_fetch` 返回可解析来源时发送 `{ items: [{ title, url }] }`；每次发送整轮去重后的来源（最多 6 条），前端替换列表并渲染在回复与其他卡片之后 |
| `done` | 收尾，展示来源标签 |
| `error` | `{ kind, message, detail }`：message 是给人看的一句中文（按额度/登录/排队/网络/超时分类），detail 是引擎原文，缩成小字留在卡片里，方便截图给客服 |

## 等待话术与错误卡片

等模型出字往往是 5–30 秒，只留一个「在想…」显得像卡住了。状态行是「一句话 + 秒表」：
秒数每 400ms 更新（同一个 `setInterval` 里顺手改两个小 span 的 `textContent`，不开新定时器、
不用 rAF、不做淡入淡出），每 10 拍（约 4 秒）换一句提示。

话术只写这个产品**真能做**的事（记一笔怎么说、档案填了生日有什么用、语音怎么用、拿不准会反问），
不写「正在翻资料」这类假动作——模型不一定在做那件事，一卡住就成了笑话。工具阶段不轮播：
那时的 label 本身就在变（查记录、查知识库），再叠话术只是噪音。

等待条是定宽（79%）的，正文或卡片到了才收回内容宽（`clearProgress` 摘掉 `.waiting`），
否则长短不同的话术每 4 秒会让气泡抖一次宽度。系统开了「减少动效」时，进度点和打字光标都不闪。

出错一律落在**这一轮已有的气泡里**（浅红小卡 + 一句中文 + 原文小字），不再另起一行——
另起一行会在上面留一个空气泡。没额度、登录失效、排队、连不上、超时五类由 BFF 翻译成人话，
认不出来的错误保留原文，不做猜测。

错误卡底部给两个动作，对应文案里欠的两件事：

| 按钮 | 做什么 | 为什么这么做 |
|---|---|---|
| 重发这句 | 用同一句再跑一轮，**不再插一条用户气泡** | 文案写着「充值后再发一次」；重发的是同一句话，画面上不该出现两条一样的提问 |
| 复制 | 复制「中文 + 原文（含 `request_id`）」 | 文案写着「截图给客服」；一段可粘贴的文本比截图清楚 |

正常回复底部有一个低调的「复制」（11.5px，右对齐，只复制正文，不含来源标签）——家长常要把「怎么办」
发给家人或存进备忘录。局域网 IP 不是安全上下文，`navigator.clipboard` 会缺失或抛错，所以有
`textarea + execCommand` 兜底；两条都不行就提示「长按上面的文字手动复制」，不假装成功。

## 不花额度也能看等待态和错误态

`tools/fake-engine.mjs` 是个假引擎：按 dsh 的 `--json` 形状吐事件，不接模型。把 BFF 的引擎指向它即可：

```bash
# macOS / Linux
DSH_EXE=$(command -v node) DSH_CLI=tools/fake-engine.mjs FAKE_MODE=quota node app/server.mjs

# Windows PowerShell
$env:DSH_EXE = (Get-Command node).Source
$env:DSH_CLI = "$PWD/tools/fake-engine.mjs"
$env:FAKE_MODE = 'slow'      # slow = 长等待（看轮播）；quota/auth/busy/net = 各类错误；ok = 正常一问一答
node app/server.mjs
```

它不写 `mock/db`、不联网；`ok` 模式会写一条历史，测完 `git checkout -- app/data`。

## 改了后端要重启（页面会自己说）

静态文件是**每次请求现读磁盘**的，而进程里的 JS 是**启动那一刻**的版本。所以改完 `app/server.mjs`
忘了重启，就会出现「页面是新代码、BFF 是旧代码」：新的事件字段（比如错误分类的 `kind`）压根不会发出来，
错误文案退回引擎原文，看起来像一个新 bug，实际只是旧进程。

`/api/health` 现在带 `stale`（磁盘上的 `server.mjs` 比本进程启动时新）与 `startedAt` / `uptimeSec`。
页面加载时查一次，`stale` 为真就在导航下面出一条黄色提示条：「本地服务还在跑旧代码，重启 `node app/server.mjs` 后新改动才生效」。
更早的 BFF 没有这个字段，也按旧代码处理——那正是它的症状。

```bash
curl -s http://127.0.0.1:8787/api/health | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).stale))"
```

## 历史对话

右上角「历史」打开底部抽屉，列出最近会话（标题取第一句、更新时间、轮数、助手第一段回复的摘要），点一条即回放；左侧「删除」按两次确认。

**存的是「渲染过的东西」，不解析 dsh 的 session 日志**：

```
app/data/sessions/<sessionId>.json   # {id, title, createdAt, updatedAt, messages[]}
```

`messages` 里每条都是页面能直接画出来的单元：用户的原文、助手的正文、当时的卡片、当时的联网来源。理由有两条——dsh 的会话是 zstd 压缩的事件流（`session.v4.jsonl.zstd`），读它等于把页面绑死在引擎内部格式上（v4→v5 就整片读不出来）；而页面要的本来就只有这四样东西。对话上下文仍由 dsh 按 `sessionId` 维护，这里只是展柜，最多保留最近 200 个会话。

接口：`GET /api/sessions`、`GET /api/sessions/<id>`、`DELETE /api/sessions/<id>`。`app/data/` 已在 `.gitignore` 里。

## 宝宝档案

右上角「档案」打开表单，五项：姓名、生日、性别、喂养方式、过敏。这是**家长手填的权威数据**，不是模型从对话里总结的记忆——所以 agent 侧只有一个只读工具，写入口只有这一个。

```
mock/db/profile.json     # 单例文档，不是 records 数组
```

**三态过敏，前端必须原样保住**：

| 值 | 含义 | 助理的行为 |
|---|---|---|
| `null` | 还没问过 | 不许说「没有过敏」，不给确定性喂养结论 |
| `[]` | 已确认没有 | 可以按常规建议 |
| `[{kind, note?}]` | 有过敏 | 喂养/辅食/转奶建议必须先避开并点明 |

同一份语义在 `spec/tools.json` 的 `profile` 节定义，页面表单、`read_profile`、`lint-db` 都从那里取，不各写一份。月龄不落库：档案只存 `birthDate`，`age` 由宿主按 +08:00 现算（`days / weeks / months / monthDays`），所以第二天不会过期。

`read_profile` 另外返回一个派生字段 `focus`（**同样不落库**），这是「同一个助手适配不同月龄」的落点：

| 字段 | 含义 |
|---|---|
| `monthBand` | 月龄段：`0-1` / `1-3` / `4` / `5-6` / `7-9` / `10-12` / `12+` |
| `docs` | 本月龄段该读的知识库文档，人设要求优先 `read_knowledge` 读它 |
| `keywords` | 给 `search_knowledge` 的起步关键词 |
| `next` | 45 天内临近的里程碑（翻身期 / 准备辅食 / 周岁体检），否则为 `null` |

映射表在 `profile.js` 的 `FOCUS_BANDS` / `FOCUS_NEXT`，是唯一真源；`tools/lint-focus.mjs` 会校验其中每个文档路径真实存在，改名会被 pre-commit 立刻拦住。生日没填时 `focus` 为 `null`，人设据此不谈月龄。

接口：`GET /api/profile`、`PUT /api/profile`。PUT 是**合并语义**（只改传上来的字段，没传的保持原值，要清空必须显式给 `null`），校验失败返回 400 并带上 `errors` 数组。

**为什么只让 BFF 写**：`storage.js` 的集合是整文件读改写，没有锁；档案若同时被插件进程和 BFF 写，会丢更新。落盘另外走 `tmp + rename`，避免半截 JSON。见 `docs/pitfalls.md` P46。

## 记录卡片的文案

BFF 只搬字段，枚举翻译在前端 `app/web/app.js` 的 `cardView()`：

| 工具 | 标题 | 主行 |
|---|---|---|
| `register_feeding` | 配方奶 / 母乳 / 混合喂养 / 辅食 / 水 | 毫升数 |
| `register_diaper` | 小便 / 大便 / 大小便 | 颜色 · 性状（黄色 · 稀） |
| `register_growth` | 体重 / 身长 / 头围 | 数值 + 单位 |
| `register_diary` | 随手记 | 原文 |

`poop`、`watery` 这些是工具契约里的内部值，绝不能出现在家长眼前（见 `docs/pitfalls.md` P41）。大小便卡片有结构化主行时不再重复模型给的 note——那句话基本是同一件事的复述。

## 样式怎么改（等「一迈一记」原样式进来）

视觉决定全部收在 `app/web/style.css` 顶部 `:root` 的变量里：`--brand`、`--bg`、`--surface`、`--text`、`--line`、`--radius`、`--pad`、`--font`。换色换圆角只改变量；卡片结构在 `.card` 那一段，按小程序原卡片替换即可。

尺寸口径按小程序：设计宽 375，`1rpx = 0.5px`。桌面浏览器里显示 375×812 手机壳，≤480px 自动铺满。

## 语音输入

页面右下角有麦克风：点一下开始说话，**字会边说边出现在输入框里**，说完再点一下（或静音够久自动收尾）。
转写结果留在输入框里让你确认或修改，**不再自动发送**——实时上屏的意义就是让人看得见、改得动。
需要"说完即问"就把 `app.js` 的 `AUTO_SEND_AFTER_VOICE` 改回 `true`。最长 30 秒，超时自动停。

默认走两条链路，**流式优先、整段兜底**：

1. **流式（默认）**：PCM 16k 每 100ms 一帧 → WebSocket `/api/asr-stream` → 流式 zipformer 先出字 → 松手后 SenseVoice 整段重解、静默替换错字。
   协议、两遍设计、实测延迟与小程序对接方式见 [`docs/streaming-asr.md`](../docs/streaming-asr.md)。
2. **整段（兜底）**：流式模型没就绪时，退回 `MediaRecorder` 整段上传 `/api/asr`。前端查 `/api/health` 的 `asrStream.ready` 决定走哪条，不用手工切。

两套模型都在本机跑（CPU 离线），不花钱、不联网、录音不出本机：

```bash
node tools/setup-asr.mjs    # 从本机 dsh 抽出 sherpa-onnx 运行时到 app/vendor（22MB，一次性）
node app/server.mjs         # 启动日志会分别报「语音」与「语音流式」的预热结果
```

模型和 dsh 的语音输入插件**共用一份**，位置固定：

```
~/.dsh/speech-to-text/sensevoice/models/sensevoice-onnx/model.int8.onnx   # 229MB，第二遍精修
~/.dsh/speech-to-text/sensevoice/models/sensevoice-onnx/tokens.txt        # 316KB
~/.dsh/speech-to-text/zipformer-14m/*.int8.onnx + tokens.txt              # 25MB，第一遍流式
```

用 `ASR_MODEL_DIR` / `STREAM_MODEL_DIR` 可以换目录；`ASR_THREADS` / `STREAM_THREADS` 调 CPU 线程（默认各 2）。

想换更强的云模型，就显式给 `ASR_URL`，此时**优先走云端**、本机模型不再参与：

```bash
ASR_URL=https://api.siliconflow.cn/v1/audio/transcriptions ASR_KEY=sk-xxx node app/server.mjs
```

- 云端接口形状按 OpenAI 兼容的 `/audio/transcriptions`（表单 `file` + `model` + `language=zh`，返回 `{ "text": "…" }`）。`ASR_MODEL` 默认 `whisper-1`。
- 两条都不可用时 `/api/asr` 返回 501 并在页面弹一条说明，不会假装听懂了。`/api/health` 的 `asr` 取值是 `local` / `remote` / `missing`。

音频链路（兜底路径）：浏览器 `MediaRecorder`（webm/opus 或 mp4/aac）→ BFF 落临时文件 → `ffmpeg` 解成 16kHz 单声道 float32 → sherpa-onnx → 文本。所以**本机需要 ffmpeg 在 PATH 里**（流式路径不需要 ffmpeg，PCM 直接喂）。

为什么没走两条更省事的路（都实测过）：

- **浏览器自带 `webkitSpeechRecognition`**：Chrome 138 里 API 存在、安全上下文也满足，但它走 Google 语音服务，本机直连与代理均超时（`curl https://www.google.com` → 000）。在国内等于不可用。
- **`model.onnx`（fp32）**：937MB，本机代理实测十几 KB/s，二十小时级。插件默认的 `int8` 只有 239MB，实测 177–250KB/s，约 15–20 分钟——这才是可行路径。

不花钱、不需要麦克风的自测：

```bash
node tools/test-asr-stream.mjs /tmp/zh.wav   # 真实音频，打印每个 partial 的时间点与两遍结果
node tools/test-asr-stream.mjs --silence     # 静音回归：3 秒纯零，必须一条文本都不出
```

**真机注意**：局域网 `http://192.168.x.x:8787` 不是安全上下文，浏览器不给麦克风权限，页面会直接提示要 https。要么用 `127.0.0.1` 在本机试，要么给 BFF 加证书。

## 还没做的

- **历史没有搜索和重命名**：抽屉只有列表 + 删除，标题固定取第一句，不能改。
- **历史与引擎会分叉**：清掉 `app/data/sessions` 后，那个 `sessionId` 在 dsh 侧仍然存在，只是页面看不见了。
- **流式首字约 1.4 秒**：比微信慢一档，原因是 14M zipformer 的 chunk 固定 320ms，要积 4 块才稳定出字，运行时改不了。要进 600ms 档只能换 CTC 流式模型（见 `docs/streaming-asr.md`）。
- **真机访问要 https** 才能进微信小程序 webview；H5 阶段用局域网 IP 即可。
- **数据层仍是 `mock/db`**：要接「一迈一记」真实后端，替换的是 `mock/tools.mjs` 的读写实现，工具契约不用动。

## 写库提醒

页面里说的每句话都会真实写入 `mock/db/*.json`（和桌面版同一个库）。测试完想还原：

```bash
git checkout -- mock/db
```
