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
const HINT_HTML = '记一笔就说「刚喂了 90 毫升奶粉」，<br>想问就问「现在该练趴还是翻身」。'

/** 等待时轮播的话术。全部是这个产品真能做的事（怎么说才记得准、档案填了有什么用、
 *  语音怎么用），不写「正在翻资料」这类假动作——模型不一定在做那件事，一卡住就成了笑话。 */
const THINK_LINES = [
  '记一笔一句话就够：刚喂了 90 毫升奶粉',
  '档案填了生日，我才能按月份说话',
  '点一下麦克风，边说边出字',
  '奶粉、母乳、辅食、水，说一句就记下',
  '记错了就说「刚才那次奶记错了」',
  '问「现在该练什么」比问「该注意啥」好答',
  '拉了什么颜色，直接说「偏绿」就行',
  '没听懂我会反问，不会替你瞎猜',
  '换新对话也不会忘：档案和记录都还在',
  '发烧、血丝这类事，我只会建议看医生',
  '知识库里没有的，我会说没有',
  '不知道就说不确定，不编数字',
]

/** 轮播节奏：复用秒表那 400ms 心跳，每 10 拍（约 4 秒）换一句，不额外开定时器。 */
const TICK_MS = 400
const TICKS_PER_LINE = 10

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
  const bubble = el('div', 'bubble waiting')
  const progress = el('div', 'progress')
  progress.setAttribute('aria-hidden', 'true')  // 轮播话术是装饰，别让读屏每 4 秒念一遍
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

/** 等待话术的出场顺序：第一句先说人话（在想…），之后从这个随机起点绕一圈，
 *  免得每次都是同一句开场。数组本身不复制，轮播只换下标。 */
function thinkingLines (first) {
  const start = Math.floor(Math.random() * THINK_LINES.length)
  return [first, ...THINK_LINES.slice(start), ...THINK_LINES.slice(0, start)]
}

/**
 * 进度行：一句话 + 秒表。
 * `rotate` 为真时（只在「启动中 / 在想」这两段长等待里）轮播提示话术；
 * 工具阶段不轮播——那时候 label 本身就在变（查记录、查知识库），再叠话术只是噪音。
 */
function setProgress (turn, label, rotate = false) {
  if (!turn.progress) return   // 回放的历史气泡没有进度行
  turn.progress.textContent = ''
  if (!label) { stopTick(turn); return }
  turn.labelEl = el('span', 'progress-label', label)
  turn.secondsEl = el('span', 'progress-secs', '')
  turn.progress.append(el('span', 'dot'), turn.labelEl, turn.secondsEl)
  turn.lines = rotate ? thinkingLines(label) : null
  turn.lineIndex = 0
  turn.ticks = 0
  if (!turn.turnStart) turn.turnStart = performance.now()
  startTick(turn)
  scrollToEnd()
}

/* 秒表：等 5 秒不自言自语，家长会以为卡死。有数字在走，等待就是可解释的。
   轮播也挂在这一个定时器上：每拍只写两个小 span 的 textContent，
   不开新定时器、不碰 requestAnimationFrame；后台标签页由浏览器自己降频，这里不再加判断。 */
function startTick (turn) {
  if (turn.tick) return
  turn.tick = setInterval(() => {
    if (!turn.secondsEl) return
    turn.secondsEl.textContent = Math.round((performance.now() - turn.turnStart) / 1000) + 's'
    if (!turn.lines) return
    turn.ticks += 1
    if (turn.ticks % TICKS_PER_LINE) return
    turn.lineIndex = (turn.lineIndex + 1) % turn.lines.length
    turn.labelEl.textContent = turn.lines[turn.lineIndex]
  }, TICK_MS)
}

function stopTick (turn) {
  if (turn.tick) { clearInterval(turn.tick); turn.tick = null }
  turn.labelEl = null
  turn.secondsEl = null
  turn.lines = null
  turn.ticks = 0
}

function clearProgress (turn) {
  turn.progress.textContent = ''
  stopTick(turn)
  // 内容（文字/卡片）进来了就收回成内容宽：等待条是定宽条，有正文时不该还撑着 79%。
  turn.bubble?.classList.remove('waiting')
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
  // 正常回复也给一个复制：家长常要把「怎么办」发给家人或存进备忘录。
  if (body) {
    turn.extras.querySelector('.turn-actions')?.remove()
    const actions = el('div', 'turn-actions')
    const copy = el('button', 'turn-act', '复制')
    copy.type = 'button'
    copy.addEventListener('click', () => copyText(body))
    actions.appendChild(copy)
    turn.extras.appendChild(actions)
  }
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

/** 出错就把这一轮的气泡收尾，错误写进里面一张浅红小卡。
 *  为什么不再另起一行：气泡已经建好了，另起一行会在上面留下一个空气泡（截图里那个小白块）。
 *  有半截回复时也能用：原话留在上面，错误接在下面，不覆盖已说出口的话。 */
function errorInto (turn, text, raw) {
  setProgress(turn, '')
  turn.bubble?.classList.remove('waiting')
  const box = el('div', 'err-msg')
  box.appendChild(el('div', '', text))
  // 原文缩成小字保留：家长截图给客服时，request_id 比「额度不足」有用得多。
  if (raw) box.appendChild(el('div', 'err-raw', raw))

  /* 重发和复制是这段文案欠的两件事：
     「充值后再发一次」——那就给一个按钮，别让家长重新打一遍；
     「截图给客服」——那就允许带原文一键复制，比截图清楚。 */
  const actions = el('div', 'err-actions')
  if (turn.sentText) {
    const again = el('button', 'err-act', '重发这句')
    again.type = 'button'
    again.addEventListener('click', () => {
      if (busy) { toast('这一轮还没结束，等一下再重发'); return }
      again.disabled = true
      again.textContent = '已重发'
      runTurn(turn.sentText, turn.request)
    })
    actions.appendChild(again)
  }
  const copy = el('button', 'err-act', '复制')
  copy.type = 'button'
  copy.addEventListener('click', () => copyText([text, raw].filter(Boolean).join('\n')))
  actions.appendChild(copy)

  box.appendChild(actions)
  turn.extras.appendChild(box)
  scrollToEnd()
}

/** 复制：局域网 IP 下不是安全上下文，navigator.clipboard 会缺失或抛错，
 *  所以保留 textarea + execCommand 的老路——手机页最常见的访问方式恰好就是这种。 */
async function copyText (value) {
  const text = String(value || '').trim()
  if (!text) return
  try {
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard')
    await navigator.clipboard.writeText(text)
    toast('已复制')
    return
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch { ok = false }
    area.remove()
    toast(ok ? '已复制' : '复制不了，长按上面的文字手动复制')
  }
}

/* ---------------- 发送 ---------------- */

async function send () {
  const text = inputEl.value.trim()
  if (!text || busy) return

  inputEl.value = ''
  inputEl.style.height = 'auto'
  addUser(text)
  await runTurn(text)
}

/**
 * 真正发一轮。抽出来是为了让错误卡片能「重发这句」：
 * 重发不该再插一条一模一样的用户气泡，所以 addUser 留在 send 里，这里只负责提问本身。
 */
async function runTurn (text, request = null) {
  if (busy) { toast('这一轮还没结束'); return }
  busy = true
  sendEl.disabled = true

  const turn = newBotTurn()
  turn.sentText = text
  // A retry keeps both request identity and its original session, even after a session event arrived.
  turn.request = request || {
    requestId: globalThis.crypto?.randomUUID?.()
      || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
    sessionId,
  }
  setProgress(turn, '启动中…', true)

  try {
    const response = await fetch('./api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ...turn.request }),
    })
    if (!response.ok || !response.body) throw new Error('HTTP ' + response.status)

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let terminal = false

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
        if (event.type === 'done' || event.type === 'error') terminal = true
        handleEvent(turn, event)
      }
    }
    if (!terminal) throw new Error('回复中断，结果还没确认；请先查记录，避免重复登记')
  } catch (error) {
    errorInto(turn, '连不上本地服务：' + error.message + '（确认 node app/server.mjs 还在跑）')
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
      setProgress(turn, '在想…', true)
      break
    case 'thinking':
      if (!turn.lines) setProgress(turn, '在想…', true)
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
      errorInto(turn, event.message, event.detail)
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
    if (message.error) errorInto(turn, message.error)
    else finishTurn(turn)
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
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  if (!profileMask.hidden) closeProfile()
  else if (!sheetMask.hidden) closeSheet()
})

/* ---------------- 宝宝档案 ----------------
   五项由家长手填，落 mock/db/profile.json；助理侧只有一个只读工具 read_profile，
   不从这个页面以外的地方写入（两个进程同时整文件覆盖会丢更新，见 server.mjs 注释）。
   过敏是三态，前端必须原样保住：
     null = 还没问过（助理不许据此说"没有过敏"）
     []   = 已确认没有
     [{kind}] = 有过敏，喂养建议要避开 */

const PROFILE_SEEN = 'xiaomai.profileSeen'
const profileBtn = document.getElementById('profileBtn')
const profileMask = document.getElementById('profileMask')
const profileForm = document.getElementById('profileForm')
const profileCloseBtn = document.getElementById('profileClose')
const pfName = document.getElementById('pfName')
const pfBirth = document.getElementById('pfBirth')
const pfSex = document.getElementById('pfSex')
const pfFeed = document.getElementById('pfFeed')
const pfAllergy = document.getElementById('pfAllergy')
const pfAllergyNote = document.getElementById('pfAllergyNote')
const pfNoAllergy = document.getElementById('pfNoAllergy')
const pfState = document.getElementById('pfState')
const pfAge = document.getElementById('pfAge')

const SEX_LABEL = { male: '男', female: '女' }
const FEED_LABEL = { breast: '母乳', formula: '配方奶', mixed: '混合' }
const ALLERGY_LABEL = { cow_milk_protein: '牛奶蛋白', egg: '鸡蛋', peanut: '花生', soy: '大豆', wheat: '小麦', fish: '鱼', shellfish: '甲壳类', other: '其他' }
const ALLERGY_HINT = {
  none: '不勾「没有过敏」、也不选任何一项 = 还没问过，助理不会据此下结论。',
  clear: '已标记为没有过敏，助理可以给常规建议。',
  some: '助理在喂养和辅食建议里会避开这些。',
}

function buildChips (box, labels, onPick) {
  box.innerHTML = ''
  for (const [value, label] of Object.entries(labels)) {
    const chip = el('button', 'chip', label)
    chip.type = 'button'
    chip.dataset.value = value
    chip.addEventListener('click', () => { onPick(chip); syncAllergyHint() })
    box.appendChild(chip)
  }
}

/** 单选组：点已选中的再点一次 = 取消，避免"选错了改不回去"。 */
function pickSingle (box) {
  return chip => {
    const wasOn = chip.classList.contains('on')
    box.querySelectorAll('.chip').forEach(node => node.classList.remove('on'))
    if (!wasOn) chip.classList.add('on')
  }
}

function pickMulti (chip) { chip.classList.toggle('on') }

function selectedOf (box) {
  const node = box.querySelector('.chip.on')
  return node ? node.dataset.value : null
}

function setSelected (box, value) {
  box.querySelectorAll('.chip').forEach(chip => chip.classList.toggle('on', chip.dataset.value === value))
}

function setAllergyDisabled (disabled) {
  pfAllergy.querySelectorAll('.chip').forEach(chip => { chip.disabled = disabled })
  pfAllergyNote.disabled = disabled
}

function syncAllergyHint () {
  const hint = document.getElementById('pfHint')
  if (!hint) return
  const some = pfAllergy.querySelectorAll('.chip.on').length > 0
  hint.textContent = pfNoAllergy.checked ? ALLERGY_HINT.clear : some ? ALLERGY_HINT.some : ALLERGY_HINT.none
}

function ageText (age) {
  if (!age) return '生日未填'
  if (age.months < 1) return age.days + ' 天 · ' + age.weeks + ' 周'
  return age.months + ' 个月 ' + age.monthDays + ' 天'
}

function applyProfile (payload) {
  const baby = payload.baby || {}
  pfName.value = baby.name || ''
  pfBirth.value = baby.birthDate || ''
  setSelected(pfSex, baby.sex)
  setSelected(pfFeed, baby.feedingMode)
  const list = baby.allergies
  pfNoAllergy.checked = Array.isArray(list) && list.length === 0
  pfAllergy.querySelectorAll('.chip').forEach(chip => chip.classList.remove('on'))
  if (Array.isArray(list)) {
    for (const item of list) {
      const chip = pfAllergy.querySelector('[data-value="' + item.kind + '"]')
      if (chip) chip.classList.add('on')
    }
  }
  const other = Array.isArray(list) ? list.find(item => item.kind === 'other' && item.note) : null
  pfAllergyNote.value = other ? other.note : ''
  setAllergyDisabled(pfNoAllergy.checked)
  syncAllergyHint()
  pfAge.textContent = ageText(payload.age)
  pfState.classList.remove('bad')
  pfState.textContent = ''
}

async function loadProfile () {
  try {
    const response = await fetch('./api/profile')
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload.ok) throw new Error(payload.reason || '档案读不到')
    applyProfile(payload)
  } catch (error) {
    pfState.classList.add('bad')
    pfState.textContent = '档案读不到：' + error.message
  }
}

function openProfile () {
  profileMask.hidden = false
  requestAnimationFrame(() => profileMask.classList.add('show'))
  loadProfile()
}

function closeProfile () {
  profileMask.classList.remove('show')
  setTimeout(() => { profileMask.hidden = true }, 180)
  localStorage.setItem(PROFILE_SEEN, '1')
}

/** 把表单读成 baby 对象。空字符串一律归一成 null，由服务端做进一步校验。 */
function collectProfile () {
  const baby = {
    name: pfName.value.trim() || null,
    birthDate: pfBirth.value || null,
    sex: selectedOf(pfSex),
    feedingMode: selectedOf(pfFeed),
  }
  if (pfNoAllergy.checked) {
    baby.allergies = []
  } else {
    const kinds = [...pfAllergy.querySelectorAll('.chip.on')].map(chip => chip.dataset.value)
    baby.allergies = kinds.length === 0 ? null : kinds.map(kind => {
      if (kind !== 'other') return { kind }
      const note = pfAllergyNote.value.trim()
      return note ? { kind, note } : { kind }
    })
  }
  return baby
}

buildChips(pfSex, SEX_LABEL, pickSingle(pfSex))
buildChips(pfFeed, FEED_LABEL, pickSingle(pfFeed))
buildChips(pfAllergy, ALLERGY_LABEL, pickMulti)
pfNoAllergy.addEventListener('change', () => {
  if (pfNoAllergy.checked) pfAllergy.querySelectorAll('.chip.on').forEach(chip => chip.classList.remove('on'))
  setAllergyDisabled(pfNoAllergy.checked)
  syncAllergyHint()
})
profileBtn.addEventListener('click', openProfile)
profileCloseBtn.addEventListener('click', closeProfile)
profileMask.addEventListener('click', event => { if (event.target === profileMask) closeProfile() })

profileForm.addEventListener('submit', async event => {
  event.preventDefault()
  const save = profileForm.querySelector('.btn-primary')
  save.disabled = true
  pfState.classList.remove('bad')
  pfState.textContent = '保存中…'
  try {
    const response = await fetch('./api/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baby: collectProfile() }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload.ok) throw new Error(payload.reason || ('保存失败（HTTP ' + response.status + '）'))
    applyProfile(payload)
    pfState.textContent = '已保存'
    toast('档案已保存')
  } catch (error) {
    pfState.classList.add('bad')
    pfState.textContent = error.message
  } finally {
    save.disabled = false
  }
})

/** 首次进来先看一眼：生日没填就在「档案」上点个提醒，并自动引导一次。
 *  只引导一次（记住 flag），免得以后每次打开都被表单挡住聊天。 */
fetch('./api/profile').then(response => response.json()).then(payload => {
  if (!payload.ok || payload.baby.birthDate) return
  profileBtn.classList.add('need')
  if (!localStorage.getItem(PROFILE_SEEN)) setTimeout(openProfile, 900)
}).catch(() => {})

/* ---------------- 语音输入 ----------------
   流式优先：PCM 16k 逐 100ms 一帧 → WebSocket → 服务端两遍（流式抢延迟、SenseVoice 纠错）
   → partial 实时写进输入框，松手定稿，refined 静默替换错字。
   流式模型没就绪时退回整段上传 /api/asr（旧路径保留：宁可慢，也别让麦克风点了没反应）。

   不在页面里做识别：Chrome 自带的 webkitSpeechRecognition 走 Google 语音服务，
   本机直连和代理都超时。识别放在服务端，离线、免费、录音不出本机。
   小程序阶段照这个协议抄即可：onFrameRecorded 的 frameBuffer 就是同一条二进制帧。 */

const PLACEHOLDER = inputEl.placeholder
const AUTO_SEND_AFTER_VOICE = false   // 实时上屏是为了让人看得见、改得动，不替他按下发送
let recorder = null
let recChunks = []
let recStream = null
let recMime = ''
let recTimer = null
const MAX_RECORD_MS = 30000

/* 流式相关 */
let streamReady = false        // 服务端流式模型是否就绪（来自 /api/health）
let streamChecked = false
let asrWs = null
let audioCtx = null
let tapNode = null
let srcNode = null
let micStream = null
let voiceBase = ''             // 开口前输入框里已有的文字，转写结果接在它后面
let voiceText = ''             // 最新一次转写结果
let voiceRendered = ''         // 上次真正写进输入框的文本，用来判断"框里的字还是不是我们的"
let streamFailed = false

const TAP_SRC = `
class PcmTap extends AudioWorkletProcessor {
  constructor () {
    super()
    this.buf = new Float32Array(Math.round(sampleRate / 10))   // 100ms 一帧
    this.n = 0
  }
  process (inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i]
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0 }
    }
    return true
  }
}
registerProcessor('pcm-tap', PcmTap)
`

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
  inputEl.placeholder = on ? '正在听…边说边出字' : PLACEHOLDER
}

/** 服务端是流式还是只有整段识别，决定点麦克风走哪条路。只查一次。 */
async function checkStream () {
  if (streamChecked) return streamReady
  streamChecked = true
  try {
    const payload = await fetch('./api/health').then(r => r.json())
    streamReady = !!(payload && payload.asrStream && payload.asrStream.ready)
  } catch { streamReady = false }
  return streamReady
}

async function toggleMic () {
  if (recording()) {
    if (audioCtx) stopStreaming()
    else stopRecording()
    return
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('这个浏览器打不开麦克风，换 Chrome / Edge 或直接用键盘输入')
    return
  }
  if (!window.isSecureContext) {
    toast('手机上用语音需要 https：局域网 http 地址浏览器不给麦克风权限')
    return
  }
  const useStream = !streamFailed && await checkStream()
  if (useStream) await startStreaming()
  else await startBlocking()
}

function recording () {
  return (audioCtx && audioCtx.state === 'running') || (recorder && recorder.state === 'recording')
}

/* ---------- 流式（默认路径） ---------- */

async function startStreaming () {
  micEl.classList.add('busy')
  voiceBase = inputEl.value
  voiceText = ''
  voiceRendered = ''
  inputEl.dataset.voiceOwned = ''
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
  } catch (error) {
    micEl.classList.remove('busy')
    toast(error && error.name === 'NotAllowedError'
      ? '需要允许麦克风权限才能说话（地址栏左侧可以改）'
      : '打不开麦克风：' + (error && error.message ? error.message : '未知原因'))
    return
  }

  asrWs = new WebSocket(wsUrl('/api/asr-stream'))
  asrWs.binaryType = 'arraybuffer'
  const opened = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 4000)
    asrWs.onopen = () => { clearTimeout(timer); resolve(true) }
    asrWs.onerror = () => { clearTimeout(timer); resolve(false) }
  })
  if (!opened) {
    streamFailed = true
    cleanupMic()
    micEl.classList.remove('busy')
    toast('流式通道连不上，改用整段识别')
    return startBlocking()
  }

  asrWs.onmessage = event => {
    let msg
    try { msg = JSON.parse(event.data) } catch { return }
    // 静音时模型会吐「。」这类伪结果，别让它进输入框
    const meaningful = text => /[^\s\p{P}\p{S}]/u.test(text || '')
    if (msg.type === 'ready') { micEl.classList.remove('busy'); return }
    if (msg.type === 'partial' && meaningful(msg.text)) { voiceText = msg.text; renderVoice(msg.text); return }
    if (msg.type === 'final') { voiceText = meaningful(msg.text) ? msg.text : ''; renderVoice(voiceText); return }
    if (msg.type === 'refined') {
      // 精修只在明显不同时替换，避免把用户正在改的字又抹掉
      if (meaningful(msg.text) && msg.text !== voiceText) { voiceText = msg.text; renderVoice(msg.text) }
      return
    }
    if (msg.type === 'endpoint') {
      // 模型判定说完了：替用户抬手，不要让人多点一下
      if (recording()) stopStreaming()
      return
    }
    if (msg.type === 'error') { toast(msg.reason || '流式识别出错', 6000); return }
    if (msg.type === 'done') { finishVoice(); return }
  }
  asrWs.onclose = () => {
    if (recording()) { stopStreaming() }
  }

  audioCtx = new AudioContext({ sampleRate: 16000 })
  await audioCtx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP_SRC], { type: 'application/javascript' })))
  srcNode = audioCtx.createMediaStreamSource(micStream)
  tapNode = new AudioWorkletNode(audioCtx, 'pcm-tap')
  tapNode.port.onmessage = event => sendPcm(event.data, audioCtx.sampleRate)
  srcNode.connect(tapNode)

  micEl.classList.remove('busy')
  setRecording(true)
  recTimer = setTimeout(() => { if (recording()) stopStreaming() }, MAX_RECORD_MS)
}

/** 采集端采样率可能不是 16k（浏览器会忽略我们的请求），线性插值降到 16k 再发。
 *  48k→16k 抽 1/3，质量够用；不重采样会让模型听到 3 倍速的怪声。 */
function sendPcm (frame, fromRate) {
  if (!asrWs || asrWs.readyState !== 1) return
  let mono = frame
  if (fromRate !== 16000) {
    const ratio = fromRate / 16000
    const out = new Float32Array(Math.floor(frame.length / ratio))
    for (let i = 0; i < out.length; i++) {
      const pos = i * ratio
      const lo = Math.floor(pos)
      const hi = Math.min(lo + 1, frame.length - 1)
      out[i] = frame[lo] + (frame[hi] - frame[lo]) * (pos - lo)
    }
    mono = out
  }
  const pcm = new Int16Array(mono.length)
  for (let i = 0; i < mono.length; i++) {
    const v = mono[i] < -1 ? -1 : mono[i] > 1 ? 1 : mono[i]
    pcm[i] = Math.round(v * 32767)
  }
  asrWs.send(pcm.buffer)
}

/** 只有「框里的字还是我们上次写进去的那份」时才替换。
 *  用户中途自己敲了字或删了字，就把控制权交回去——语音不再抢光标。
 *  流式结果会回头改前面几个字，所以每次都是整段替换，不是追加。 */
function renderVoice (text) {
  const owned = inputEl.dataset.voiceOwned === '1'
  const expected = owned ? voiceBase + voiceRendered : voiceBase
  if (inputEl.value !== expected) return
  inputEl.dataset.voiceOwned = '1'
  inputEl.value = voiceBase + text
  voiceRendered = text
  inputEl.style.height = 'auto'
  inputEl.style.height = Math.min(inputEl.scrollHeight, 120) + 'px'
  inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length)
}

function stopStreaming () {
  clearTimeout(recTimer)
  setRecording(false)
  cleanupMic()
  if (asrWs && asrWs.readyState === 1) asrWs.send(JSON.stringify({ type: 'stop' }))
}

function cleanupMic () {
  if (tapNode) { try { tapNode.port.onmessage = null; tapNode.disconnect() } catch {} tapNode = null }
  if (srcNode) { try { srcNode.disconnect() } catch {} srcNode = null }
  if (audioCtx) { try { audioCtx.close() } catch {} audioCtx = null }
  if (micStream) { micStream.getTracks().forEach(track => track.stop()); micStream = null }
}

function finishVoice () {
  if (asrWs) { try { asrWs.close() } catch {} asrWs = null }
  inputEl.dataset.voiceOwned = ''
  if (AUTO_SEND_AFTER_VOICE) { if (inputEl.value.trim()) send(); return }
  inputEl.focus()
  if (!inputEl.value.trim()) toast('没听清，再说一次')
}

function wsUrl (path) {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  return scheme + '://' + location.host + path
}

/* ---------- 整段上传（流式不可用时的退路） ---------- */

async function startBlocking () {
  micEl.classList.add('busy')
  try {
    recStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    })
  } catch (error) {
    micEl.classList.remove('busy')
    toast('打不开麦克风：' + (error && error.message ? error.message : '未知原因'))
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
    inputEl.focus()
    if (AUTO_SEND_AFTER_VOICE) send()
  } finally {
    micEl.classList.remove('busy')
  }
}

micEl.addEventListener('click', () => { toggleMic() })

/* ---------------- 版本对不上：页面是新的，BFF 是旧的 ---------------- */

const staleBar = document.getElementById('staleBar')
const staleClose = document.getElementById('staleClose')

/** 静态文件每次请求现读磁盘，进程却是启动那一刻的代码——改完后端不重启，
 *  就会出现「页面新、BFF 旧」：错误文案、新增字段全都对不上，排查时最费时间。
 *  更早的 BFF 没有 stale 字段，所以「字段不存在」同样按旧代码处理（正是它的症状）。 */
async function checkBuild () {
  try {
    const response = await fetch('./api/health', { cache: 'no-store' })
    const health = await response.json().catch(() => null)
    staleBar.hidden = !(!health || health.stale !== false)
  } catch {
    // 连不上的情况交给发消息时的错误提示，这里不重复吵。
  }
}

if (staleClose) staleClose.addEventListener('click', () => { staleBar.hidden = true })
checkBuild()

inputEl.focus()
