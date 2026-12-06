// 小迈的工具卡片与回合汇总；不改变 Host 返回值。
window.__ModuleLoader__.load({
  id: 'dsh-plugin-xiaomai',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    // 本插件拥有的 locale 命名空间。
    const NS = 'xiaomai'
    // 每个键并列维护中英文，缺失翻译时仍回落到中文。
    const TEXT = {
      "tool.feeding": ["喂养","Feeding"],
      "tool.growth": ["生长","Growth"],
      "tool.diaper": ["便便","Diaper"],
      "tool.diary": ["随手记","Note"],
      "tool.query": ["查询","Query"],
      "tool.update": ["修改","Update"],
      "tool.search": ["知识库","Knowledge"],
      "tool.read": ["知识库","Knowledge"],
      "state.loading": ["记录中…","Recording…"],
      "state.failed": ["失败：{message}","Failed: {message}"],
      "state.saved": ["已记录","Saved"],
      "state.empty": ["已返回（无可显示内容）","Returned (nothing to show)"],
      "state.errorText": ["工具返回错误","Tool returned an error"],
      "summary.title": ["小迈","Xiaomai"],
      "summary.record": ["记录 {count} 条","{count} recorded"],
      "summary.query": ["查询 {count} 次","{count} queried"],
      "summary.update": ["修改 {count} 次","{count} updated"],
      "summary.knowledge": ["查知识库 {count} 次","{count} knowledge lookups"],
      "update.changed": ["已修改一条{label}","Updated one {label} record"],
      "update.changedFallback": ["已修改一条记录","Updated one record"],
      "query.count": ["{count} 条","{count} records"],
      "query.range": ["范围 {range}","Range {range}"],
      "knowledge.hits": ["{count} 条相关","{count} matches"],
      "knowledge.none": ["知识库未命中","No match"],
      "knowledge.chars": ["{chars} 字","{chars} chars"],
    }
    const zh = Object.fromEntries(Object.entries(TEXT).map(([key, pair]) => [key, pair[0]]))
    const en = Object.fromEntries(Object.entries(TEXT).map(([key, pair]) => [key, pair[1]]))
    const DEFAULT_TEXT = zh
    // wire tool name → 外观与文案键。
    const TOOL_META = {
      register_feeding: { labelKey: 'tool.feeding', glyph: '●' },
      register_growth: { labelKey: 'tool.growth', glyph: '▲' },
      register_diaper: { labelKey: 'tool.diaper', glyph: '■' },
      register_diary: { labelKey: 'tool.diary', glyph: '◆' },
      query_history: { labelKey: 'tool.query', glyph: '○' },
      update_record: { labelKey: 'tool.update', glyph: '✎' },
      search_knowledge: { labelKey: 'tool.search', glyph: '⌕' },
      read_knowledge: { labelKey: 'tool.read', glyph: '▤' },
    }
    // 只有写库工具计为记录。
    const RECORD_TOOLS = new Set(['register_feeding', 'register_growth', 'register_diaper', 'register_diary'])
    const FEEDING_KIND = { breast: '母乳', formula: '配方奶', mixed: '混合', solid: '辅食', water: '喝水' }
    const GROWTH_METRIC = { weight: '体重', height: '身高', head: '头围' }
    const DIAPER_KIND = { pee: '尿', poop: '便便', both: '尿+便' }
    const DIAPER_COLOR = { yellow: '黄色', green: '绿色', brown: '棕色', black: '黑色', white: '白色', red: '红色', other: '其它色' }
    const DIAPER_TEXTURE = { watery: '水样', soft: '糊状', formed: '成形', hard: '干硬', mucus: '黏液' }
    // `{name}` 占位替换。
    function interpolate(template, params) {
      if (!params) return template
      return String(template).replace(/\{(\w+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match)
    }
    // 取翻译函数；拿不到或抛错就回落到内置中文默认值。
    function translator(props) {
      const raw = props && typeof props.t === 'function' ? props.t : undefined
      return function t(key, params) {
        if (raw) {
          try {
            const value = raw(key, params)
            if (typeof value === 'string' && value !== '' && value !== key) return value
          } catch (_error) {
            // 回落
          }
        }
        const fallback = Object.prototype.hasOwnProperty.call(DEFAULT_TEXT, key) ? DEFAULT_TEXT[key] : key
        return interpolate(fallback, params)
      }
    }
    // 取工具结果里的文本块（Host 侧 render 输出的是 JSON）。
    function textOf(block) {
      const content = block && block.content
      if (!Array.isArray(content)) return ''
      return content.filter(part => part && part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text).join('\n')
    }
    function parseJson(text) {
      try { return text ? JSON.parse(text) : undefined } catch { return undefined }
    }
    // ISO 时间 → 本地 HH:mm。
    function clockOf(iso) {
      if (typeof iso !== 'string') return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      return [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
    }
    function truncate(text, max) {
      if (typeof text !== 'string') return ''
      return text.length > max ? text.slice(0, max) + '…' : text
    }
    // 字段规格负责标签、格式和时间；查询/修改/检索用独立覆盖函数。
    const labeled = labels => value => labels[value]
    const numeric = suffix => (value, record) => typeof value === 'number'
      ? String(value) + (typeof suffix === 'function' ? suffix(record) : suffix) : undefined
    const string = value => typeof value === 'string' && value ? value : undefined
    const recordNote = (_t, record) => record && record.note
    const CARD_FIELDS = {
      register_feeding: { fields: [['kind', labeled(FEEDING_KIND)], ['foodName', string],
        ['amountMl', numeric('ml')], ['durationMin', numeric('分钟')]], time: 'happenedAt', note: recordNote },
      register_growth: { fields: [['metric', labeled(GROWTH_METRIC)],
        ['value', numeric(record => record.unit || '')]], time: 'measuredAt', note: recordNote },
      register_diaper: { fields: [['kind', labeled(DIAPER_KIND)], ['color', labeled(DIAPER_COLOR)],
        ['texture', labeled(DIAPER_TEXTURE)]], time: 'happenedAt', note: recordNote },
      register_diary: { fields: [['text', value => truncate(value, 40)]], time: 'happenedAt' },
      read_knowledge: { root: true, fields: [['title', value => truncate(value, 32)]],
        note: (t, value) => value && typeof value.chars === 'number' ? t('knowledge.chars', { chars: value.chars }) : undefined },
    }
    const CARD_OVERRIDES = {
      query_history(t, value) {
        const count = value && typeof value.count === 'number' ? value.count : 0
        return { main: t('query.count', { count }), time: '',
          note: value && value.range ? t('query.range', { range: String(value.range) }) : undefined }
      },
      update_record(t, value) {
        const record = value && value.record ? value.record : undefined
        const label = record && record.id ? toolLabelOfRecord(t, value) : undefined
        return { main: label ? t('update.changed', { label }) : t('update.changedFallback'),
          time: record && record.updatedAt ? clockOf(record.updatedAt) : '', note: undefined }
      },
      search_knowledge(t, value) {
        const count = value && typeof value.count === 'number' ? value.count : 0
        const hits = value && Array.isArray(value.hits) ? value.hits : []
        const titles = hits.slice(0, 2).map(hit => hit && hit.title).filter(Boolean)
        return { main: count > 0 ? t('knowledge.hits', { count }) : t('knowledge.none'),
          time: '', note: titles.length > 0 ? titles.join(' / ') : undefined }
      },
    }
    function summarize(t, toolName, value) {
      const override = CARD_OVERRIDES[toolName]
      if (override) return override(t, value)
      const spec = CARD_FIELDS[toolName]
      if (!spec) return { main: '', time: '', note: undefined }
      const record = spec.root ? value : value && value.record ? value.record : undefined
      return {
        main: spec.fields.map(([key, format]) => format(record && record[key], record)).filter(Boolean).join(' '),
        time: clockOf(record && record[spec.time]), note: spec.note ? spec.note(t, record) : undefined,
      }
    }
    // 修改类结果里尽量还原业务类型标签。
    function toolLabelOfRecord(t, value) {
      const key = { feedings: 'tool.feeding', growth: 'tool.growth', diapers: 'tool.diaper', diary: 'tool.diary' }[value && value.collection]
      return key ? t(key) : undefined
    }
    // 失败时优先取结构化错误，其次取文本块。
    function failureText(t, block) {
      const error = block && block.error
      if (error && typeof error.reason === 'string' && error.reason) return error.reason
      const text = textOf(block).trim()
      return text ? truncate(text.replace(/^Error:\s*/, ''), 120) : t('state.errorText')
    }
    const CARD_STYLE = {
      display: 'flex', alignItems: 'baseline', gap: '8px', padding: '8px 12px', margin: '2px 0',
      border: '1px solid rgba(128, 128, 128, 0.28)', borderRadius: '10px',
      background: 'rgba(128, 128, 128, 0.07)', color: 'inherit', fontSize: '13px', lineHeight: '18px',
    }
    const LABEL_STYLE = { opacity: 0.62, flex: 'none' }
    const MAIN_STYLE = { flex: '1 1 auto', minWidth: 0 }
    const TIME_STYLE = { opacity: 0.62, flex: 'none', fontVariantNumeric: 'tabular-nums' }
    const NOTE_STYLE = { opacity: 0.55, marginLeft: '6px' }
    // 一行卡片外壳。
    function Row(glyph, label, main, time, options) {
      const failed = options && options.failed === true
      const note = options && options.note
      return h(
        'div',
        { style: failed ? Object.assign({}, CARD_STYLE, { borderColor: 'rgba(220, 80, 80, 0.55)' }) : CARD_STYLE },
        h('span', { style: LABEL_STYLE }, glyph + ' ' + label),
        h('span', { style: MAIN_STYLE }, main, note ? h('span', { style: NOTE_STYLE }, note) : null),
        time ? h('span', { style: TIME_STYLE }, time) : null,
      )
    }
    // 工具共用的行组件。
    function XiaomaiRecordRow(props) {
      const t = translator(props)
      const toolName = props && props.toolName
      const meta = TOOL_META[toolName]
      const glyph = meta ? meta.glyph : '•'
      const label = meta ? t(meta.labelKey) : String(toolName || t('summary.title'))
      try {
        const block = props && props.block
        if (!props || props.phase !== 'result') return Row(glyph, label, t('state.loading'), '')
        if (block && block.isError === true) {
          return Row(glyph, label, t('state.failed', { message: failureText(t, block) }), '', { failed: true })
        }
        const value = parseJson(textOf(block))
        if (!value || value.ok !== true) {
          const text = textOf(block).trim()
          return text ? Row(glyph, label, truncate(text, 120), '') : Row(glyph, label, t('state.empty'), '')
        }
        const summary = summarize(t, toolName, value)
        return Row(glyph, label, summary.main || t('state.saved'), summary.time, { note: summary.note })
      } catch (_error) {
        // 卡片永远不能把槽位打崩：退回一行纯文本。
        return Row(glyph, label, t('state.saved'), '')
      }
    }
    // 自定义 Chat 节点 kind（渲染器按它键控）。
    const SUMMARY_KIND = 'xiaomai-turn-summary'
    // 统计一回合里真正写库的次数（查询、修改不计入）。
    function countRecords(items) {
      return Array.isArray(items) ? items.filter(item => item && RECORD_TOOLS.has(item.name)).length : 0
    }
    // 把一条 tool/call 事件折成汇总条目。
    function summaryItem(event) {
      const data = event && event.data
      if (!data) return undefined
      let args = {}
      if (typeof data.arguments === 'string' && data.arguments) {
        try {
          const parsed = JSON.parse(data.arguments)
          if (parsed && typeof parsed === 'object') args = parsed
        } catch (_error) {
          args = {}
        }
      }
      return { callId: String(data.callId || ''), name: String(data.name || ''), args }
    }
    // 只消费顶层 tool/call；写库不足两条不产汇总卡。
    const turnSummaryDefinition = {
      kind: SUMMARY_KIND,
      target: 'chat',
      match(event) {
        if (!event || event.type !== 'tool/call') return null
        const data = event.data
        if (!data || typeof data.name !== 'string') return null
        if (!Object.prototype.hasOwnProperty.call(TOOL_META, data.name)) return null
        // PTC 子调用不参与：它们由父调用的行承载。
        if (data.parentCallId !== undefined && data.parentCallId !== null && data.parentCallId !== '') return null
        const turn = data.turn
        if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn < 0) return null
        return { id: 'turn:' + turn, role: 'start' }
      },
      start(_context, match) {
        const item = summaryItem(match.event)
        return { turn: match.event.data.turn, items: item ? [item] : [] }
      },
      update(context, match) {
        const item = summaryItem(match.event)
        if (!item) return context.state
        if (context.state.items.some(existing => existing.callId === item.callId)) return context.state
        return { turn: context.state.turn, items: context.state.items.concat([item]) }
      },
      buildViewNode(context) {
        if (!context.start || !context.state || context.state.items.length === 0) return null
        if (countRecords(context.state.items) < 2) return null
        return {
          key: context.key, kind: SUMMARY_KIND, id: context.id, target: 'chat',
          anchorSeq: context.start.event.seq, location: context.start.location, visibility: 'visible',
          data: { turn: context.state.turn, items: context.state.items },
        }
      },
    }
    // 依动作计数，查询和修改不算新记录。
    function XiaomaiTurnSummary(props) {
      const t = translator(props)
      try {
        const data = props && props.node && props.node.data
        const items = data && Array.isArray(data.items) ? data.items : []
        const records = countRecords(items)
        const categories = {
          query: ['query_history'], update: ['update_record'], knowledge: ['search_knowledge', 'read_knowledge'],
        }
        const counts = { record: records }
        for (const [key, tools] of Object.entries(categories)) counts[key] = items.filter(item => item && tools.includes(item.name)).length
        const parts = Object.entries(counts).filter(([, count]) => count > 0)
          .map(([key, count]) => t('summary.' + key, { count }))
        if (parts.length === 0) return null
        return Row('◆', t('summary.title'), parts.join(' · '), '')
      } catch (_error) {
        return null
      }
    }

    return {
      inject: ['slots', 'uiConversation', 'locale'],
      // 注册字典、工具行和回合汇总。
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'xiaomai: dictionaries')
        const registerView = (slot, key, id, component) => ctx.slots.inject(slot, () =>
          ctx.slots.register({ name: slot, key, id, locale: NS }, component))
        for (const toolName of Object.keys(TOOL_META)) {
          registerView('tool.call.toolview', toolName, 'xiaomai-' + toolName, XiaomaiRecordRow)
        }
        ctx.effect(() => ctx.uiConversation.events.register(turnSummaryDefinition), 'xiaomai: turn summary node')
        registerView('conversation.chat.node', SUMMARY_KIND, SUMMARY_KIND, XiaomaiTurnSummary)
      },
    }
  },
})
