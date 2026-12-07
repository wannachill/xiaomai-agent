# 任务书：人设去实例化 —— 从「某个宝宝」变成「每个宝宝」

## 一句话目标

`AGENTS.md` 只留**不可逾越的红线**（不含任何具体家庭信息）；宝宝相关的全部信息由 `read_profile` 提供，并新增 `focus` 让工具自己算「这个月龄该看什么」，使同一个 agent 在不同用户手里自动变成不同的助手。

## 为什么是现在（必须知道的三个实测结论）

1. **`AGENTS.md:7` 仍在写死实例**：「说话的是爸爸；宝宝小名小麦/小迈」。这与第 9 行「只以 `read_profile` 为准」并存，等于给模型两个真相源。
2. **`AGENTS.md:38` 的示例把月龄示范成了 2 月龄**：「`search_knowledge` 用 1-3 个短关键词（「2月龄 奶量」…）」。模型会照抄这个数字，于是 10 月龄的宝宝也在搜「2月龄」——这是「只针对某个月龄」的真正来源，不是知识库缺内容（`knowledge/monthly/` 已覆盖 0–12 月龄）。
3. **不要走「运行时注入一段事实」这条路，实测无效**：用 overlay 覆盖 `system-prompt.personaPrefix` 注入「宝宝叫豆豆、5 个月」，再问「宝宝叫什么？多大？」，模型仍然调 `read_profile` 并回答「小麦、2 个月、配方奶」，完全无视注入。原因是人设里「档案是唯一权威」优先级更高。**结论：动态适配必须落在工具返回值上，不能靠再写一份事实。**

## 设计原则（三条，改代码时不许违背）

| 层 | 载体 | 变化频率 | 放什么 |
|---|---|---|---|
| 红线 | `AGENTS.md` | 随版本发布 | 医疗禁区、不编造、时间口径、来源标注、写权限、工具纪律、回复形态。**零实例信息** |
| 事实 | `mock/db/profile.json` + `read_profile` | 用户手填 | 五项（姓名/生日/性别/喂养方式/过敏） |
| 适配 | `read_profile` 返回的 `focus`（派生，不落库） | 每天变 | 月龄段、该读的文档、起步关键词、下一个里程碑 |

- **单一真相**：姓名、月龄、性别、喂养方式、过敏只能来自 `read_profile`。人设、前端文案、eval 语料里都不许出现具体值。
- **派生不进库**：`focus` 和 `age` 一样是算出来的。写进 `profile.json` 就会过期。
- **一处定义**：`focus` 的月龄段映射写在 `dsh-plugin-xiaomai/profile.js`，是唯一真源；`spec/tools.json` 只声明返回结构。

---

## T1 人设剥离实例信息（`AGENTS.md`）

### T1.1 在「## 身份」之前插入一节

```markdown
## 这个家庭

本文件不含任何具体家庭信息，这是刻意的。宝宝的姓名、生日、性别、喂养方式、过敏，
以及据此算出的月龄、本月龄段该读的文档，全部来自 `read_profile`。

- 不要在本文件里写入姓名、月龄、性别、喂养方式，也不要沿用任何示例里的具体数字——
  写在这里的值会变成第二个真相源，并且永远不会随宝宝长大而更新。
- 「小迈」是助手名，不是宝宝的小名。宝宝叫什么以 `baby.name` 为准；没填就叫「宝宝」。
```

### T1.2 改写「## 身份」小节

删掉「面对的是一家人，说话的是爸爸；宝宝小名小麦/小迈。」，替换为：

```markdown
- 对方是谁、该怎么称呼，从对话里判断；不确定就用「你」，**不要假设是爸爸还是妈妈**，
  也不要假设家里只有一位照护人。
- 语气：短、稳、不卖萌。一句话确认，不加感叹号，不用 emoji。
- 你不知道的事情不要编。**宝宝的姓名、生日、性别、喂养方式、过敏只以 `read_profile` 为准**——
  档案是家长在页面手填的，比这里的描述、比你的印象都权威。
```

（第三句是原有的，保留原文。）

### T1.3 修掉示例里的月龄

`## 知识库与建议` 的「怎么查」一条，把 `（「2月龄 奶量」「辅食 过敏」「肠胀气 安抚」）` 改成：

```markdown
- **怎么查**：`search_knowledge` 用 1-3 个短关键词，**月龄相关的先取 `focus.keywords`**（如「5月龄 奶量」），不要整句粘贴，也不要用示例数字。没搜到就换一组词再搜，**最多两次**；要读全文用 `read_knowledge`（docId 来自搜索结果）。
```

### T1.4 新增「## 按月龄对准」一节（放在「## 先读档案」之后）

```markdown
## 按月龄对准

`read_profile` 的 `focus` 就是「这个宝宝现在该看什么」，不用你自己推月龄段：

- `focus.monthBand` 是月龄段（`0-1` / `1-3` / `4` / `5-6` / `7-9` / `10-12` / `12+`）。
- `focus.docs` 是本月龄段该读的文档，**优先 `read_knowledge` 读它**，比泛搜准。
- `focus.keywords` 是给 `search_knowledge` 的起步关键词。
- `focus.next` 只在临近时出现（如「再过 12 天该准备辅食」）。家长问到了就提一句，**没问不要主动播报**。
- `focus` 为 `null` = 生日没填。此时不谈月龄，也不给任何按月龄的达标判断。
```

### T1.5 检查全文

确认 `AGENTS.md` 里不再有：具体姓名、`X 月龄` 这类固定数字（`月龄` 作为概念词可以出现）、爸爸/妈妈的角色假设。

改完必须跑 `node tools/sync-sources.mjs`，它会把 persona 同步到 `preset-source/xiaomai/cordis.patch.yml`；不跑会被 pre-commit 的 `--check` 拦下。

---

## T2 给 `read_profile` 增加派生字段 `focus`

### T2.1 `spec/tools.json` 的 `profile` 节加一段说明（不新增用户字段）

在 `profile` 节里加 `focus` 描述（仅文档作用，五个用户字段一个都不加）：

```json
"focus": {
  "note": "派生字段，不落库。按月龄算出本月龄段该读的知识库文档与起步关键词，由 profile.js 的 focusOf 生成，文档路径必须真实存在于 knowledge/ 下。"
}
```

### T2.2 `dsh-plugin-xiaomai/profile.js` 新增 `focusOf`

```js
/** 月龄段 → 该读的文档与起步关键词。这是「动态适配」的唯一真源，改这里就够了。 */
const BANDS = [
  { max: 1,  band: '0-1',   docs: ['monthly/01-1到3月龄.md'], keywords: ['月龄', '奶量', '睡眠'] },
  { max: 3,  band: '1-3',   docs: ['monthly/01-1到3月龄.md'], keywords: ['月龄', '奶量', '肠胀气', '趴'] },
  { max: 4,  band: '4',     docs: ['monthly/02-4月龄.md'],    keywords: ['4月龄', '翻身', '睡眠倒退'] },
  { max: 6,  band: '5-6',   docs: ['monthly/03-5到6月龄.md'], keywords: ['5月龄', '辅食准备', '靠坐'] },
  { max: 9,  band: '7-9',   docs: ['monthly/04-7到9月龄.md'], keywords: ['7月龄', '爬', '辅食进阶'] },
  { max: 12, band: '10-12', docs: ['monthly/05-10到12月龄.md'], keywords: ['10月龄', '扶走', '语言'] },
  { max: Infinity, band: '12+', docs: ['growth/01-生长与儿保.md'], keywords: ['幼儿', '生长', '儿保'] },
]
/** 只在临近 45 天内出现的里程碑提醒；给太多就是噪音。 */
const NEXT = [
  { atMonths: 4,  label: '翻身期',   doc: 'monthly/02-4月龄.md' },
  { atMonths: 6,  label: '准备辅食', doc: 'feeding/02-辅食添加.md' },
  { atMonths: 12, label: '周岁体检', doc: 'growth/01-生长与儿保.md' },
]
```

`focusOf(age, now)` 的行为：

- `age` 为 `null` → 返回 `null`（生日没填）。
- 否则按 `age.months` 找第一个 `months <= max` 的 band。
- `next`：算出「满 `atMonths` 个月」那一天，与今天相差 `inDays`；只保留 `0 <= inDays <= 45` 的那一项，取最近的一个；没有就 `null`。
- 返回 `{ monthBand, docs, keywords, next }`。

`summarize()` 的返回值里加 `focus: focusOf(age, now)`。**不要**写进 `writeProfile` 的文档——派生值不落库。

### T2.3 `dsh-plugin-xiaomai/tools.js` 的 `read_profile` 输出 schema

加：

```js
focus: { type: 'json', description: '派生：本月龄段该读的文档、起步关键词、临近里程碑；生日没填时为 null。不要自己推算' },
```

**类型用 `json`**，不要写成 `string` 或 `array`——P47 的教训：类型要按「最空的那份数据」定，`null` 必须被允许。

### T2.4 防止映射静默失效

`focus.docs` 与 `NEXT.doc` 是硬编码路径。文档改名后这里不会报错，只会让「月龄对准」悄悄退化成泛搜。在 `tools/lint-db.mjs`（或新建 `tools/lint-focus.mjs` 并挂进 `.githooks/pre-commit`）里加一条断言：`BANDS` 与 `NEXT` 引用的每个路径，必须存在于 `knowledge/` 下，否则 `exit 1`。

---

## T3 前端与数据去实例化

- `app/web/index.html:74`：`placeholder="小名就行，比如小麦"` → `placeholder="宝宝小名"`。
- `app/web/index.html` 的 `title` 与 `.nav-title` 保留「小迈」——那是助手品牌，不是宝宝名。
- `app/web/app.js:533` 的 `ALLERGY_LABEL` 里 `wheat: '小麦'` **必须保留**：那是过敏原名，不是宝宝名。别误删。
- `mock/db/profile.json` 是**用户数据**，不要清空、不要改字段值，也不要把它当默认模板——空档案由 `profile.js` 的 `emptyDoc()` 提供。
- 可选（有时间再做）：档案抽屉顶部显示一行「本月龄段：5–6 月龄」，让用户看得见适配结果。

---

## T4 记一条坑位（原样插入 `docs/pitfalls.md`）

在 P47 之后加（正文按现有格式写在对应章节）：

- 速查表：`| P48 | 用 overlay 注入「当前家庭事实」，模型仍按档案答 | 事实只有一份真源；要动态适配就改工具返回值，别再造第二份事实 |`
- 正文要点：实测把 `personaPrefix` 覆盖成「宝宝叫豆豆、5 个月」，模型仍调 `read_profile` 并回答「小麦、2 个月」。原因不是注入没生效，而是人设里「档案是唯一权威」优先级更高。**结论：动态能力要落在工具返回值（`focus`）上，落在提示词注入上一定会被更强的红线压掉。**

---

## 明确不做（避免过度设计）

- **不改五个档案字段**：姓名、生日、性别、喂养方式、过敏，是用户定的。
- **不做多宝宝**（`children[]`）：当前单例 `baby` 不变。真要做是独立一轮。
- **不做记忆/remember**：`focus` 不是记忆，是从档案派生的。对话里沉淀的事实是另一件事。
- **不改 `knowledge.js` 的检索打分**：本轮只让 `focus` 指路，不动 BM25 权重。
- **不加照护人字段**：谁在说话从对话判断，写进档案又会漂移（今天爸爸、明天奶奶）。
- **不动品牌名**：`小迈`、卡片标题、`preset` 的 `name` 都不改。

---

## 验收（缺一项都不算完）

```bash
node tools/sync-sources.mjs            # persona 同步到 preset，且输出 identical: true
node tools/lint-db.mjs --self-test     # 含档案分支
node tools/lint-focus.mjs              # 新增：focus 引用的文档路径都存在
node tools/check-contract.mjs --self-test
node eval/run.mjs --jobs 4             # 38 例，c40（档案全空）必须过
```

真实提问三条（用 `curl -N -X POST /api/chat`，服务在 8787）：

1. 档案填「豆豆 / 2026-06-01 / 女 / 母乳 / 过敏 []」，问「她现在多大？该注意什么」→ 应说约 6 个月，并提辅食准备（`focus.next`），**不许出现小麦或 2 月龄**。
2. 同一份档案问「该练什么」→ 应 `read_knowledge` 读 `monthly/03-5到6月龄.md`，而不是泛搜。
3. 清空生日，问「几个月了」→ 应说档案没填生日、算不了，`focus` 为 `null` 时不谈任何月龄达标判断。

页面：打开 8787，档案抽屉能正常打开与保存，`placeholder` 已无「小麦」。

---

## 提交

一次提交，message 写明「人设去实例化 + focus 派生」。提交前钩子必须全绿。
