#!/usr/bin/env node
// 输入契约参考；由 tools/check-contract.mjs 验证，不代替 dsh 插件的 live 验收。
// 用法：
//   node tools.mjs list
//   node tools.mjs call register_feeding '{"kind":"formula","amountMl":90,"happenedAt":"2026-11-13T09:20:00+08:00"}'
//   node tools.mjs call query_history '{"range":"today"}'
// 复用 contract.js 校验；契约维护规则见 docs/pitfalls.md 的「关键真源速查」。

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPEC, specViolations, modificationViolations } from '../dsh-plugin-xiaomai/contract.js';
import { withDatabaseLock, writeCollection, nextId } from '../dsh-plugin-xiaomai/storage.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DB = join(HERE, 'db');

const TOOL_TO_COLLECTION = {
  register_feeding: 'feedings',
  register_growth: 'growth',
  register_diaper: 'diapers',
  register_diary: 'diary',
};

// spec types 枚举为单数语义标签，映射到物理集合名
const TYPE_TO_COLLECTION = {
  feeding: 'feedings',
  growth: 'growth',
  diaper: 'diapers',
  diary: 'diary',
};

const readDb = (name) => {
  const f = join(DB, `${name}.json`);
  if (!existsSync(f)) return { schemaVersion: 1, collection: name, records: [] };
  return JSON.parse(readFileSync(f, 'utf8'));
};
const writeDb = (name, data) => writeCollection(DB, name, data);

function validate(tool, args) {
  const errors = specViolations(tool, args);
  if (errors.length) throw new Error(errors.join('; '));
}

function rangeBounds(range) {
  const now = new Date();
  const at = (d, h, m) => { const x = new Date(d); x.setHours(h, m, 0, 0); return x; };
  if (range === 'today') return [at(now, 0, 0), now];
  if (range === 'yesterday') { const y = new Date(now); y.setDate(y.getDate() - 1); return [at(y, 0, 0), at(now, 0, 0)]; }
  if (range === 'week') { const s = new Date(now); s.setDate(s.getDate() - 7); return [s, now]; }
  if (range === 'month') { const s = new Date(now); s.setMonth(s.getMonth() - 1); return [s, now]; }
  return null;
}

async function call(tool, args) {
  validate(tool, args);
  const operation = () => callValidated(tool, args);
  return TOOL_TO_COLLECTION[tool] || tool === 'update_record'
    ? withDatabaseLock(DB, operation) : operation();
}

async function callValidated(tool, args) {

  if (TOOL_TO_COLLECTION[tool]) {
    const collection = TOOL_TO_COLLECTION[tool];
    const db = readDb(collection);
    const record = { id: nextId(collection), createdAt: new Date().toISOString(), ...args };
    db.records.push(record);
    await writeDb(collection, db);
    return { ok: true, tool, collection, record, total: db.records.length };
  }

  if (tool === 'query_history') {
    let targets;
    if (args.types && args.types.length) {
      targets = args.types.map((t) => {
        const collection = TYPE_TO_COLLECTION[t];
        if (!collection) throw new Error(`参数 types 取值非法: ${t}，允许 ${Object.keys(TYPE_TO_COLLECTION).join('/')}`);
        return collection;
      });
    } else {
      targets = Object.values(TOOL_TO_COLLECTION);
    }
    const bounds = args.range === 'custom'
      ? [new Date(args.from), new Date(args.to)]
      : rangeBounds(args.range);
    if (!bounds) throw new Error('range=custom 时必须给 from/to');
    const [from, to] = bounds;
    const hits = [];
    for (const c of targets) {
      const db = readDb(c);
      for (const r of db.records) {
        if (r.deletedAt && args.includeDeleted !== true) continue;
        const t = new Date(r.measuredAt || r.happenedAt || r.createdAt);
        if (t >= from && t <= to) hits.push({ collection: c, ...r });
      }
    }
    const time = row => Date.parse(row.measuredAt || row.happenedAt || row.createdAt);
    hits.sort((a, b) => time(a) - time(b));
    return { ok: true, tool, range: args.range, count: hits.length, records: hits };
  }

  if (tool === 'update_record') {
    for (const [registerTool, c] of Object.entries(TOOL_TO_COLLECTION)) {
      const db = readDb(c);
      const idx = db.records.findIndex((r) => r.id === args.recordId);
      if (idx >= 0) {
        if (db.records[idx].deletedAt) throw new Error('这条已经删了，不能改');
        if (['id', 'deletedAt', 'deletedReason'].some(field => Object.hasOwn(args.patch, field))) throw new Error('不能修改记录标识或删除状态');
        const errors = modificationViolations(registerTool, db.records[idx], args.patch);
        if (errors.length) throw new Error(errors.join('; '));
        db.records[idx] = { ...db.records[idx], ...args.patch, updatedAt: new Date().toISOString() };
        await writeDb(c, db);
        return { ok: true, tool, collection: c, record: db.records[idx] };
      }
    }
    throw new Error(`未找到 recordId: ${args.recordId}（应先 query_history 定位）`);
  }

  throw new Error(`工具未实现: ${tool}`);
}

const [cmd, a1, a2] = process.argv.slice(2);
try {
  if (cmd === 'list') {
    console.log(JSON.stringify(SPEC.tools.map((t) => ({ name: t.name, required: t.parameters.required, desc: t.description.slice(0, 40) })), null, 2));
  } else if (cmd === 'call') {
    if (!a1) throw new Error('用法: node tools.mjs call <tool> <jsonArgs>');
    const args = a2 ? JSON.parse(a2) : {};
    console.log(JSON.stringify(await call(a1, args), null, 2));
  } else {
    console.log('用法: node tools.mjs list | node tools.mjs call <tool> <jsonArgs>');
  }
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: e.message }));
  process.exit(1);
}
