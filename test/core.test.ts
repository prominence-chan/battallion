import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalize, buildIndex, matchAnswer, questionsForDay, dayNumberFor, nyDate, dateForDay,
  shareText, bandFor, GRADE_INFO, MAX_SCORE, playable, type Question,
} from '../src/lib/core.ts';

const q: Question = {
  id: 't', prompt: 'Name a unit',
  answers: [
    { answer: 'Soldier', tier: 'plankton' },
    { answer: 'Delivery Drone', aliases: ['drone'], tier: 'schooler' },
    { answer: 'Enlightenment Center', aliases: ['EC'], tier: 'rare' },
    { answer: 'Cow', tier: 'deepcut', gem: true, gem_reason: 'moo' },
    { answer: 'Sage', tier: 'schooler' },
    { answer: 'Mage', tier: 'rare' },
    { answer: 'Café Robot', tier: 'rare' },
  ],
};
const idx = buildIndex(q);
const m = (s: string) => { const r = matchAnswer(idx, s); return r && { name: q.answers[r.idx].answer, exact: r.exact }; };

test('normalize', () => {
  assert.equal(normalize('  The Soldiers! '), 'soldier');
  assert.equal(normalize('Café'), 'cafe');
  assert.equal(normalize('A*'), 'a');
  assert.equal(normalize('C++'), 'cplusplus');
  assert.equal(normalize('Bellman-Ford'), 'bellmanford');
  assert.equal(normalize('glass'), 'glass');
  assert.equal(normalize('Unrolled BFS'), 'unrolledbfs');
  assert.equal(normalize('Victory Points'), 'victorypoint');
});

test('exact, alias, punctuation, plural', () => {
  assert.deepEqual(m('soldier'), { name: 'Soldier', exact: true });
  assert.deepEqual(m('SOLDIERS'), { name: 'Soldier', exact: true });
  assert.deepEqual(m('the delivery-drone'), { name: 'Delivery Drone', exact: true });
  assert.deepEqual(m('drone'), { name: 'Delivery Drone', exact: false });
  assert.deepEqual(m('ec'), { name: 'Enlightenment Center', exact: false });
  assert.deepEqual(m('cafe robot'), { name: 'Café Robot', exact: true });
});

test('typo tolerance', () => {
  assert.equal(m('soldeir')?.name, 'Soldier'); // swapped letters count as one edit
  assert.equal(m('soldir')?.name, 'Soldier'); // 1 edit, len 7
  assert.equal(m('enlightenmint centr')?.name, 'Enlightenment Center'); // 2 edits, long
  assert.equal(m('enlitenmint centr')?.name, 'Enlightenment Center'); // 3 edits, long
  assert.equal(m('enltnmnt cntr'), null); // too far gone
  assert.equal(m('delivery droen')?.name, 'Delivery Drone');
  assert.equal(m('coww')?.name, 'Cow'); // a whole word, one letter off
  assert.equal(m('sage')?.name, 'Sage'); // exact preferred over Mage
  assert.equal(m('mage')?.name, 'Mage');
  assert.equal(m('sag')?.name, 'Sage'); // start of exactly one answer
  assert.equal(m('age'), null); // short and not a start: nothing
  assert.equal(m('xyz'), null);
  assert.equal(m(''), null);
});

test('smarter autocorrect', () => {
  const q2: Question = {
    id: 't2', prompt: 'p',
    answers: [
      { answer: 'voronoi_core', tier: 'deepcut' },
      { answer: 'Bug Nav', aliases: ['bugnav'], tier: 'schooler' },
      { answer: 'Unrolled BFS', tier: 'rare' },
      { answer: 'Distributed BFS', tier: 'rare' },
      { answer: 'Symmetry Manager', tier: 'rare' },
      { answer: 'Spawn Manager', tier: 'rare' },
    ],
  };
  const ix = buildIndex(q2);
  const mm = (s: string) => { const r = matchAnswer(ix, s); return r ? q2.answers[r.idx].answer : null; };
  assert.equal(mm('nav bug'), 'Bug Nav');
  assert.equal(mm('bfs unrolled'), 'Unrolled BFS');
  assert.equal(mm('bfs unroled'), 'Unrolled BFS');
  assert.equal(mm('voronoi'), 'voronoi_core');
  assert.equal(mm('voronoi core'), 'voronoi_core');
  assert.equal(mm('VoronoiCore'), 'voronoi_core');
  assert.equal(mm('symmetry'), 'Symmetry Manager');
  assert.equal(mm('bfs'), null); // part of two answers: ambiguous
  assert.equal(mm('manager'), null);
  assert.equal(mm('bugnav algorithm'), 'Bug Nav');
  assert.equal(mm('dijkstra'), null);
});

test('scraped extras play after the listed answers; source-file names match their module', () => {
  const q3 = playable({
    id: 't3', prompt: 'p',
    answers: [{ answer: 'RobotPlayer', aliases: ['robotplayer.java'], tier: 'plankton' }, { answer: 'voronoi_core', tier: 'deepcut', gem: true }],
    more: [{ answer: 'TowerTracker', tier: 'deepcut' }, { answer: 'AntColony', tier: 'deepcut' }],
  });
  assert.equal(q3.answers.length, 4);
  assert.equal(q3.answers[0].answer, 'RobotPlayer'); // judge indices (listed answers) unchanged
  const ix = buildIndex(q3);
  const mm = (s: string) => { const r = matchAnswer(ix, s); return r ? q3.answers[r.idx].answer : null; };
  assert.equal(mm('TowerTracker'), 'TowerTracker');
  assert.equal(mm('tower tracker'), 'TowerTracker');
  assert.equal(mm('TowerTracker.java'), 'TowerTracker');
  assert.equal(mm('ant_colony.py'), 'AntColony');
  assert.equal(mm('voronoi_core.py'), 'voronoi_core');
  assert.equal(mm('robotplayer.java'), 'RobotPlayer');
  assert.equal(mm('nothing.java'), null);
});

test('day numbers use New York date', () => {
  assert.equal(dayNumberFor('2026-11-28'), 1);
  assert.equal(dayNumberFor('2026-12-28'), 31);
  assert.equal(dateForDay(1), '2026-11-28');
  assert.equal(dateForDay(366), '2027-11-28');
  // 03:00 UTC Nov 29 is still Nov 28 in New York
  assert.equal(nyDate(new Date('2026-11-29T03:00:00Z')), '2026-11-28');
  assert.equal(nyDate(new Date('2026-11-29T05:30:00Z')), '2026-11-29');
});

test('daily selection: deterministic, no repeats until pool exhausted, pins override', () => {
  const pool: Question[] = Array.from({ length: 30 }, (_, i) => ({ id: `q${i}`, prompt: 'p', answers: [] }));
  const d1 = questionsForDay(pool, 1).map((x) => x.id);
  assert.deepEqual(d1, questionsForDay([...pool].reverse(), 1).map((x) => x.id));
  assert.equal(new Set(d1).size, 7);
  const firstFour = [1, 2, 3, 4].flatMap((d) => questionsForDay(pool, d).map((x) => x.id));
  assert.equal(new Set(firstFour).size, 28);
  for (let d = 1; d < 60; d++) assert.equal(new Set(questionsForDay(pool, d).map((x) => x.id)).size, 7);
  const pinned = [...pool, { id: 'special', prompt: 'p', answers: [], date: '2026-12-01' }];
  assert.equal(questionsForDay(pinned, 4)[0].id, 'special');
  assert.ok(!questionsForDay(pinned, 3).some((x) => x.id === 'special'));
});

test('share text and scoring constants', () => {
  assert.equal(MAX_SCORE, 700);
  assert.equal(GRADE_INFO.gem.points, 100);
  assert.equal(GRADE_INFO.tooclever.points, 15);
  const s = shareText('#3', 245, ['gem', 'miss', 'plankton', 'rare', 'deepcut', 'schooler', 'tooclever']);
  assert.equal(s, 'Battallion #3 🤖\n245\n\n🏆⬛🫧📡🛰️🔧🔓\nhttps://battallion.skyenxt.com');
  assert.equal(bandFor(700).title, 'Flawless Victory');
  assert.equal(bandFor(0).title, 'Died on Turn 1');
});

test('sample data matches', () => {
  const data = JSON.parse(readFileSync(new URL('../public/data/questions.json', import.meta.url), 'utf8'));
  for (const qq of data.questions as Question[]) {
    const ix = buildIndex(qq);
    qq.answers.forEach((a, i) => assert.equal(matchAnswer(ix, a.answer)?.idx, i, `${qq.id}: ${a.answer}`));
  }
});
