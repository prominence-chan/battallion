import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS modules shipped with the Lambda
import { sign, signSession, verifySession, authorizeUrl } from '../api/accounts.mjs';
// @ts-ignore
import { startLink, takeLinkToken, signProof, redeemLink, resolve, planLink, mergeScores, providersOf, LINK_TTL, PROOF_TTL } from '../api/link.mjs';

const K = 'secret';
const T0 = Date.parse('2026-12-01T12:00:00Z');

/** The table, in memory, with the same conditions the DynamoDB store enforces. */
function memStore() {
  const users = new Map<string, any>();
  const scores = new Map<string, any>();
  const nicks = new Map<string, string>();
  const counts = new Map<string, number>();
  const conflict = () => Object.assign(new Error('conflict'), { name: 'Conflict' });
  return {
    users,
    scores,
    nicks,
    addUser(uid: string, nick?: string) {
      const key = nick ? nick.toLowerCase().replace(/[^a-z0-9]/g, '') : undefined;
      users.set(uid, { provider: uid.split(':')[0], nick: nick ?? null, nickKey: key ?? null, link: null, links: [] });
      if (key) nicks.set(key, uid);
    },
    score(day: number, uid: string, score: number) {
      scores.set(`${day}/${uid}`, { score, grades: '[]', at: `day ${day}`, nick: users.get(uid).nick });
    },
    async getUser(uid: string) {
      return users.has(uid) ? structuredClone(users.get(uid)) : null;
    },
    async used(key: string) {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n;
    },
    async relink(keep: string, drop: string, aliases: string[]) {
      const k = users.get(keep);
      const d = users.get(drop);
      if (!k || k.link || !d || d.link || aliases.some((x) => users.get(x)?.link !== drop)) throw conflict();
      k.links = [...k.links, drop, ...aliases];
      Object.assign(d, { link: keep, nick: null, nickKey: null, links: [] });
      for (const x of aliases) users.get(x).link = keep;
    },
    async releaseNick(key: string, uid: string) {
      if (nicks.get(key) === uid) nicks.delete(key);
    },
    async getScores(uid: string, days: number[]) {
      return new Map(days.filter((d) => scores.has(`${d}/${uid}`)).map((d) => [d, { ...scores.get(`${d}/${uid}`) }]));
    },
    async putScore(day: number, uid: string, row: any) {
      scores.set(`${day}/${uid}`, row);
    },
    async deleteScore(day: number, uid: string) {
      scores.delete(`${day}/${uid}`);
    },
  };
}

/** Steps 1-3 of the flow: B starts a link, comes back from the provider signed in as `a`. Returns the proof. */
async function linkTrip(store: any, b: string, a: string, keep = 'them', now = T0) {
  const st = await startLink({ secret: K, store, session: signSession(K, b, now), keep, now });
  assert.equal(st.status, 200);
  const intent = await takeLinkToken({ secret: K, store, token: st.body.link, now: now + 1000 });
  assert.ok(intent);
  return signProof(K, intent, a, now + 2000);
}

test('link: a taken name, signed in to its owner, folds the new account in (best score per day)', async () => {
  const s = memStore();
  s.addUser('discord:1', 'yufan'); // the existing account that owns the name
  s.addUser('google:2', 'yufan two'); // the one that tried to take it
  s.score(1, 'discord:1', 300);
  s.score(3, 'discord:1', 200);
  s.score(1, 'google:2', 400); // better on a shared day: wins
  s.score(2, 'google:2', 100); // only here: moves over
  s.score(3, 'google:2', 200); // tie: the existing one stays
  const proof = await linkTrip(s, 'google:2', 'discord:1');
  const r = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:2', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { result: 'linked', nick: 'yufan', providers: ['discord', 'google'], days: [1, 2, 3] });
  // one account, both identities
  assert.equal((await resolve(s, 'google:2')).uid, 'discord:1');
  assert.equal((await resolve(s, 'discord:1')).uid, 'discord:1');
  assert.deepEqual(s.users.get('discord:1').links, ['google:2']);
  assert.equal(s.users.get('google:2').nick, null);
  // the dropped account's name is free again; the owner's stays
  assert.equal(s.nicks.get('yufantwo'), undefined);
  assert.equal(s.nicks.get('yufan'), 'discord:1');
  // no double scores: one row per day, under the kept account and its name
  assert.deepEqual([...s.scores.keys()].sort(), ['1/discord:1', '2/discord:1', '3/discord:1']);
  assert.equal(s.scores.get('1/discord:1').score, 400);
  assert.equal(s.scores.get('1/discord:1').nick, 'yufan');
  assert.equal(s.scores.get('2/discord:1').nick, 'yufan');
  assert.equal(s.scores.get('3/discord:1').at, 'day 3');
  assert.deepEqual(providersOf(await resolve(s, 'google:2')), ['discord', 'google']);
});

test('link: a fresh account with no name joins the named one, whichever side started it', async () => {
  const s = memStore();
  s.addUser('discord:1');
  s.addUser('google:9', 'owner');
  s.score(4, 'google:9', 250);
  // started from the nameless discord account ("keep mine"), but the named one is kept anyway
  const proof = await linkTrip(s, 'discord:1', 'google:9', 'me');
  const r = await redeemLink({ secret: K, store: s, session: signSession(K, 'discord:1', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(r.body.result, 'linked');
  assert.equal(r.body.nick, 'owner');
  assert.equal((await resolve(s, 'discord:1')).uid, 'google:9');
  assert.equal(s.scores.get('4/google:9').score, 250);
});

test('link: from the account dialog with both named, "keep mine" keeps the starter', async () => {
  const s = memStore();
  s.addUser('discord:1', 'mine');
  s.addUser('google:2', 'theirs');
  const proof = await linkTrip(s, 'discord:1', 'google:2', 'me');
  const r = await redeemLink({ secret: K, store: s, session: signSession(K, 'discord:1', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(r.body.nick, 'mine');
  assert.equal((await resolve(s, 'google:2')).uid, 'discord:1');
  assert.equal(s.nicks.get('theirs'), undefined);
});

test('link: the proof only works for the session that started it, once, while fresh', async () => {
  const s = memStore();
  s.addUser('discord:1', 'victim');
  s.addUser('google:2');
  s.addUser('google:3');
  // an attacker starts a link from their own account and plants the proof in someone else's browser:
  // that browser's session isn't the one that started it
  const proof = await linkTrip(s, 'google:3', 'discord:1');
  const planted = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:2', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(planted.status, 403);
  assert.equal(s.users.get('google:2').link, null);
  assert.equal(s.users.get('google:3').link, null);
  // no session at all, or a forged one
  assert.equal((await redeemLink({ secret: K, store: s, session: undefined, proof, today: 5, now: T0 + 3000 })).status, 401);
  assert.equal((await redeemLink({ secret: K, store: s, session: signSession('other', 'google:3', T0), proof, today: 5, now: T0 + 3000 })).status, 401);
  // a proof can't be made up: wrong key, wrong kind (a session or link token passed off as one), edited
  const fake = sign('other', 'blp', { l: 'google:3', a: 'discord:1', k: 'a', j: 'x', e: T0 / 1000 + 60 });
  assert.equal((await redeemLink({ secret: K, store: s, session: signSession(K, 'google:3', T0), proof: fake, today: 5, now: T0 + 3000 })).body.error, 'expired');
  const asSession = signSession(K, 'discord:1', T0);
  assert.equal((await redeemLink({ secret: K, store: s, session: signSession(K, 'google:3', T0), proof: asSession, today: 5, now: T0 + 3000 })).status, 400);
  const [kind, , mac] = proof.split('.');
  const edited = `${kind}.${Buffer.from(JSON.stringify({ l: 'google:3', a: 'discord:1', k: 'a', j: 'y', e: 9e9 })).toString('base64url')}.${mac}`;
  assert.equal((await redeemLink({ secret: K, store: s, session: signSession(K, 'google:3', T0), proof: edited, today: 5, now: T0 + 3000 })).status, 400);
  // expired
  const late = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:3', T0), proof, today: 5, now: T0 + 2000 + PROOF_TTL * 1000 + 1 });
  assert.deepEqual([late.status, late.body.error], [400, 'expired']);
  // the real owner redeems it in time; a replay is refused
  const ok = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:3', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(ok.body.result, 'linked');
  const again = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:3', T0), proof, today: 5, now: T0 + 4000 });
  assert.deepEqual([again.status, again.body.error], [400, 'expired']);
});

test('link token: needs a live session, spent on use, expires', async () => {
  const s = memStore();
  s.addUser('discord:1');
  assert.equal((await startLink({ secret: K, store: s, session: 'nope', now: T0 })).status, 401);
  assert.equal((await startLink({ secret: K, store: s, session: signSession(K, 'google:404', T0), now: T0 })).status, 401); // no such user
  const { body } = await startLink({ secret: K, store: s, session: signSession(K, 'discord:1', T0), keep: 'me', now: T0 });
  assert.equal(await takeLinkToken({ secret: K, store: s, token: body.link, now: T0 + LINK_TTL * 1000 + 1 }), null); // expired
  assert.deepEqual(await takeLinkToken({ secret: K, store: s, token: body.link, now: T0 + 1000 }), { l: 'discord:1', k: 'b' });
  assert.equal(await takeLinkToken({ secret: K, store: s, token: body.link, now: T0 + 2000 }), null); // spent
  assert.equal(await takeLinkToken({ secret: K, store: s, token: signSession(K, 'discord:1', T0), now: T0 }), null); // a session isn't a link token
  assert.equal(await takeLinkToken({ secret: K, store: s, token: undefined, now: T0 }), null);
  // the provider's state never needs the uid: Discord shows its account picker for a link
  assert.equal(new URL(authorizeUrl('discord', { clientId: 'c', redirectUri: 'https://x/cb', state: 's', pick: true })).searchParams.get('prompt'), 'consent');
  assert.equal(new URL(authorizeUrl('discord', { clientId: 'c', redirectUri: 'https://x/cb', state: 's' })).searchParams.get('prompt'), 'none');
});

test('link: same account, or the same provider twice, is just a sign-in', async () => {
  const s = memStore();
  s.addUser('discord:1', 'one');
  s.addUser('discord:7', 'seven');
  s.addUser('google:2');
  // came back as the account they're already in
  let proof = await linkTrip(s, 'discord:1', 'discord:1');
  let r = await redeemLink({ secret: K, store: s, session: signSession(K, 'discord:1', T0), proof, today: 5, now: T0 + 3000 });
  assert.deepEqual([r.body.result, r.body.session], ['same', undefined]);
  // the name belongs to another Discord account: switch to it, link nothing
  proof = await linkTrip(s, 'discord:1', 'discord:7');
  r = await redeemLink({ secret: K, store: s, session: signSession(K, 'discord:1', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(r.body.result, 'switched');
  assert.equal(r.body.nick, 'seven');
  assert.equal(verifySession(K, r.body.session, T0 + 3000), 'discord:7');
  assert.equal(s.users.get('discord:1').link, null);
  assert.equal(s.users.get('discord:7').link, null);
  // after linking google:2 to discord:1, another link from either side that would add a second Discord is a switch
  proof = await linkTrip(s, 'google:2', 'discord:1');
  assert.equal((await redeemLink({ secret: K, store: s, session: signSession(K, 'google:2', T0), proof, today: 5, now: T0 + 3000 })).body.result, 'linked');
  proof = await linkTrip(s, 'google:2', 'discord:7');
  r = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:2', T0), proof, today: 5, now: T0 + 3000 });
  assert.equal(r.body.result, 'switched');
  // already linked: signing in with the other one is "same"
  proof = await linkTrip(s, 'discord:1', 'google:2');
  assert.equal((await redeemLink({ secret: K, store: s, session: signSession(K, 'discord:1', T0), proof, today: 5, now: T0 + 3000 })).body.result, 'same');
});

test('link: a session from before the link keeps working and lands on the kept account', async () => {
  const s = memStore();
  s.addUser('discord:1', 'kept');
  s.addUser('google:2', 'dropped');
  const oldGoogleSession = signSession(K, 'google:2', T0 - 86400e3);
  const proof = await linkTrip(s, 'google:2', 'discord:1');
  await redeemLink({ secret: K, store: s, session: signSession(K, 'google:2', T0), proof, today: 5, now: T0 + 3000 });
  const acct = await resolve(s, verifySession(K, oldGoogleSession, T0 + 5000));
  assert.equal(acct.uid, 'discord:1');
  assert.equal(acct.row.nick, 'kept');
});

test('link: a concurrent link that already moved the account is refused, not half-applied', async () => {
  const s = memStore();
  s.addUser('discord:1', 'a');
  s.addUser('google:2', 'b');
  const p1 = await linkTrip(s, 'google:2', 'discord:1');
  // between the trip and the redeem, google:2's row was linked elsewhere by a racing request
  const store = { ...s, relink: async () => { throw Object.assign(new Error('x'), { name: 'Conflict' }); } };
  const r = await redeemLink({ secret: K, store, session: signSession(K, 'google:2', T0), proof: p1, today: 5, now: T0 + 3000 });
  assert.deepEqual([r.status, r.body.error], [409, 'busy']);
  assert.equal(s.nicks.get('b'), 'google:2');
});

test('planLink and mergeScores', () => {
  const acct = (uid: string, nick: string | null, links: string[] = []) => ({ uid, row: { nick, links } });
  assert.equal(planLink(acct('discord:1', 'x'), acct('google:2', null), 'b').keep.uid, 'discord:1');
  assert.equal(planLink(acct('discord:1', null), acct('google:2', 'y'), 'a').keep.uid, 'google:2');
  assert.equal(planLink(acct('discord:1', 'x'), acct('google:2', 'y'), 'a').keep.uid, 'discord:1');
  assert.equal(planLink(acct('discord:1', 'x'), acct('google:2', 'y'), 'b').keep.uid, 'google:2');
  assert.equal(planLink(acct('discord:1', null), acct('google:2', null), 'a').keep.uid, 'discord:1');
  assert.equal(planLink(acct('google:1', 'x', ['discord:5']), acct('discord:2', null), 'a').action, 'switch');
  const k = new Map([[1, { score: 10, nick: 'k' }], [2, { score: 50, nick: 'k' }]]);
  const d = new Map([[1, { score: 10, nick: 'd' }], [2, { score: 60, nick: 'd' }], [3, { score: 5, nick: 'd' }]]);
  assert.deepEqual(mergeScores(k, d, 'k'), [{ day: 1 }, { day: 2, put: { score: 60, nick: 'k' } }, { day: 3, put: { score: 5, nick: 'k' } }]);
});

test('link: if moving the days over stopped part-way, linking the pair again finishes it', async () => {
  const s = memStore();
  s.addUser('discord:1', 'kept');
  s.addUser('google:2', 'dropped');
  s.score(1, 'discord:1', 100);
  s.score(1, 'google:2', 150);
  s.score(2, 'google:2', 50);
  const broken = { ...s, getScores: async () => { throw new Error('AccessDenied'); } };
  const proof = await linkTrip(s, 'google:2', 'discord:1');
  await assert.rejects(redeemLink({ secret: K, store: broken, session: signSession(K, 'google:2', T0), proof, today: 5, now: T0 + 3000 }));
  assert.equal((await resolve(s, 'google:2')).uid, 'discord:1'); // joined, days still on the old account
  assert.ok(s.scores.has('2/google:2'));
  const again = await linkTrip(s, 'google:2', 'discord:1');
  const r = await redeemLink({ secret: K, store: s, session: signSession(K, 'google:2', T0), proof: again, today: 5, now: T0 + 3000 });
  assert.equal(r.body.result, 'same');
  assert.deepEqual([...s.scores.keys()].sort(), ['1/discord:1', '2/discord:1']);
  assert.equal(s.scores.get('1/discord:1').score, 150);
  assert.equal(s.scores.get('2/discord:1').nick, 'kept');
});
