// Linking a second sign-in to an account, so Discord and Google both open the same account.
// No AWS imports: players.mjs hands in a small store (DynamoDB there, a Map in the tests).
//
// The flow, each step proven by something the attacker can't have:
//   1. POST /link/start {session, keep}   -> {link}: a signed one-time link token naming the session's identity B.
//   2. GET /auth/<provider>?link=<token>  -> the token is spent and its intent rides in the signed OAuth state
//      (bound to the browser by the usual nonce cookie).
//   3. The callback signs in identity A with the provider and sends the browser back with #link=<proof>:
//      a signed one-time proof that this browser just held A, for a link started by B.
//   4. POST /link {session, proof}        -> the page redeems it with B's session (which must be the one that
//      started it). Only then are the accounts joined. A proof dropped into someone else's browser is useless
//      without their session, and nobody can mint a token for an identity they don't hold a session for.
//
// An identity's user row (u#<uid>/p) either is an account or has `link` = the account's uid; an account's row
// lists its other identities in `links`. Sessions keep naming the identity; every request resolves it.
import { randomBytes } from 'node:crypto';
import { sign, unsign, signSession, verifySession } from './accounts.mjs';

export const LINK_TTL = 10 * 60; // seconds from /link/start to leaving for the provider
export const PROOF_TTL = 5 * 60; // seconds from the callback to the page redeeming it

const UID = /^(discord|google):[\w-]{1,64}$/;
export const providerOf = (uid) => uid.split(':')[0];
const jti = () => randomBytes(12).toString('base64url');
const res = (status, body) => ({ status, body });

/** The account an identity signs into: {uid, row} of its own row, or of the row it's linked to. */
export async function resolve(store, uid) {
  if (!uid) return null;
  const row = await store.getUser(uid);
  if (!row) return null;
  if (!row.link) return { uid, row };
  const acct = await store.getUser(row.link);
  return acct && !acct.link ? { uid: row.link, row: acct } : null;
}

/** Every identity that signs into the account. */
export const identities = (acct) => [acct.uid, ...(acct.row.links ?? [])];
export const providersOf = (acct) => [...new Set(identities(acct).map(providerOf))].sort();

/** Step 1. `keep`: 'me' keeps this account's nickname when both have one (the account dialog), else theirs (a taken name). */
export async function startLink({ secret, store, session, keep, now = Date.now() }) {
  const uid = verifySession(secret, session, now);
  if (!uid || !(await resolve(store, uid))) return res(401, { error: 'signed out' });
  const link = sign(secret, 'blk', { l: uid, k: keep === 'me' ? 'b' : 'a', j: jti(), e: Math.floor(now / 1000) + LINK_TTL });
  return res(200, { link });
}

/** Step 2: the link intent {l, k} to carry through the provider, or null when the token is forged, expired or spent. */
export async function takeLinkToken({ secret, store, token, now = Date.now() }) {
  const p = unsign(secret, 'blk', token, now);
  if (!p || typeof p.l !== 'string' || !UID.test(p.l) || typeof p.j !== 'string') return null;
  if ((await store.used(`lt:${p.j}`)) > 1) return null;
  return { l: p.l, k: p.k === 'b' ? 'b' : 'a' };
}

/** Step 3: what the callback hands back instead of a session when the sign-in was for a link. */
export function signProof(secret, { l, k }, a, now = Date.now()) {
  return sign(secret, 'blp', { l, k, a, j: jti(), e: Math.floor(now / 1000) + PROOF_TTL });
}

/**
 * What to do with account `a` (just signed in with) and `b` (started the link). One identity per provider per
 * account: if they'd share a provider, it's just a sign-in to `a`. The kept account is the one with a nickname;
 * with both or neither, `pref` decides ('a' unless the link said to keep b's).
 */
export function planLink(a, b, pref) {
  if (a.uid === b.uid) return { action: 'same' };
  const pb = new Set(providersOf(b));
  if (providersOf(a).some((p) => pb.has(p))) return { action: 'switch' };
  const na = !!a.row.nick;
  const nb = !!b.row.nick;
  const keepA = na !== nb ? na : pref !== 'b';
  return keepA ? { action: 'link', keep: a, drop: b } : { action: 'link', keep: b, drop: a };
}

/**
 * Score rows to write when `drop`'s days fold into `keep`'s: one entry per account per day, the better score
 * wins and a tie keeps the existing one. Maps of day -> {score, grades, at, nick}. Returns [{day, put?}]:
 * each drop row is deleted, and `put` (when present) replaces keep's row for that day.
 */
export function mergeScores(keepRows, dropRows, nick) {
  const ops = [];
  for (const [day, d] of dropRows) {
    const k = keepRows.get(day);
    if (!k) ops.push({ day, put: { ...d, nick: nick ?? d.nick } });
    else if (d.score > k.score) ops.push({ day, put: { ...d, nick: k.nick } });
    else ops.push({ day });
  }
  return ops.sort((x, y) => x.day - y.day);
}

/** Moves every day the `from` identities have into `keep` (see mergeScores). Idempotent. Returns the ops done. */
async function foldScores(store, keep, from, today) {
  if (!from.length) return [];
  const days = Array.from({ length: Math.max(0, today) }, (_, i) => i + 1);
  const all = [];
  for (const uid of from) {
    const [keepRows, dropRows] = await Promise.all([store.getScores(keep.uid, days), store.getScores(uid, days)]);
    for (const op of mergeScores(keepRows, dropRows, keep.row.nick)) {
      if (op.put) await store.putScore(op.day, keep.uid, op.put);
      await store.deleteScore(op.day, uid);
      all.push(op);
    }
  }
  return all;
}

/** Step 4. {result: 'linked' | 'same' | 'switched', nick, providers, session?} */
export async function redeemLink({ secret, store, session, proof, today, now = Date.now() }) {
  const sid = verifySession(secret, session, now);
  if (!sid) return res(401, { error: 'signed out' });
  const p = unsign(secret, 'blp', proof, now);
  if (!p || typeof p.a !== 'string' || !UID.test(p.a) || typeof p.l !== 'string' || typeof p.j !== 'string') return res(400, { error: 'expired' });
  if (p.l !== sid) return res(403, { error: 'mismatch' }); // started from another session
  if ((await store.used(`lp:${p.j}`)) > 1) return res(400, { error: 'expired' });
  const a = await resolve(store, p.a);
  const b = await resolve(store, sid);
  if (!b) return res(401, { error: 'signed out' });
  if (!a) return res(400, { error: 'expired' });
  const plan = planLink(a, b, p.k);
  if (plan.action === 'same') {
    // already one account; if an earlier link stopped before moving every day over, finish it now
    await foldScores(store, b, b.row.links ?? [], today);
    return res(200, { result: 'same', nick: b.row.nick ?? null, providers: providersOf(b) });
  }
  if (plan.action === 'switch') {
    return res(200, { result: 'switched', nick: a.row.nick ?? null, providers: providersOf(a), session: signSession(secret, p.a, now) });
  }

  const { keep, drop } = plan;
  try {
    // flip the pointers first, so nothing new lands on the dropped account while its days move over
    await store.relink(keep.uid, drop.uid, drop.row.links ?? []);
  } catch (e) {
    if (e?.name === 'Conflict') return res(409, { error: 'busy' });
    throw e;
  }
  if (drop.row.nickKey) await store.releaseNick(drop.row.nickKey, drop.uid);
  const ops = await foldScores(store, keep, [drop.uid], today);
  const merged = { uid: keep.uid, row: { ...keep.row, links: [...(keep.row.links ?? []), drop.uid, ...(drop.row.links ?? [])] } };
  return res(200, { result: 'linked', nick: keep.row.nick ?? null, providers: providersOf(merged), days: ops.map((o) => o.day) });
}
