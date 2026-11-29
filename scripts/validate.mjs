#!/usr/bin/env node
// Validates public/data/questions.json. Exits 1 on any error (warnings don't fail).
// Usage: node scripts/validate.mjs [path/to/questions.json]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { normalize, levenshtein, fuzzBudget, TIERS, ROUNDS } from '../src/lib/core.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? path.join(root, 'public/data/questions.json');

const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);
const verbose = process.argv.includes('--verbose');
let redundant = 0;

let data;
try {
  data = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`✖ cannot read/parse ${file}: ${e.message}`);
  process.exit(1);
}

const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

if (!data || !Array.isArray(data.questions)) {
  err('top level must be {"questions": [...]}');
} else {
  const ids = new Set();
  const pinnedPerDate = new Map();
  data.questions.forEach((q, qi) => {
    const where = `questions[${qi}]${q && q.id ? ` (${q.id})` : ''}`;
    if (!q || typeof q !== 'object') return err(`${where}: not an object`);
    if (!isStr(q.id)) err(`${where}: missing id`);
    else {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(q.id)) err(`${where}: id must be kebab-case`);
      if (ids.has(q.id)) err(`${where}: duplicate id`);
      ids.add(q.id);
    }
    if (!isStr(q.prompt)) err(`${where}: missing prompt`);
    for (const f of ['category', 'blurb']) {
      if (q[f] !== undefined && typeof q[f] !== 'string') err(`${where}: ${f} must be a string`);
    }
    if (q.sources !== undefined && !(Array.isArray(q.sources) && q.sources.every((s) => typeof s === 'string')))
      err(`${where}: sources must be an array of strings`);
    if (q.date !== undefined) {
      if (typeof q.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(q.date) || isNaN(Date.parse(q.date)))
        err(`${where}: date must be YYYY-MM-DD`);
      else pinnedPerDate.set(q.date, (pinnedPerDate.get(q.date) ?? 0) + 1);
    }
    if (!Array.isArray(q.answers) || q.answers.length === 0) return err(`${where}: answers must be a non-empty array`);
    if (q.answers.length < 10) warn(`${where}: only ${q.answers.length} answers`);

    if (q.more !== undefined && !Array.isArray(q.more)) err(`${where}: more must be an array`);
    // scraped extras (q.more) are played as answers after the listed ones: same rules, one shared key space
    const all = [...q.answers, ...(Array.isArray(q.more) ? q.more : [])];
    const listed = q.answers.length;
    let gems = 0;
    const keyOwner = new Map(); // normalized key -> answer index (into all)
    all.forEach((a, ai) => {
      const aw = ai < listed ? `${where}.answers[${ai}]${a && a.answer ? ` "${a.answer}"` : ''}` : `${where}.more[${ai - listed}]${a && a.answer ? ` "${a.answer}"` : ''}`;
      if (!a || typeof a !== 'object') return err(`${aw}: not an object`);
      if (!isStr(a.answer)) return err(`${aw}: missing answer`);
      if (!TIERS.includes(a.tier)) err(`${aw}: invalid tier "${a.tier}" (expected ${TIERS.join('|')})`);
      if (a.gem !== undefined && typeof a.gem !== 'boolean') err(`${aw}: gem must be boolean`);
      if (a.note !== undefined && typeof a.note !== 'string') err(`${aw}: note must be a string`);
      if (a.aliases !== undefined && !(Array.isArray(a.aliases) && a.aliases.every((s) => typeof s === 'string')))
        err(`${aw}: aliases must be an array of strings`);
      if (a.gem) {
        gems++;
        if (!isStr(a.gem_reason)) warn(`${aw}: gem without gem_reason`);
        if (a.tier !== 'rare' && a.tier !== 'deepcut') warn(`${aw}: gem tier is "${a.tier}" (expected rare or deepcut)`);
      } else if (a.gem_reason !== undefined) {
        warn(`${aw}: gem_reason on a non-gem answer`);
      }
      const seen = new Set();
      for (const s of [a.answer, ...(Array.isArray(a.aliases) ? a.aliases : [])]) {
        if (typeof s !== 'string') continue;
        const k = normalize(s);
        if (!k) {
          err(`${aw}: "${s}" normalizes to empty`);
          continue;
        }
        if (seen.has(k)) {
          if (s !== a.answer) {
            redundant++;
            if (verbose) warn(`${aw}: redundant alias "${s}" (normalizes to "${k}")`);
          }
          continue;
        }
        seen.add(k);
        if (keyOwner.has(k)) {
          const other = all[keyOwner.get(k)].answer;
          err(`${aw}: "${s}" collides with answer "${other}" (both normalize to "${k}")`);
        } else keyOwner.set(k, ai);
      }
    });
    if (gems < 1 || gems > 2) err(`${where}: needs 1–2 gem answers, found ${gems}`);

    // fuzzy near-collisions between different answers (could mis-grade typos)
    const keys = [...keyOwner.entries()];
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const [ka, ia] = keys[i];
        const [kb, ib] = keys[j];
        if (ia === ib || (ia >= listed && ib >= listed)) continue; // scraped-vs-scraped near names are expected (Bug1/Bug2)
        const budget = Math.min(fuzzBudget(ka.length), fuzzBudget(kb.length));
        if (budget > 0 && levenshtein(ka, kb, budget) <= budget)
          warn(`${where}: "${ka}" and "${kb}" are within typo distance (answers "${all[ia].answer}" / "${all[ib].answer}")`);
      }
    }
  });
  for (const [d, c] of pinnedPerDate) if (c > ROUNDS) err(`date ${d}: ${c} pinned questions (max ${ROUNDS})`);
  const rotation = data.questions.filter((q) => q && !q.date).length;
  if (rotation < ROUNDS) err(`only ${rotation} unpinned questions; need at least ${ROUNDS} for a daily set`);
}

for (const w of warnings) console.warn(`⚠ ${w}`);
if (redundant && !verbose) console.warn(`ℹ ${redundant} alias(es) are redundant after normalization (harmless; --verbose to list)`);
for (const e of errors) console.error(`✖ ${e}`);
const n = data?.questions?.length ?? 0;
if (errors.length) {
  console.error(`questions.json: ${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`questions.json OK: ${n} prompts, ${warnings.length} warning(s)`);
