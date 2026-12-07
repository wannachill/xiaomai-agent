/* 小迈手机页 · 前端交互
   和后端只约定了 SSE 事件：session / thinking / tool / tool_result / text / card / sources / done / error */

const listEl = document.getElementById('list')
const hintEl = document.getElementById('hint')
const inputEl = document.getElementById('input')
const sendEl = document.getElementById('send')
const newChatEl = document.getElementById('newChat')
const micEl = document.getElementById('mic')

const SESSION_KEY = 'xiaomai.sessionId'

let sessionId = localStorage.getItem(SESSION_KEY) || null
let busy = false

/* ---------------- 工具函数 ---------------- */

function scrollToEnd () {
  listEl.scrollTop = listEl.scrollHeight
}

function el (tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function timeLabel (iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return hh + ':' + mm
}

const KIND_LABEL = { formula: '配方奶', breast: '母乳', mixed: '混合喂养', solid: '辅食', water: '水' }

/** 从回复里把「（来源：a.md、b.md）」抽出来，正文里不重复展示。 */
function splitSources (text) {
  const match = text.match(/[（(]\s*来源[:：]\s*([^）)]+)[）)]\s*$/)
  if (!match) return { body: text.trim(), sources: [] }
  const sources = match[1].split(/[、,，]/).map(s => s.trim()).filter(Boolean)
  return { body: text.slice(0, match.index).trim(), sources }
}

/* ---------------- 渲染 ---------------- */

function addUser (text) {
  hintEl?.remove()
  const row = el('div', 'row user')
  row.appendChild(el('div', 'bubble', text))
  listEl.appendChild(row)
  scrollToEnd()
}

function newBotTurn () {
  const row = el('div', 'row bot')
  const bubble = el('div', 'bubble')
  const progress = el('div', 'progress')
  const text = el('div', 'text')
  const extras = el('div', 'extras')
  bubble.append(progress, text, extras)
  row.appendChild(bubble)
  listEl.appendChild(row)
  scrollToEnd()
  return { bubble, progress, text, extras, raw: '', typed: 0, timer: null, refs: [] }
}

function setProgress (turn, label) {
  turn.progress.textContent = ''
  if (!label) { stopTick(turn); return }
  const labelEl = el('span', '', label)
  turn.progress.append(el('span', 'dot'), labelEl)
  turn.labelEl = labelEl
  turn.labelBase = label
  if (!turn.turnStart) turn.turnStart = performance.now()
  startTick(turn)
  scrollToEnd()
}

/* 秒表：等 5 秒不自言自语，家长会以为卡死。有数字在走，等待就是可解释的。 */
function startTick (turn) {
  if (turn.tick) return
  turn.tick = setInterval(() => {
    if (!turn.labelEl) return
    const seconds = Math.round((performance.now() - turn.turnStart) / 1000)
    turn.labelEl.textContent = turn.labelBase + ' · ' + seconds + 's'
  }, 400)
}

function stopTick (turn) {
  if (turn.tick) { clearInterval(turn.tick); turn.tick = null }
  turn.labelEl = null
}

function clearProgress (turn) {
  turn.progress.textContent = ''
  stopTick(turn)
}

/** 整段文字是一次性到达的，这里补一个逐字效果，读起来才不会"啪"地一下全出来。
 *  注意：`text` 之后紧跟 `done`，所以收尾不能由 `done` 直接触发，
 *  否则文字会在打字过程中被一次性填满，效果等于没有。 */
function typeInto (turn, chunk) {
  turn.raw += chunk
  if (turn.finished) turn.finished = false
  if (turn.timer) return
  turn.timer = setInterval(() => {
    const target = turn.raw.length
    const step = Math.max(2, Math.round((target - turn.typed) / 6))
    if (turn.typed < target) {
      turn.typed = Math.min(target, turn.typed + step)
      turn.text.textContent = turn.raw.slice(0, turn.typed)
      turn.text.classList.add('caret')
      scrollToEnd()
    } else {
      clearInterval(turn.timer)
      turn.timer = null
      turn.text.classList.remove('caret')
      if (turn.pendingDone) finishTurn(turn)
    }
  }, 18)
}

function finishTurn (turn) {
  if (turn.finished) return
  turn.finished = true
  let { body, sources } = splitSources(turn.raw)
  if (turn.refs.length) body = body.replace(/[（(]\s*网络来源[:：]\s*[^）)]*[）)]\s*$/, '').trim()
  turn.text.textContent = body
  turn.extras.querySelectorAll('.sources').forEach(node => node.remove())
  if (sources.length) {
    const box = el('div', 'sources')
    sources.forEach(name => box.appendChild(el('span', 'src', name.replace(/\.md$/, ''))))
    turn.extras.appendChild(box)
  }
  renderRefs(turn)
  scrollToEnd()
}

function renderRefs (turn) {
  turn.extras.querySelector('.refs')?.remove()
  if (!turn.refs.length) return

  const box = el('div', 'refs')
  box.appendChild(el('div', 'refs-head', '参考来源'))
  const list = el('div', 'refs-list')
  turn.refs.forEach((source, index) => {
    let url
    try { url = new URL(source.url) } catch { return }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return

    const link = el('a', 'ref')
    link.href = url.href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.append(
      el('span', 'ref-idx', String(index + 1)),
      el('span', 'ref-title', String(source.title || '')),
      el('span', 'ref-domain', url.hostname),
    )
    list.appendChild(link)
  })
  if (!list.childElementCount) return
  box.appendChild(list)
  turn.extras.appendChild(box)
  scrollToEnd()
}

function addCard (turn, card) {
  const wrap = el('div', 'card')
  const top = el('div', 'card-top')
  top.appendChild(el('span', '', '已记下 · ' + (KIND_LABEL[card.kind] || card.kind || '记录')))
  top.appendChild(el('span', '', timeLabel(card.at)))
  wrap.appendChild(top)

  const main = el('div', 'card-main')
  if (card.amountMl !== null) {
    main.appendChild(el('span', 'card-num', String(card.amountMl)))
    main.appendChild(el('span', 'card-unit', 'ml'))
  } else {
    main.appendChild(el('span', 'card-note', '已写入记录'))
  }
  wrap.appendChild(main)
  if (card.note) wrap.appendChild(el('div', 'card-note', card.note))

  turn.extras.appendChild(wrap)
  scrollToEnd()
}

function addError (text) {
  const row = el('div', 'row bot')
  row.appendChild(el('div', 'bubble err', text))
  listEl.appendChild(row)
  scrollToEnd()
}

/* ---------------- 发送 ---------------- */

async function send () {
  const text = inputEl.value.trim()
  if (!text || busy) return

  busy = true
  sendEl.disabled = true
  inputEl.value = ''
  inputEl.style.height = 'auto'

  addUser(text)
  const turn = newBotTurn()
  setProgress(turn, '启动中…')

  try {
    const response = await fetch('./api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, sessionId }),
    })
    if (!response.ok || !response.body) throw new Error('HTTP ' + response.status)

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let index
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const line = raw.split('\n').find(l => l.startsWith('data: '))
        if (!line) continue
        let event
        try { event = JSON.parse(line.slice(6)) } catch { continue }
        handleEvent(turn, event)
      }
    }
  } catch (error) {
    setProgress(turn, '')
    addError('连不上本地服务：' + error.message + '（确认 node app/server.mjs 还在跑）')
  } finally {
    clearProgress(turn)
    busy = false
    sendEl.disabled = false
    inputEl.focus()
  }
}

function handleEvent (turn, event) {
  switch (event.type) {
    case 'session':
      sessionId = event.sessionId
      localStorage.setItem(SESSION_KEY, sessionId)
      setProgress(turn, '在想…')
      break
    case 'thinking':
      setProgress(turn, '在想…')
      break
    case 'tool':
      setProgress(turn, (event.label || '处理中') + '…')
      break
    case 'tool_result':
      if (event.ok) clearProgress(turn)
      break
    case 'text':
      clearProgress(turn)
      typeInto(turn, event.text || '')
      break
    case 'card':
      addCard(turn, event.card)
      break
    case 'sources':
      turn.refs = Array.isArray(event.items) ? event.items : []
      renderRefs(turn)
      break
    case 'done':
      turn.pendingDone = true
      setProgress(turn, '')
      if (!turn.raw) {
        turn.text.textContent = '（这一轮没有文字回复）'
        turn.finished = true
      } else if (!turn.timer && turn.typed >= turn.raw.length) {
        finishTurn(turn)
      }
      break
    case 'error':
      setProgress(turn, '')
      addError('引擎报错：' + event.message + (event.detail ? '\n' + event.detail : ''))
      break
    default:
      break
  }
}

/* ---------------- 交互 ---------------- */

sendEl.addEventListener('click', send)

inputEl.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
})

inputEl.addEventListener('input', () => {
  inputEl.style.height = 'auto'
  inputEl.style.height = Math.min(96, inputEl.scrollHeight) + 'px'
})

newChatEl.addEventListener('click', () => {
  localStorage.removeItem(SESSION_KEY)
  sessionId = null
  listEl.innerHTML = '<div class="dayline"><span>今天</span></div>'
  listEl.appendChild(hintEl)
  hintEl.style.display = ''
  inputEl.focus()
})

/* ---------------- 语音输入 ----------------
   录音 → 传给 BFF 的 /api/asr → 转写结果直接发出去。
   不在页面里做识别：Chrome 自带的 webkitSpeechRecognition 走 Google 语音服务，
   本机直连和代理都超时；本地模型 894MB 也下不动。所以识别放在服务端，
   换供应商只改 ASR_URL，前端一行不用动。 */

const PLACEHOLDER = inputEl.placeholder
let recorder = null
let recChunks = []
let recStream = null
let recMime = ''
let recTimer = null
const MAX_RECORD_MS = 30000

function toast (message, ms = 3600) {
  let node = document.querySelector('.toast')
  if (!node) {
    node = el('div', 'toast')
    document.querySelector('.phone').appendChild(node)
  }
  node.textContent = message
  node.classList.add('show')
  clearTimeout(node.hideTimer)
  node.hideTimer = setTimeout(() => node.classList.remove('show'), ms)
}

function setRecording (on) {
  micEl.classList.toggle('rec', on)
  micEl.setAttribute('aria-pressed', on ? 'true' : 'false')
  inputEl.placeholder = on ? '正在听…说完再点一下麦克风' : PLACEHOLDER
}

async function toggleMic () {
  if (recorder && recorder.state === 'recording') { stopRecording(); return }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('这个浏览器打不开麦克风，换 Chrome / Edge 或直接用键盘输入')
    return
  }
  micEl.classList.add('busy')
  try {
    recStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    })
  } catch (error) {
    micEl.classList.remove('busy')
    toast(error && error.name === 'NotAllowedError'
      ? '需要允许麦克风权限才能说话（地址栏左侧可以改）'
      : '打不开麦克风：' + (error && error.message ? error.message : '未知原因'))
    return
  }
  if (!window.isSecureContext) {
    micEl.classList.remove('busy')
    recStream.getTracks().forEach(track => track.stop())
    toast('手机上用语音需要 https：局域网 http 地址浏览器不给麦克风权限')
    return
  }

  recMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', ''].find(type => !type || (window.MediaRecorder && MediaRecorder.isTypeSupported(type))) || ''
  recChunks = []
  recorder = new MediaRecorder(recStream, recMime ? { mimeType: recMime } : undefined)
  recorder.ondataavailable = event => { if (event.data && event.data.size) recChunks.push(event.data) }
  recorder.onstop = () => { finishRecording().catch(error => toast('语音上传失败：' + error.message)) }
  recorder.start()
  micEl.classList.remove('busy')
  setRecording(true)
  recTimer = setTimeout(() => { if (recorder && recorder.state === 'recording') stopRecording() }, MAX_RECORD_MS)
}

function stopRecording () {
  clearTimeout(recTimer)
  if (recorder && recorder.state === 'recording') recorder.stop()
  setRecording(false)
}

async function finishRecording () {
  const type = recMime || 'audio/webm'
  const blob = new Blob(recChunks, { type })
  recChunks = []
  if (recStream) { recStream.getTracks().forEach(track => track.stop()); recStream = null }
  if (blob.size < 1200) { toast('没录到声音，再说一次试试'); return }

  micEl.classList.add('busy')
  try {
    const response = await fetch('./api/asr', { method: 'POST', headers: { 'Content-Type': type }, body: blob })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload.ok) {
      toast(payload.reason || ('语音识别不可用（HTTP ' + response.status + '）')
        + (payload.hint ? '\n' + payload.hint : ''), 6000)
      return
    }
    const text = String(payload.text || '').trim()
    if (!text) { toast('没听清，再说一次'); return }
    inputEl.value = text
    send()
  } finally {
    micEl.classList.remove('busy')
  }
}

micEl.addEventListener('click', () => { toggleMic() })

inputEl.focus()
