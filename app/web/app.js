/* 小迈手机页 · 前端交互
   和后端只约定了 SSE 事件：session / thinking / tool / tool_result / text / card / sources / done / error */

const listEl = document.getElementById('list')
let hintEl = document.getElementById('hint')
const inputEl = document.getElementById('input')
const sendEl = document.getElementById('send')
const newChatEl = document.getElementById('newChat')
const micEl = document.getElementById('mic')
const historyBtn = document.getElementById('historyBtn')
const sheetMask = document.getElementById('sheetMask')
const sheetList = document.getElementById('historyList')
const sheetClose = document.getElementById('sheetClose')

const SESSION_KEY = 'xiaomai.sessionId'
const HINT_HTML = '记一笔就说「刚喂了 90 毫升奶粉」，<br>想问就问「三个月该练趴还是翻身」。'

let sessionId = localStorage.getItem(SESSION_KEY) || null
let busy = false

/** 清空列表回到「空白新会话」。hint 是节点不是模板，重建后必须换引用，否则下次 addUser 移除的是旧节点。 */
function resetList (showHint = true) {
  listEl.innerHTML = '<div class="dayline"><span>今天</span></div>' +
    (showHint ? '<div class="hint" id="hint">' + HINT_HTML + '</div>' : '')
  hintEl = document.getElementById('hint')
}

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

/* 工具契约里的枚举 → 家长看得懂的中文。四个 register_* 各有一套，不能共用一张表：
   register_feeding 的 kind 是 formula/breast，register_diaper 的 kind 是 pee/poop/both。 */
const FEED_KIND = { formula: '配方奶', breast: '母乳', mixed: '混合喂养', solid: '辅食', water: '水' }
const DIAPER_KIND = { pee: '小便', poop: '大便', both: '大小便' }
const DIAPER_COLOR = { yellow: '黄色', green: '绿色', brown: '褐色', black: '黑色', white: '灰白', red: '带血', other: '其他颜色' }
const DIAPER_TEXTURE = { watery: '稀', soft: '糊状', formed: '成形', hard: '干硬', mucus: '带黏液' }
const GROWTH_METRIC = { weight: '体重', height: '身长', head: '头围' }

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

/** 回放历史用：同样的气泡结构，但没有进度行，也不做逐字动画。 */
function staticBotTurn () {
  const row = el('div', 'row bot')
  const bubble = el('div', 'bubble')
  const text = el('div', 'text')
  const extras = el('div', 'extras')
  bubble.append(text, extras)
  row.appendChild(bubble)
  listEl.appendChild(row)
  return { bubble, progress: null, text, extras, raw: '', typed: 0, timer: null, refs: [] }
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

/** 卡片文案：【标题】右上角时间，【主行】大号数值或性状，【说明】下面一行小字。
 *  枚举一律在这里翻成中文——「poop」是工具契约里的内部值，不该出现在家长眼前。 */
function cardView (card) {
  const isDiaper = card.tool === 'register_diaper'
  const isGrowth = card.tool === 'register_growth'
  const title = isDiaper
    ? (DIAPER_KIND[card.kind] || '大小便')
    : isGrowth
      ? (GROWTH_METRIC[card.metric] || '生长')
      : (FEED_KIND[card.kind] || (card.tool === 'register_diary' ? '随手记' : '记录'))

  let num = null
  let unit = ''
  let traits = ''
  if (isGrowth && card.value !== null) {
    num = String(card.value)
    unit = card.unit || (card.metric === 'weight' ? 'kg' : 'cm')
  } else if (card.amountMl !== null) {
    num = String(card.amountMl)
    unit = 'ml'
  } else if (isDiaper) {
    traits = [DIAPER_COLOR[card.color], DIAPER_TEXTURE[card.texture]].filter(Boolean).join(' · ')
  }

  // 大小便已经有结构化的「颜色 · 性状」，模型给的 note 基本是同一句话的复述
  // （「家长说粑粑有点稀」），再显示一遍只会显得啰嗦。其余三类没有结构化主行，note 保留。
  const note = isDiaper && traits ? '' : card.note
  return { title, num, unit, traits, note }
}

function addCard (turn, card) {
  const view = cardView(card)
  const wrap = el('div', 'card')
  const top = el('div', 'card-top')
  top.appendChild(el('span', '', '已记下 · ' + view.title))
  top.appendChild(el('span', '', timeLabel(card.at)))
  wrap.appendChild(top)

  if (view.num !== null) {
    const main = el('div', 'card-main')
    main.append(el('span', 'card-num', view.num), el('span', 'card-unit', view.unit))
    wrap.appendChild(main)
  } else if (view.traits) {
    const main = el('div', 'card-main')
    main.appendChild(el('span', 'card-trait', view.traits))
    wrap.appendChild(main)
  }

  if (view.note) wrap.appendChild(el('div', 'card-note', view.note))
  else if (view.num === null && !view.traits) wrap.appendChild(el('div', 'card-note', '已写入记录'))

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
  resetList(true)
  inputEl.focus()
})

/* ---------------- 历史对话 ---------------- */

function timeAgo (iso) {
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return ''
  const minutes = Math.round((Date.now() - then) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  const hours = Math.round(minutes / 60)
  if (hours < 24) return hours + ' 小时前'
  const days = Math.round(hours / 24)
  return days < 30 ? days + ' 天前' : new Date(then).toLocaleDateString('zh-CN')
}

function openSheet () {
  sheetMask.hidden = false
  requestAnimationFrame(() => sheetMask.classList.add('show'))
}

function closeSheet () {
  sheetMask.classList.remove('show')
  setTimeout(() => { sheetMask.hidden = true }, 180)
}

async function showHistory () {
  openSheet()
  sheetList.innerHTML = '<div class="sheet-empty">读取中…</div>'
  try {
    const response = await fetch('./api/sessions')
    const payload = await response.json()
    const items = payload?.items || []
    if (!items.length) {
      sheetList.innerHTML = '<div class="sheet-empty">还没有历史对话。<br>聊几句就会出现。</div>'
      return
    }
    sheetList.textContent = ''
    items.forEach(item => {
      const row = el('div', 'hist')
      row.dataset.id = item.id

      const main = el('button', 'hist-main')
      main.append(
        el('span', 'hist-title', item.title || '（无标题）'),
        el('span', 'hist-sub', timeAgo(item.updatedAt) + ' · ' + item.turns + ' 轮' +
          (item.preview ? ' · ' + item.preview : '')),
      )
      main.addEventListener('click', () => openSession(item.id))

      const del = el('button', 'hist-del', '删除')
      del.addEventListener('click', async event => {
        event.stopPropagation()
        if (del.dataset.armed !== '1') {
          del.dataset.armed = '1'
          del.textContent = '确认'
          del.classList.add('armed')
          setTimeout(() => {
            if (del.dataset.armed !== '1') return
            del.dataset.armed = '0'
            del.textContent = '删除'
            del.classList.remove('armed')
          }, 2600)
          return
        }
        await fetch('./api/sessions/' + item.id, { method: 'DELETE' })
        row.remove()
        if (sessionId === item.id) {
          // 正在看的这条被删了：留在原地但清掉指针，免得下一句续到不存在的会话上
          localStorage.removeItem(SESSION_KEY)
          sessionId = null
        }
        if (!sheetList.childElementCount) sheetList.innerHTML = '<div class="sheet-empty">还没有历史对话。</div>'
      })

      row.append(main, del)
      sheetList.appendChild(row)
    })
  } catch (error) {
    sheetList.innerHTML = '<div class="sheet-empty">读不到历史：' + error.message + '</div>'
  }
}

/** 回放一个会话：用户行 + 助手气泡 + 卡片 + 来源，和后端存的一致。 */
async function openSession (id) {
  const response = await fetch('./api/sessions/' + id)
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || !payload.ok) {
    sheetList.innerHTML = '<div class="sheet-empty">打开失败：' + (payload.reason || response.status) + '</div>'
    return
  }

  resetList(false)
  for (const message of payload.session.messages) {
    if (message.role === 'user') { addUser(message.text); continue }
    const turn = staticBotTurn()
    // 顺序要和实时渲染一致：卡片在前，来源在后
    ;(message.cards || []).forEach(card => addCard(turn, card))
    turn.raw = message.text || ''
    turn.refs = message.sources || []
    if (message.error) {
      turn.text.textContent = '引擎报错：' + message.error
      turn.text.classList.add('err-text')
    } else {
      finishTurn(turn)
    }
  }

  sessionId = payload.session.id
  localStorage.setItem(SESSION_KEY, sessionId)
  closeSheet()
  scrollToEnd()
  inputEl.focus()
}

historyBtn.addEventListener('click', showHistory)
sheetClose.addEventListener('click', closeSheet)
sheetMask.addEventListener('click', event => { if (event.target === sheetMask) closeSheet() })
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !sheetMask.hidden) closeSheet() })

/* ---------------- 语音输入 ----------------
   录音 → 传给 BFF 的 /api/asr → 转写结果直接发出去。
   不在页面里做识别：Chrome 自带的 webkitSpeechRecognition 走 Google 语音服务，
   本机直连和代理都超时。识别放在服务端，默认用本机 SenseVoice（离线、免费），
   也可以用 ASR_URL 指向云端，前端一行不用动。 */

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
