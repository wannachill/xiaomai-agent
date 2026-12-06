#!/usr/bin/env node
/**
 * Canonical sources: AGENTS.md + .dsh/skills/xiaomai-record/SKILL.md.
 * Generated copies: preset-source/xiaomai/{cordis.patch.yml,skills/.../SKILL.md}.
 * node tools/sync-sources.mjs                 write and verify both
 * node tools/sync-sources.mjs --check         read-only; drift exits 1
 * node tools/sync-sources.mjs --self-test     check real sources + temp drift tests
 * --root <workspace> is supported for isolated fixtures; defaults to this repo.
 * Script copying works on Windows without symlink permissions and survives clones.
 */
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const self = fileURLToPath(import.meta.url);
const argv = process.argv.slice(2);
const rootArg = argv.indexOf('--root');
if (rootArg >= 0 && !argv[rootArg + 1]) throw new Error('--root requires a directory');
const root = rootArg < 0 ? path.resolve(path.dirname(self), '..') : path.resolve(argv[rootArg + 1]);
const checkOnly = argv.includes('--check') || argv.includes('--self-test');
const srcFile = 'AGENTS.md';
const personaFile = 'preset-source/xiaomai/cordis.patch.yml';
const skillFile = '.dsh/skills/xiaomai-record/SKILL.md';
const skillCopy = 'preset-source/xiaomai/skills/xiaomai-record/SKILL.md';
const read = file => fs.readFileSync(path.join(root, file));
const normalize = text => text.replace(/\r\n/g, '\n');

function block(text) {
  const lines = normalize(text).split('\n');
  const matches = lines.map((line, i) => /^\s*prefix:\s*\|-?\s*$/.test(line) ? i : -1).filter(i => i >= 0);
  if (matches.length !== 1) throw new Error('Expected exactly one persona prefix block');
  const key = matches[0];
  const keyIndent = lines[key].match(/^\s*/)[0].length;
  let indent = null;
  let end = lines.length;
  for (let i = key + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const width = lines[i].match(/^\s*/)[0].length;
    if (indent === null) {
      if (width <= keyIndent) throw new Error('Empty persona block; refusing to guess indentation');
      indent = width;
    }
    if (width < indent) { end = i; break; }
  }
  if (indent === null) throw new Error('Empty persona block');
  return { lines, key, indent, end };
}

function stripEnd(lines) {
  while (lines.length && lines.at(-1) === '') lines.pop();
  return lines;
}

try {
  // Read and validate every source before writing any generated file.
  const source = stripEnd(normalize(read(srcFile).toString('utf8')).split('\n'));
  const original = normalize(read(personaFile).toString('utf8'));
  const { lines, key, indent, end } = block(original);
  const rendered = source.map(line => line === '' ? '' : ' '.repeat(indent) + line);
  const next = [...lines.slice(0, key + 1), ...rendered, ...lines.slice(end)].join('\n');
  const skill = read(skillFile);
  const oldSkill = read(skillCopy);
  if (!checkOnly) {
    if (next !== original) fs.writeFileSync(path.join(root, personaFile), next, 'utf8');
    if (!skill.equals(oldSkill)) fs.writeFileSync(path.join(root, skillCopy), skill);
  }

  // Parse generated persona back rather than trusting the renderer. Skill is byte-for-byte.
  const generated = normalize(read(personaFile).toString('utf8'));
  const back = block(generated);
  const extracted = stripEnd(back.lines.slice(back.key + 1, back.end)
    .map(line => line.trim() ? line.slice(back.indent) : ''));
  const personaSame = source.join('\n') === extracted.join('\n') && next === generated;
  const skillSame = skill.equals(read(skillCopy));
  console.log(`persona identical: ${personaSame} (${source.join('\n').length} characters)`);
  console.log(`skill identical: ${skillSame} (${skill.length} bytes)`);
  console.log(`identical: ${personaSame && skillSame}`);
  if (!personaSame || !skillSame) {
    console.error('Source drift: run node tools/sync-sources.mjs');
    process.exitCode = 1;
  } else if (argv.includes('--self-test')) {
    const temp = fs.mkdtempSync(path.join(tmpdir(), 'xiaomai-sync-negative-'));
    for (const file of [srcFile, personaFile, skillFile, skillCopy]) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    function run(args) {
      const result = spawnSync(process.execPath, [self, '--root', temp, ...args], {
        encoding: 'utf8', windowsHide: true,
      });
      if (result.error) throw result.error;
      return result;
    }
    for (const file of [personaFile, skillCopy]) {
      const target = path.join(temp, file);
      const before = fs.readFileSync(target);
      if (file === personaFile) fs.writeFileSync(target, before.toString('utf8').replace('prefix: |-', 'prefix: |-\n' + ' '.repeat(indent) + 'DRIFT'));
      else fs.appendFileSync(target, '\nDRIFT\n');
      const negative = run(['--check']);
      assert.equal(negative.status, 1, `${file}: drift must exit 1`);
      assert.match(negative.stdout, /identical: false/);
      assert.ok(fs.readFileSync(target).includes(Buffer.from('DRIFT')), '--check must not write');
      assert.equal(run([]).status, 0, 'write mode must repair the generated copy');
      assert.equal(run(['--check']).status, 0, 'repaired sources must match');
      assert.deepEqual(fs.readFileSync(target), before, 'repair must restore exact fixture bytes');
      console.log(`${file}: negative drift identical: false, exit 1; read-only check + repair PASS`);
    }
    console.log('negative fixtures: ' + temp);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
