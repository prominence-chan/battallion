import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LANDMARKS, MAX_POINTS, ladderRows, rankFor, ratingFor, scoreAt, voidRungs, VOID_ROWS, compressedVoid, compressedRows } from '../src/lib/ladder.ts';
import { dealNames, type Team } from '../src/lib/teams.ts';
import { MAX_SCORE } from '../src/lib/core.ts';

test('score -> rating curve', () => {
  assert.equal(MAX_POINTS, MAX_SCORE);
  assert.equal(ratingFor(0), 700);
  assert.equal(ratingFor(700), 4481); // only a perfect day reaches test
  assert.ok(ratingFor(685) < 4481);
  // a day of finalist and one-shot answers lands around Pantheon
  assert.ok(Math.abs(ratingFor(4 * 85 + 3 * 60) - 3201) <= 120);
  assert.equal(ratingFor(6 * 85), 3201); // six finalists
  assert.ok(ratingFor(3 * 85 + 3 * 60 + 30) > 2800);
  let prev = -Infinity;
  for (let s = 0; s <= 700; s += 0.5) {
    const r = ratingFor(s);
    assert.ok(r >= prev, `rating dips at ${s}`);
    prev = r;
  }
  assert.ok(Math.abs(scoreAt(3201) - 510) < 0.01);
});

test('ranks: perfect is #1, never level with a row above you', () => {
  assert.equal(rankFor(700), 1);
  assert.ok(rankFor(4 * 85 + 3 * 60) <= 4);
  assert.equal(rankFor(6 * 85), 2);
  assert.ok(rankFor(6 * 85 - 1) > 2);
  const rows = ladderRows();
  const ranks = rows.map((r) => r.rank);
  assert.equal(new Set(ranks).size, ranks.length, 'duplicate ranks on the ladder');
  let prev = Infinity;
  for (let s = 0; s <= 700; s += 0.25) {
    const rk = rankFor(s);
    assert.ok(rk <= prev, `rank goes up at ${s}`);
    prev = rk;
    const above = rows.filter((r) => scoreAt(r.rating) > s + 1e-9);
    const lowest = above[above.length - 1];
    if (lowest) assert.ok(lowest.rank < rk, `level with ${lowest.rank} at ${s}`);
  }
});

test('landmarks sit on the ladder at their ratings', () => {
  const rows = ladderRows();
  for (const l of LANDMARKS.filter((x) => x.kind === 'team')) {
    const row = rows.find((r) => r.landmark?.id === l.id);
    assert.ok(row, l.id);
    assert.equal(row!.rating, l.rating);
  }
  assert.equal(rows[0].landmark?.name, 'test');
  assert.equal(rows[0].rating, 4481);
  assert.equal(rows[1].landmark?.name, 'Pantheon');
});

test('team names: real list, half deep, deterministic, no repeats', () => {
  const data = JSON.parse(readFileSync(new URL('../public/data/teams.json', import.meta.url), 'utf8')) as { teams: Team[] };
  assert.ok(data.teams.length >= 600);
  const deep = data.teams.filter((t) => !t.top50).length;
  assert.ok(deep >= 300);
  const ranks = ladderRows().filter((r) => !r.landmark).map((r) => r.rank);
  const a = dealNames(ranks, data.teams, 'day:3', ['Pantheon']);
  const b = dealNames(ranks, data.teams, 'day:3', ['Pantheon']);
  const c = dealNames(ranks, data.teams, 'day:4', ['Pantheon']);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a.map((x) => x.name.toLowerCase())).size, a.length);
  assert.ok(!a.some((x) => x.name === 'Pantheon'));
  const share = a.filter((x) => !x.top50).length / a.length;
  assert.ok(share > 0.4 && share < 0.6, `deep share ${share}`);
  ranks.forEach((r, i) => {
    if (r <= 50) assert.ok(a[i].top50, `rank ${r} got a deep team`);
  });
});

test('the void: an even climb between Pantheon and test, a few rows tall once compressed, test still needs a perfect day', () => {
  const r = voidRungs();
  assert.equal(r.length, VOID_ROWS);
  const pts = [3201, ...r, 4481];
  const step = (4481 - 3201) / (VOID_ROWS + 1);
  for (let i = 1; i < pts.length; i++) assert.ok(Math.abs(pts[i] - pts[i - 1] - step) < 1e-6, 'rungs are evenly spaced');
  const c = compressedVoid();
  assert.equal(c[0], 3201);
  assert.equal(c[c.length - 1], 4481);
  assert.ok(c.length >= 5 && c.length <= 9, `${c.length - 2} compressed rungs`);
  for (let i = 2; i < c.length - 1; i++) assert.ok(c[i] - c[i - 1] > c[i - 1] - c[i - 2], 'compressed rungs spread out going up');
  assert.equal(compressedRows(3201), 0);
  assert.equal(compressedRows(4481), c.length - 1);
  for (let x = 3201; x < 4481; x += 10) assert.ok(compressedRows(x + 10) > compressedRows(x));
  assert.ok(ratingFor(699) < 4481);
  assert.equal(rankFor(699), 2);
});
