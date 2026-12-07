# 小迈手机页（H5）

给「一迈一记」做的手机端聊天页。**不改 dsh 一行**——把 dsh 当引擎用，样式完全自己控制。

```
app/web/            小程序样式的 H5（index.html + app.js + style.css）
app/server.mjs      BFF：一句话 → 一次 dsh headless 调用 → SSE 事件流
app/overlay.yml     运行时 overlay：切账号模型路由、关编码工具、开联网兜底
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

**① 请求必须串行。** `mock/db/*.json` 没有锁，页面和桌面版（或两个浏览器标签）同时写会互相覆盖。`enqueue()` 用一个 promise 链把每轮排成队列——别改成多 worker。

**② `tool_result` 要补工具名。** 引擎的 `tool_result` 事件只带 `callId`，不带工具名；靠 `tool_call` 时建 `callId → tool` 的映射补回来，否则认不出「这是 register_feeding 成功了」，卡片就不会出现。

**③ 联网工具结果是纯文本。** `search_knowledge`、`register_*` 等业务工具返回 JSON 字符串；`web_search` / `web_fetch` 返回纯文本。解析必须按工具分派，不能对联网结果统一 `JSON.parse`。

**④ `sources` 事件发送整轮来源。** BFF 用 `callId → tool` 识别联网结果，按 URL 去重后最多保留 6 条，并在来源变化时发送全量 `items`。前端只渲染通过 HTTP(S) 校验的链接，标题用 `textContent` 写入；来源列表排在记录卡片和知识库来源之后。

## SSE 事件表（前后端唯一契约）

| 事件 | 前端动作 |
|---|---|
| `session` | 存 sessionId（localStorage），刷新后继续同一会话 |
| `thinking` / `tool` | 状态行显示「在想…」「查知识库…」，避免 5 秒空白像卡死 |
| `tool_result` | 成功则清掉状态行 |
| `text` | 整段到达，前端做逐字效果（引擎不是逐字流的） |
| `card` | `register_*` 成功时渲染记录卡片 |
| `sources` | BFF 在 `web_search` / `web_fetch` 返回可解析来源时发送 `{ items: [{ title, url }] }`；每次发送整轮去重后的来源（最多 6 条），前端替换列表并渲染在回复与其他卡片之后 |
| `done` | 收尾，展示来源标签 |
| `error` | 红色气泡，带上引擎原因 |

## 样式怎么改（等「一迈一记」原样式进来）

视觉决定全部收在 `app/web/style.css` 顶部 `:root` 的变量里：`--brand`、`--bg`、`--surface`、`--text`、`--line`、`--radius`、`--pad`、`--font`。换色换圆角只改变量；卡片结构在 `.card` 那一段，按小程序原卡片替换即可。

尺寸口径按小程序：设计宽 375，`1rpx = 0.5px`。桌面浏览器里显示 375×812 手机壳，≤480px 自动铺满。

## 语音输入

页面右下角有麦克风：点一下开始录音，说完再点一下，转成文字后自动发送。最长 30 秒，超时自动停。

识别**不在本机跑，也不在浏览器里跑**，BFF 只做转发：

```bash
ASR_URL=https://api.siliconflow.cn/v1/audio/transcriptions \
ASR_KEY=sk-xxx \
node app/server.mjs
```

- 接口形状按 OpenAI 兼容的 `/audio/transcriptions`（表单字段 `file` + `model` + `language=zh`，返回 `{ "text": "…" }`）。国内多数服务商都提供兼容入口，换一家只改 `ASR_URL`，前端与 `server.mjs` 一行不用动。
- `ASR_MODEL` 默认 `whisper-1`，按供应商要求改。
- 没配 `ASR_URL` 时 `/api/asr` 返回 501 并在页面弹一条说明，不会假装听懂了。`/api/health` 有 `asr: "configured" | "missing"`。

为什么没走两条更省事的路（都实测过）：

- **浏览器自带 `webkitSpeechRecognition`**：Chrome 138 里 API 存在、安全上下文也满足，但它走 Google 语音服务，本机直连与代理均超时（`curl https://www.google.com` → 000）。在国内等于不可用。
- **本地 SenseVoice**：dsh 已经带了 `sherpa-onnx-node` 和 sensevoice 插件，模型目录 `~/.dsh/speech-to-text/sensevoice/models/sensevoice-onnx` 是空的；`model.onnx` 有 **894MB**，本机代理实测 10–20KB/s，二十小时级，不可行。

链路自测（不花钱、不需要麦克风）：`tools/mock-asr.mjs` 起一个假的转写服务，`ASR_URL=http://127.0.0.1:8799/api/asr node app/server.mjs --port 8788`，然后

```bash
ffmpeg -f lavfi -i "sine=frequency=440:duration=1" -ar 16000 -ac 1 -y /tmp/voice.wav
curl -X POST http://127.0.0.1:8788/api/asr -H 'Content-Type: audio/wav' --data-binary @/tmp/voice.wav
# → {"ok":true,"text":"刚喂了90毫升奶粉"}
```

**真机注意**：局域网 `http://192.168.x.x:8787` 不是安全上下文，浏览器不给麦克风权限，页面会直接提示要 https。要么用 `127.0.0.1` 在本机试，要么给 BFF 加证书。

## 还没做的

- **会话列表**：现在只有「新对话」，没有历史会话索引（dsh 把会话存在 `~/.dsh/sessions`，要自己建索引才能列出来）。
- **记录卡片只做了喂养/尿布口径**：生长、随手记目前落到「已写入记录」。
- **真机访问要 https** 才能进微信小程序 webview；H5 阶段用局域网 IP 即可。
- **数据层仍是 `mock/db`**：要接「一迈一记」真实后端，替换的是 `mock/tools.mjs` 的读写实现，工具契约不用动。

## 写库提醒

页面里说的每句话都会真实写入 `mock/db/*.json`（和桌面版同一个库）。测试完想还原：

```bash
git checkout -- mock/db
```
