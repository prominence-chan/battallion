// Re-grades a submitted daily set on the server (pure: no AWS, tests load it directly). The page only
// sends what you typed for each prompt (plus the judge's new answer when one was accepted); the score
// comes from running the same matching the page runs (api/core.mjs is generated from src/lib/core.ts)
// against today's set, and judge-accepted answers only count if the judge really accepted them.
import { GRADE_INFO, ROUNDS, buildIndex, gradeOf, matchAnswer, normalize, playable, questionsForDay } from './core.mjs';

const TIERS = ['schooler', 'rare', 'deepcut'];
const norm = (s) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The ids of day `n`'s set: frozen days as published, the rest by the rotation. */
export function dayIds(questions, days, n) {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const frozen = days?.[n];
  if (frozen && frozen.every((id) => byId.has(id))) return frozen.slice();
  return questionsForDay(questions, n).map((q) => q.id);
}

/**
 * Grade a submission. `questions` is questions.json's list (raw: `answers` + scraped `more`), `extras(qid, q)`
 * resolves to the judge-accepted new answers for that prompt ([{answer, tier}]). Returns
 * {ok: true, score, grades} or {ok: false, error}.
 */
export async function gradeDay({ questions, days, day, ids, guesses, extras }) {
  const want = dayIds(questions, days, day);
  if (!Array.isArray(ids) || ids.length !== want.length || ids.some((id, i) => id !== want[i])) return { ok: false, error: 'not this day’s set' };
  if (!Array.isArray(guesses) || guesses.length !== ROUNDS || want.length !== ROUNDS) return { ok: false, error: 'unfinished' };
  const byId = new Map(questions.map((q) => [q.id, q]));
  const grades = [];
  let score = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const g = guesses[i] ?? {};
    const input = typeof g.input === 'string' ? g.input.slice(0, 80) : '';
    const raw = byId.get(want[i]);
    const q = playable(raw);
    let grade = 'miss';
    const m = input.trim() ? matchAnswer(buildIndex(q), input) : null;
    if (m) grade = gradeOf(q.answers[m.idx]);
    else if (g.extra && typeof g.extra.answer === 'string' && TIERS.includes(g.extra.tier)) {
      const list = await extras(raw.id, raw);
      const hit = list.find((e) => norm(e.answer) === norm(g.extra.answer) || normalize(e.answer) === normalize(g.extra.answer));
      if (hit && TIERS.includes(hit.tier)) grade = hit.tier;
    }
    grades.push(grade);
    score += GRADE_INFO[grade].points;
  }
  return { ok: true, score, grades };
}
