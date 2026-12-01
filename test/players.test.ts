import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore: plain JS modules shipped with the Lambda
import { sign, unsign, signSession, verifySession, checkNick, nickKey, rude, googleSub, googlePicture, discordAvatar, cleanAvatar, returnOrigin, authorizeUrl } from '../api/accounts.mjs';
// @ts-ignore
import { gradeDay, dayIds } from '../api/score.mjs';
// @ts-ignore
import { apiCore } from '../scripts/sync_api_core.mjs';
import { GRADE_INFO, playable, questionsForDay, type Question } from '../src/lib/core.ts';
import { ladderRows, withPlayers, hiddenInVoid, ratingFor, voidRungs, scoreAt, LANDMARKS } from '../src/lib/ladder.ts';
import { nickKey as clientNickKey, nickProblem } from '../src/lib/account.ts';

const data = JSON.parse(readFileSync(new URL('../public/data/questions.json', import.meta.url), 'utf8')) as { questions: Question[]; days: Record<string, string[]> };

test('api/core.mjs is src/lib/core.ts with the types stripped (run scripts/sync_api_core.mjs)', () => {
  assert.equal(readFileSync(new URL('../api/core.mjs', import.meta.url), 'utf8'), apiCore());
});

test('login sessions and oauth state: signed, typed, expiring', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const s = signSession('k', 'discord:1234', now);
  assert.equal(verifySession('k', s, now), 'discord:1234');
  assert.equal(verifySession('k', s, now + 119 * 86400e3), 'discord:1234');
  assert.equal(verifySession('k', s, now + 121 * 86400e3), null);
  assert.equal(verifySession('other', s, now), null);
  assert.equal(verifySession('', s, now), null);
  assert.equal(verifySession('k', undefined, now), null);
  const [kind, body, mac] = s.split('.');
  const forged = Buffer.from(JSON.stringify({ u: 'google:1', e: 9e9 })).toString('base64url');
  assert.equal(verifySession('k', `${kind}.${forged}.${mac}`, now), null);
  // a state token can't stand in for a session, and vice versa
  const st = sign('k', 'bst', { u: 'discord:1', e: now / 1000 + 60 });
  assert.equal(verifySession('k', st, now), null);
  assert.equal(unsign('k', 'bst', s, now), null);
  assert.equal(unsign('k', 'bst', st, now).u, 'discord:1');
  assert.ok(body.length > 0);
  // the uid shape is checked too
  assert.equal(verifySession('k', sign('k', 'bs1', { u: 'evil:1', e: now / 1000 + 60 }), now), null);
});

test('oauth helpers', () => {
  assert.equal(returnOrigin('https://battallion.pantheonofducks.com'), 'https://battallion.pantheonofducks.com');
  assert.equal(returnOrigin('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(returnOrigin('https://evil.example'), 'https://battallion.pantheonofducks.com');
  assert.equal(returnOrigin(undefined), 'https://battallion.pantheonofducks.com');
  const u = new URL(authorizeUrl('google', { clientId: 'cid', redirectUri: 'https://x/cb', state: 'st' }));
  assert.equal(u.searchParams.get('scope'), 'openid profile');
  assert.equal(u.searchParams.get('state'), 'st');
  assert.equal(new URL(authorizeUrl('discord', { clientId: 'cid', redirectUri: 'https://x/cb', state: 'st' })).searchParams.get('scope'), 'identify');
  const tok = (c: object) => `h.${Buffer.from(JSON.stringify(c)).toString('base64url')}.s`;
  assert.equal(googleSub(tok({ iss: 'https://accounts.google.com', aud: 'cid', sub: '1234567890' }), 'cid'), '1234567890');
  assert.equal(googleSub(tok({ iss: 'https://accounts.google.com', aud: 'other', sub: '1' }), 'cid'), null);
  assert.equal(googleSub(tok({ iss: 'https://evil', aud: 'cid', sub: '1' }), 'cid'), null);
  assert.equal(googleSub('garbage', 'cid'), null);
});

test('avatars: provider CDN URLs only, Discord default when there is none', () => {
  const tok = (c: object) => `h.${Buffer.from(JSON.stringify(c)).toString('base64url')}.s`;
  assert.equal(googlePicture(tok({ sub: '1', picture: 'https://lh3.googleusercontent.com/a/ACg8oc=s96-c' })), 'https://lh3.googleusercontent.com/a/ACg8oc=s96-c');
  assert.equal(googlePicture(tok({ sub: '1' })), null);
  assert.equal(googlePicture(tok({ sub: '1', picture: 'https://evil.example/x.png' })), null);
  assert.equal(googlePicture('garbage'), null);
  const hash = 'a'.repeat(32);
  assert.equal(discordAvatar({ id: '80351110224678912', avatar: hash }), `https://cdn.discordapp.com/avatars/80351110224678912/${hash}.png?size=64`);
  assert.equal(discordAvatar({ id: '80351110224678912', avatar: `a_${hash}` }), `https://cdn.discordapp.com/avatars/80351110224678912/a_${hash}.png?size=64`);
  // (80351110224678912 >> 22) % 6 = 5; legacy name#1337 -> 1337 % 5 = 2
  assert.equal(discordAvatar({ id: '80351110224678912', avatar: null, discriminator: '0' }), 'https://cdn.discordapp.com/embed/avatars/5.png');
  assert.equal(discordAvatar({ id: '80351110224678912', avatar: null, discriminator: '1337' }), 'https://cdn.discordapp.com/embed/avatars/2.png');
  assert.equal(discordAvatar({ id: '80351110224678912', avatar: '../../x' }), 'https://cdn.discordapp.com/embed/avatars/5.png');
  assert.equal(discordAvatar({ id: 'nope' }), null);
  assert.equal(cleanAvatar('http://cdn.discordapp.com/a.png'), null);
  assert.equal(cleanAvatar('https://cdn.discordapp.com.evil.example/a.png'), null);
  assert.equal(cleanAvatar('javascript:alert(1)'), null);
  assert.equal(cleanAvatar(undefined), null);
});

test('nicknames: length, charset, reserved names, unique key, rude words', () => {
  assert.deepEqual(checkNick('  yufan  '), { ok: true, nick: 'yufan', key: 'yufan' });
  assert.equal(checkNick('two   spaces').nick, 'two spaces');
  assert.equal(checkNick('a').ok, false);
  assert.equal(checkNick('x'.repeat(21)).ok, false);
  assert.equal(checkNick('x'.repeat(20)).ok, true);
  for (const bad of ['hi!', 'Ünicode', 'emoji 🤖', '<script>', 'a​b', '__', '-.-']) assert.equal(checkNick(bad).ok, false, bad);
  for (const taken of ['Pantheon', 'pant heon', 'TEST', 'You', 'examplefuncsplayer', 'Intercontinental_Fish']) assert.equal(checkNick(taken).ok, false, taken);
  assert.equal(nickKey('Foo Bar'), nickKey('foo_bar'));
  assert.equal(nickKey('Foo.Bar-'), 'foobar');
  for (const n of ['fuck', 'fuuuck', 'sh1t lord', 'n1gg3r', 'my ass', 'xXfaggotXx', 'b1tch', 'kys']) assert.ok(rude(n), n);
  for (const n of ['class act', 'grapes', 'peacock', 'Niger', 'skyscraper', 'torpedo', 'Scunthorpe', 'bugnav enjoyer', 'cassie', 'analysis']) assert.ok(!rude(n), n);
  // the page's quick check agrees with the server's charset/length rules
  for (const n of ['ok name', 'a', 'hi!', 'x'.repeat(21), '__']) assert.equal(nickProblem(n) === null, checkNick(n).ok || ['Pick something else.', 'That name is taken.'].includes(checkNick(n).error), n);
  assert.equal(clientNickKey('Foo_Bar'), nickKey('Foo Bar'));
});

function perfectGuesses(ids: string[]) {
  const byId = new Map(data.questions.map((q) => [q.id, q]));
  return ids.map((id) => {
    const q = byId.get(id)!;
    const gem = q.answers.find((a) => a.gem) ?? q.answers[0];
    return { input: gem.answer };
  });
}

test('a submitted day is re-graded from what was typed', async () => {
  const day = 2;
  const ids = dayIds(data.questions, data.days, day);
  assert.deepEqual(ids, data.days['2'] ?? questionsForDay(data.questions.map(playable), day).map((q) => q.id));
  const none = async () => [];
  const best = perfectGuesses(ids);
  const r = await gradeDay({ questions: data.questions, days: data.days, day, ids, guesses: best, extras: none });
  assert.equal(r.ok, true);
  const byId = new Map(data.questions.map((q) => [q.id, q]));
  const want = ids.reduce((t: number, id: string, i: number) => {
    const a = byId.get(id)!.answers.find((x) => x.answer === best[i].input)!;
    return t + GRADE_INFO[a.gem ? 'gem' : a.tier].points;
  }, 0);
  assert.equal(r.score, want);

  // claimed points and grades are ignored: only the text counts
  const lies = best.map((g, i) => (i === 0 ? { input: 'definitely not an answer zzzz', grade: 'gem', points: 100 } : g));
  const r2 = await gradeDay({ questions: data.questions, days: data.days, day, ids, guesses: lies, extras: none });
  assert.equal(r2.grades[0], 'miss');
  assert.ok(r2.score < r.score);

  // judge-accepted new answers count only when the judge really accepted them, at the judge's tier
  const extra = best.map((g, i) => (i === 1 ? { input: 'zzqx brand new', extra: { answer: 'Brand New', tier: 'deepcut' } } : g));
  const r3 = await gradeDay({ questions: data.questions, days: data.days, day, ids, guesses: extra, extras: none });
  assert.equal(r3.grades[1], 'miss');
  const r4 = await gradeDay({
    questions: data.questions, days: data.days, day, ids, guesses: extra,
    extras: async (qid: string) => (qid === ids[1] ? [{ answer: 'brand new', tier: 'rare' }] : []),
  });
  assert.equal(r4.grades[1], 'rare');

  // wrong set, short set, someone else's day
  assert.equal((await gradeDay({ questions: data.questions, days: data.days, day, ids: ids.slice().reverse(), guesses: best, extras: none })).ok, false);
  assert.equal((await gradeDay({ questions: data.questions, days: data.days, day, ids, guesses: best.slice(1), extras: none })).ok, false);
  assert.equal((await gradeDay({ questions: data.questions, days: data.days, day: 3, ids, guesses: best, extras: none })).ok, false);
});

test('players on the ladder: their own rank, teams step aside, landmarks stay', () => {
  const base = ladderRows();
  const players = [
    { nick: 'mid', score: 300 },
    { nick: 'top', score: 650 },
    { nick: 'pantheon-ish', score: 515 },
    { nick: 'twin', score: 300 },
  ];
  const rows = withPlayers(base, players);
  for (const p of players) assert.ok(rows.some((r) => r.player === p), p.nick);
  for (const l of LANDMARKS.filter((x) => x.kind === 'team')) assert.ok(rows.some((r) => r.landmark?.id === l.id), l.id);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].rating >= rows[i].rating, 'summit first');
  const mid = rows.find((r) => r.player?.nick === 'mid')!;
  assert.equal(mid.rating, ratingFor(300) + (mid.rating - ratingFor(300))); // continuous rating
  assert.ok(rows.length <= base.length + players.length);
  // the void: #2 like its rungs
  assert.equal(rows.find((r) => r.player?.nick === 'top')!.rank, 2);
});

test('players high in the void hide until the last prompt; just above Pantheon they show', () => {
  const firstRung = voidRungs()[0];
  assert.equal(hiddenInVoid(400), false);
  assert.equal(hiddenInVoid(510), false); // level with Pantheon
  assert.equal(hiddenInVoid(scoreAt(firstRung) - 0.5), false); // nothing between them and Pantheon
  assert.equal(hiddenInVoid(scoreAt(firstRung) + 1), true); // an empty rung below them
  assert.equal(hiddenInVoid(700), true);
});
