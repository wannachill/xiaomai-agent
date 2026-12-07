# 边说边出字：流式语音识别

状态：2026-12-07 跑通，`ws://…/api/asr-stream`。用真实中文音频与纯静音双回归验证。

## 为什么是两遍

单遍做不到"又快又准"：

| 方案 | 首字延迟 | 准确率 | 问题 |
|---|---|---|---|
| 只用 SenseVoice（原方案） | — | 高 | 非流式，必须说完松手才有字，5.6s 的句子等 5.6s |
| 只用流式 zipformer | 1.4s | 低（14M 模型会丢字、错字） | 边说边出字，但"开饭时间"识别成"放时间" |
| **两遍（当前）** | **1.4s** | **高** | 流式先上屏，松手后用 SenseVoice 整段重解覆盖 |

两遍的关键设计是**先定稿、后纠正**：松手立刻用流式结果定稿（用户不用等），再后台跑第二遍，结果不同就补一条 `refined` 静默替换。精修失败只少一次纠正，不影响已定稿的内容。

实测（5.59s 中文，"开饭时间早上9点至下午5点"）：

| 阶段 | 文本 | 时间点 |
|---|---|---|
| 第一个 partial | `放` | +1435ms |
| 流式 final | `放时间早上九点月下午五点` | +6300ms（松手后 250ms） |
| 精修 refined | `开饭时间早上9点至下午5点。` | +6704ms（第二遍耗时 400ms） |

## 首字 1.4s 是模型结构决定的

14M zipformer 的 chunk 是 320ms（10ms 帧 × 32），解码器要累积约 4 个 chunk 才有稳定输出。`sherpa-onnx-node` 的配置里没有 chunk 参数可调，它由模型导出时固定。

要更快只能换模型，不是调参能解决的事：

- `sherpa-onnx-streaming-zipformer-zh-14M`（当前）：25MB，快、省内存，精度一般，靠第二遍兜底
- `sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30`：约 232MB，精度明显更好；首字未必更快，chunk 同级别
- CTC 流式模型（如流式 paraformer）：首块即可出字，首字能进 600ms 档，但需要另起 Python/FunASR 服务

当前保留 14M 是刻意的：**先把协议和上屏手感跑通**，换模型只是 `STREAM_MODEL_DIR` 指到另一个目录。

## 协议

WebSocket `/api/asr-stream`，一个连接一句话。字段越少越好，小程序端照抄即可。

客户端 → 服务端：

| 帧 | 内容 |
|---|---|
| 二进制 | `Int16LE`、16kHz、单声道 PCM，长度任意（服务端按偶数对齐，奇数留到下一帧） |
| 文本 `{"type":"stop"}` | 收尾：解完尾巴、定稿、跑第二遍 |
| 文本 `{"type":"reset"}` | 丢掉这一句，同一连接继续说 |

服务端 → 客户端：

| 消息 | 含义 |
|---|---|
| `{"type":"ready","loadMs"}` | 模型就绪，可以开始送音频 |
| `{"type":"partial","text"}` | 边说边出字，**整段替换**（不是追加） |
| `{"type":"final","text","ms","refine","rms"}` | 松手后的定稿（来自流式第一遍） |
| `{"type":"refined","text","ms"}` | 第二遍精修结果，静默替换 |
| `{"type":"endpoint","text"}` | 端点检测认为这句说完了，前端可自动替用户抬手 |
| `{"type":"done"}` | 这一句彻底结束，连接可复用于下一句 |
| `{"type":"error","reason"}` | 不可用时的明确原因（模型缺失、加载失败） |

`partial` 必须整段替换：流式结果会回头改前面几个字，追加会变成重影。前端用「上次写进去的文本 + 开口前的原文」判断框里的字还是不是自己的，用户中途自己改了字就交还控制权（`app/web/app.js` 的 `renderVoice`）。

## 静音不能产生文字

实测踩到两次：

- 静音下流式 zipformer 稳定吐 `。` / `.`
- 静音下 SenseVoice 幻觉出韩文 `그.`

两道防线都在服务端：`hasSpeech()` 过滤纯标点/空白/符号，整段 RMS 低于 `SILENCE_RMS = 0.003` 直接判"没人说话"，既不发 partial 也不跑第二遍。宁可提示"没听清"，也不把幻觉写进输入框。

## 小程序怎么接

1. `wx.getRecorderManager().start({ format: 'PCM', sampleRate: 16000, numberOfChannels: 1, frameSize: 2 })`
2. `recorderManager.onFrameRecorded(res => socket.send({ data: res.frameBuffer }))` —— `frameBuffer` 就是上面那个二进制帧，不用转换
3. `wx.connectSocket({ url: 'wss://<备案域名>/api/asr-stream' })`，`onSocketMessage` 里按 `type` 分派
4. 输入框用「草稿区」：`partial` 整段替换，`final` 定稿，`refined` 静默替换

硬门槛不在代码：微信要求 `request`/`socket` 合法域名是**已备案的 https/wss 域名**，本地 IP 和 http 都不行。录音权限走 `scope.record`。

## 调试

```sh
# 模拟真实用户：每 100ms 送一帧，打印每个 partial 的时间点
node tools/test-asr-stream.mjs /tmp/zh.wav

# 静音回归：3 秒纯零 PCM，必须一条文本都不出
node tools/test-asr-stream.mjs --silence
```

`/api/health` 的 `asrStream.ready` 是前端决定走流式还是退回整段上传的依据；`streamingAsr.availability()` 缺模型文件、权重被截断都会在这里说清。

## 已知限制

- 14M 模型会丢字（"开饭"→"放"），靠第二遍纠正；第二遍依赖 SenseVoice 在线（本机模型必须完整，见 P43）
- 整段只保留 60 秒用于精修，超长录音自动只保留流式结果
- 一个连接一句话；并发多用户时每个连接一条 `OnlineStream`，模型本体共享一份，内存增量很小
- 局域网 http 下浏览器不给麦克风（安全上下文要求），手机要用语音必须 https
