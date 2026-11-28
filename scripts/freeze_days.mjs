// Before changing the question pool: record the sets for every day that has already gone out (through
// tomorrow, for timezone slack) into questions.json "days", so the archive and today's set stay put.
// Usage: node scripts/freeze_days.mjs [path/to/questions.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { questionsForDay, todayNumber } from '../src/lib/core.ts';
const path = process.argv[2] ?? new URL('../public/data/questions.json', import.meta.url);
const data = JSON.parse(readFileSync(path, 'utf8'));
data.days ??= {};
const byId = new Set(data.questions.map((q) => q.id));
for (let d = 1; d <= todayNumber() + 1; d++) {
  if (data.days[d]?.every((id) => byId.has(id))) continue;
  data.days[d] = questionsForDay(data.questions, d).map((q) => q.id);
}
writeFileSync(path, JSON.stringify(data, null, 1));
console.log('frozen days', Object.keys(data.days).join(','));
