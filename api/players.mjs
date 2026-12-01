// Player accounts and the daily player ladder (routed from index.mjs).
//
// Sign-in: GET /auth/<provider>?o=<site origin> sets a short nonce cookie and redirects to Discord or
// Google; GET /auth/<provider>/callback checks the signed state against that cookie, swaps the code for
// the provider's user id, upserts the user, and sends the browser back to <origin>/#auth=<session>.
// We keep only the provider, its user id and the avatar URL (no email, no name), plus the nickname you pick.
// The avatar is refreshed on every sign-in.
//
// POST /me {session}                       -> {nick, provider, providers, avatar, today}
// POST /nick {session, nick}               -> {nick} (unique, checked, case/punctuation-insensitive); 409 {taken} when someone has it
// POST /link/start {session, keep}         -> {link}, then GET /auth/<provider>?link=<link> ... #link=<proof>
// POST /link {session, proof}              -> {result: linked|same|switched, nick, providers, session?} (see link.mjs)
// POST /submit {session, token, day, ids, guesses} -> {nick, score, grades, already?}
//      today's set only; needs the judge session token (same address, same day); the score is re-graded here
// POST /board {day}                        -> {day, players: [{nick, score}]}
//
// Table battallion-players (pk, sk): u#<uid>/p the user, n#<nick key>/n a nickname claim, d#<day>/<uid> a score.
// A linked identity's u# row has `link` (the account's uid) and the account's row lists it in `links`; sessions
// name the identity and every request resolves it to the account.
// Secrets come from SSM under /battallion/ (see loadConfig).
import { randomBytes } from 'node:crypto';
import {
  DynamoDBClient,
  GetItemCommand,
  QueryCommand,
  PutItemCommand,
  UpdateItemCommand,
  DeleteItemCommand,
  TransactWriteItemsCommand,
  BatchGetItemCommand,
} from '@aws-sdk/client-dynamodb';
import { SSMClient, GetParametersByPathCommand } from '@aws-sdk/client-ssm';
import { PROVIDERS, authorizeUrl, checkNick, cleanAvatar, discordAvatar, googlePicture, googleSub, returnOrigin, sign, signSession, unsign, verifySession, STATE_TTL } from './accounts.mjs';
import { addrKey, verifyToken } from './lib.mjs';
import { providerOf, providersOf, redeemLink, resolve, signProof, startLink, takeLinkToken } from './link.mjs';
import { gradeDay } from './score.mjs';
import { todayNumber } from './core.mjs';

const TABLE = 'battallion-players';
const ddb = new DynamoDBClient({ region: 'us-east-1' });
const ssm = new SSMClient({ region: 'us-east-1' });
const SUBMIT_DAY = Number(process.env.SUBMIT_DAY ?? 12); // score submissions per address bucket per day
const NICK_DAY = 12; // nickname changes per user per day
const AUTH_MIN = 20; // sign-ins started per address bucket per minute
const LINK_DAY = 30; // link attempts per identity per day
const BOARD_CAP = 400;

const json = (code, body) => ({ statusCode: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });
const go = (location, cookies = []) => ({ statusCode: 302, headers: { location, 'cache-control': 'no-store' }, cookies, body: '' });

// ---------- config ----------

let cfg = null;
/** /battallion/auth/secret, /battallion/auth/base, /battallion/oauth/<provider>/client_id|client_secret */
async function loadConfig() {
  if (cfg) return cfg;
  const out = {};
  let next;
  do {
    const r = await ssm.send(new GetParametersByPathCommand({ Path: '/battallion/', Recursive: true, WithDecryption: true, NextToken: next }));
    for (const p of r.Parameters ?? []) out[p.Name.replace('/battallion/', '')] = p.Value;
    next = r.NextToken;
  } while (next);
  cfg = {
    secret: out['auth/secret'],
    base: (out['auth/base'] ?? '').replace(/\/$/, ''),
    discord: { id: out['oauth/discord/client_id'], secret: out['oauth/discord/client_secret'] },
    google: { id: out['oauth/google/client_id'], secret: out['oauth/google/client_secret'] },
  };
  return cfg;
}

// ---------- OAuth ----------

const cookieOf = (event, name) => {
  for (const c of event.cookies ?? []) {
    const i = c.indexOf('=');
    if (i > 0 && c.slice(0, i).trim() === name) return c.slice(i + 1).trim();
  }
  return null;
};
const NONCE = 'bt_oauth';
const setNonce = (n) => `${NONCE}=${n}; Path=/; Max-Age=${STATE_TTL}; HttpOnly; Secure; SameSite=Lax`;
const clearNonce = `${NONCE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
// a link's intent rides in its own cookie (bound to the nonce), so the provider never sees who's linking
const LINKC = 'bt_link';
const setLink = (v) => `${LINKC}=${v}; Path=/; Max-Age=${STATE_TTL}; HttpOnly; Secure; SameSite=Lax`;
const clearLink = `${LINKC}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export async function oauthGet(event, { bump }) {
  const c = await loadConfig();
  const m = /^\/auth\/(discord|google)(\/callback)?$/.exec(event.rawPath);
  const q = event.queryStringParameters ?? {};
  if (!m || !c.secret || !c.base) return json(404, { error: 'not found' });
  const provider = m[1];
  const app = c[provider];
  if (!app.id || !app.secret) return json(503, { error: `${provider} sign-in is not set up` });
  const redirectUri = `${c.base}/auth/${provider}/callback`;

  if (!m[2]) {
    const addr = addrKey(event.requestContext?.http?.sourceIp);
    if ((await bump(`as:${addr}:${new Date().toISOString().slice(0, 16)}`, 120)) > AUTH_MIN) return json(429, { error: 'slow down' });
    let link = null;
    if (q.link) {
      link = await takeLinkToken({ secret: c.secret, store: makeStore(bump), token: q.link });
      if (!link) return go(`${returnOrigin(q.o)}/#auth_error=link_expired&link=1`);
    }
    const n = randomBytes(16).toString('base64url');
    const e = Math.floor(Date.now() / 1000) + STATE_TTL;
    const state = sign(c.secret, 'bst', { p: provider, n, o: returnOrigin(q.o), e, ...(link ? { lk: 1 } : {}) });
    const cookies = [setNonce(n), link ? setLink(sign(c.secret, 'bli', { ...link, n, e })) : clearLink];
    return go(authorizeUrl(provider, { clientId: app.id, redirectUri, state, pick: !!link }), cookies);
  }

  // callback
  const st = unsign(c.secret, 'bst', q.state);
  const origin = returnOrigin(st?.o);
  const fail = (why) => go(`${origin}/#auth_error=${encodeURIComponent(why)}${st?.lk ? '&link=1' : ''}`, [clearNonce, clearLink]);
  if (!st || st.p !== provider) return fail('expired');
  if (cookieOf(event, NONCE) !== st.n) return fail('cookie');
  const link = st.lk ? unsign(c.secret, 'bli', cookieOf(event, LINKC)) : null;
  if (st.lk && (!link || link.n !== st.n || typeof link.l !== 'string')) return fail('link_expired');
  if (q.error || !q.code) return fail(q.error === 'access_denied' ? 'cancelled' : 'denied');
  let id;
  let avatar = null;
  try {
    const tr = await fetch(PROVIDERS[provider].token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ client_id: app.id, client_secret: app.secret, grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(8000),
    });
    const tj = await tr.json();
    if (!tr.ok) throw new Error(`token ${tr.status} ${tj.error ?? ''}`);
    if (provider === 'google') {
      id = googleSub(tj.id_token, app.id);
      avatar = googlePicture(tj.id_token);
    } else {
      const ur = await fetch('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${tj.access_token}` }, signal: AbortSignal.timeout(8000) });
      const uj = await ur.json();
      if (ur.ok && typeof uj.id === 'string' && /^\d{1,30}$/.test(uj.id)) {
        id = uj.id;
        avatar = discordAvatar(uj);
      }
      // the access token isn't needed again: revoke it (best effort)
      fetch('https://discord.com/api/oauth2/token/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: app.id, client_secret: app.secret, token: tj.access_token }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => {});
    }
  } catch (e) {
    console.log('oauth', provider, String(e));
    return fail('provider');
  }
  if (!id) return fail('provider');
  const uid = `${provider}:${id}`;
  const now = new Date().toISOString();
  await ddb.send(
    new UpdateItemCommand({
      TableName: TABLE,
      Key: { pk: { S: `u#${uid}` }, sk: { S: 'p' } },
      UpdateExpression: `SET provider = :p, seen = :now, created = if_not_exists(created, :now)${avatar ? ', avatar = :a' : ''}`,
      ExpressionAttributeValues: { ':p': { S: provider }, ':now': { S: now }, ...(avatar ? { ':a': { S: avatar } } : {}) },
    }),
  );
  // a link: hand back proof of this sign-in, which only the session that started the link can redeem
  if (link) return go(`${origin}/#link=${signProof(c.secret, { l: link.l, k: link.k }, uid)}`, [clearNonce, clearLink]);
  return go(`${origin}/#auth=${signSession(c.secret, uid)}`, [clearNonce, clearLink]);
}

// ---------- JSON routes ----------

async function user(uid) {
  const r = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: `u#${uid}` }, sk: { S: 'p' } }, ConsistentRead: true }));
  const it = r.Item;
  if (!it) return null;
  return {
    provider: it.provider?.S ?? providerOf(uid),
    nick: it.nick?.S ?? null,
    nickKey: it.nickKey?.S ?? null,
    avatar: it.avatar?.S ?? null,
    link: it.link?.S ?? null,
    links: it.links?.SS ?? [],
  };
}

const userKey = (uid) => ({ pk: { S: `u#${uid}` }, sk: { S: 'p' } });

/** What link.mjs needs from the table. */
function makeStore(bump) {
  return {
    getUser: user,
    used: (key) => bump(key, 86400),
    async relink(keep, drop, aliases) {
      try {
        await ddb.send(
          new TransactWriteItemsCommand({
            TransactItems: [
              {
                Update: {
                  TableName: TABLE,
                  Key: userKey(keep),
                  UpdateExpression: 'ADD links :ids',
                  ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(link)',
                  ExpressionAttributeValues: { ':ids': { SS: [drop, ...aliases] } },
                },
              },
              {
                Update: {
                  TableName: TABLE,
                  Key: userKey(drop),
                  UpdateExpression: 'SET link = :k REMOVE nick, nickKey, links',
                  ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(link)',
                  ExpressionAttributeValues: { ':k': { S: keep } },
                },
              },
              ...aliases.map((x) => ({
                Update: {
                  TableName: TABLE,
                  Key: userKey(x),
                  UpdateExpression: 'SET link = :k',
                  ConditionExpression: 'link = :d',
                  ExpressionAttributeValues: { ':k': { S: keep }, ':d': { S: drop } },
                },
              })),
            ],
          }),
        );
      } catch (e) {
        if (e.name === 'TransactionCanceledException') throw Object.assign(new Error('relink conflict'), { name: 'Conflict' });
        throw e;
      }
    },
    async releaseNick(key, uid) {
      await ddb
        .send(new DeleteItemCommand({ TableName: TABLE, Key: { pk: { S: `n#${key}` }, sk: { S: 'n' } }, ConditionExpression: 'uid = :u', ExpressionAttributeValues: { ':u': { S: uid } } }))
        .catch(() => {});
    },
    async getScores(uid, days) {
      const out = new Map();
      for (let i = 0; i < days.length; i += 100) {
        let keys = days.slice(i, i + 100).map((d) => ({ pk: { S: `d#${d}` }, sk: { S: uid } }));
        for (let tries = 0; keys?.length && tries < 5; tries++) {
          const r = await ddb.send(new BatchGetItemCommand({ RequestItems: { [TABLE]: { Keys: keys, ConsistentRead: true } } }));
          for (const it of r.Responses?.[TABLE] ?? []) {
            out.set(Number(it.pk.S.slice(2)), { score: Number(it.score.N), grades: it.grades?.S ?? '[]', at: it.at?.S ?? '', nick: it.nick?.S ?? '' });
          }
          keys = r.UnprocessedKeys?.[TABLE]?.Keys;
        }
      }
      return out;
    },
    async putScore(day, uid, row) {
      await ddb.send(
        new PutItemCommand({
          TableName: TABLE,
          Item: { pk: { S: `d#${day}` }, sk: { S: uid }, nick: { S: row.nick }, score: { N: String(row.score) }, grades: { S: row.grades }, at: { S: row.at || new Date().toISOString() } },
        }),
      );
      boardCache.delete(day);
    },
    async deleteScore(day, uid) {
      await ddb.send(new DeleteItemCommand({ TableName: TABLE, Key: { pk: { S: `d#${day}` }, sk: { S: uid } } }));
      boardCache.delete(day);
    },
  };
}

async function entry(day, uid) {
  const r = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: `d#${day}` }, sk: { S: uid } }, ConsistentRead: true }));
  return r.Item ? { score: Number(r.Item.score.N), grades: JSON.parse(r.Item.grades?.S ?? '[]'), nick: r.Item.nick.S } : null;
}

const boardCache = new Map();
async function board(day) {
  const hit = boardCache.get(day);
  if (hit && Date.now() - hit.at < 8000) return hit.players;
  const players = [];
  let start;
  do {
    const r = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': { S: `d#${day}` } },
        ProjectionExpression: 'nick, score',
        ExclusiveStartKey: start,
      }),
    );
    for (const it of r.Items ?? []) players.push({ nick: it.nick.S, score: Number(it.score.N) });
    start = r.LastEvaluatedKey;
  } while (start && players.length < 5000);
  players.sort((a, b) => b.score - a.score || a.nick.localeCompare(b.nick));
  const top = players.slice(0, BOARD_CAP);
  boardCache.set(day, { at: Date.now(), players: top });
  return top;
}

async function setNick(uid, u, nick, key, day) {
  const old = u.nickKey;
  if (old === key && u.nick === nick) return;
  try {
    await ddb.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE,
              Item: { pk: { S: `n#${key}` }, sk: { S: 'n' }, uid: { S: uid } },
              ConditionExpression: 'attribute_not_exists(pk) OR uid = :u',
              ExpressionAttributeValues: { ':u': { S: uid } },
            },
          },
          {
            Update: {
              TableName: TABLE,
              Key: { pk: { S: `u#${uid}` }, sk: { S: 'p' } },
              UpdateExpression: 'SET nick = :n, nickKey = :k',
              ConditionExpression: 'attribute_exists(pk)',
              ExpressionAttributeValues: { ':n': { S: nick }, ':k': { S: key } },
            },
          },
        ],
      }),
    );
  } catch (e) {
    if (e.name === 'TransactionCanceledException') return e.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed' ? 'taken' : 'busy';
    throw e;
  }
  if (old && old !== key) {
    await ddb
      .send(new DeleteItemCommand({ TableName: TABLE, Key: { pk: { S: `n#${old}` }, sk: { S: 'n' } }, ConditionExpression: 'uid = :u', ExpressionAttributeValues: { ':u': { S: uid } } }))
      .catch(() => {});
  }
  // today's row on the ladder follows the rename
  await ddb
    .send(
      new UpdateItemCommand({
        TableName: TABLE,
        Key: { pk: { S: `d#${day}` }, sk: { S: uid } },
        UpdateExpression: 'SET nick = :n',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeValues: { ':n': { S: nick } },
      }),
    )
    .then(() => boardCache.delete(day))
    .catch(() => {});
}

export async function playerRoute(path, body, { addr, day, bump, questionData, acceptedExtras, tokenSecret }) {
  const today = todayNumber();
  if (path === '/board') {
    const d = Number(body.day);
    if (!Number.isInteger(d) || d < 1 || d > today) return json(400, { error: 'bad day' });
    return json(200, { day: d, players: await board(d) });
  }

  const c = await loadConfig();
  const store = makeStore(bump);
  if (path === '/link/start') {
    const sid = verifySession(c.secret, body.session);
    if (sid && (await bump(`lk:${sid}:${day}`, 2 * 86400)) > LINK_DAY) return json(429, { error: 'Too many tries today.' });
    const r = await startLink({ secret: c.secret, store, session: body.session, keep: body.keep });
    return json(r.status, r.body);
  }
  if (path === '/link') {
    const r = await redeemLink({ secret: c.secret, store, session: body.session, proof: body.proof, today });
    return json(r.status, r.body);
  }

  // the session names the identity you signed in with; the account is what it resolves to
  const sid = verifySession(c.secret, body.session);
  const acct = await resolve(store, sid);
  if (!acct) return json(401, { error: 'signed out' });
  const { uid, row: u } = acct;

  if (path === '/me') {
    const own = sid === uid ? u : await user(sid);
    return json(200, {
      nick: u.nick,
      provider: providerOf(sid),
      providers: providersOf(acct),
      avatar: cleanAvatar(own?.avatar) ?? cleanAvatar(u.avatar),
      today: await entry(today, uid),
    });
  }

  if (path === '/nick') {
    const chk = checkNick(body.nick);
    if (!chk.ok) return json(400, { error: chk.error });
    if ((await bump(`nk:${uid}:${day}`, 2 * 86400)) > NICK_DAY) return json(429, { error: 'Too many renames today.' });
    const err = await setNick(uid, u, chk.nick, chk.key, today);
    if (err === 'taken') return json(409, { error: 'That name is taken.', taken: true });
    if (err) return json(409, { error: 'Try that again.' });
    return json(200, { nick: chk.nick });
  }

  if (path === '/submit') {
    const nick = u.nick;
    if (!nick) return json(409, { error: 'pick a nickname first' });
    if (body.day !== today) return json(400, { error: 'only today’s set goes on the ladder' });
    const tok = verifyToken(tokenSecret, body.token, { addr, day });
    if (!tok.ok || tok.t.m !== 'daily') return json(401, { error: 'token', reason: tok.ok ? 'mode' : tok.reason });
    const have = await entry(today, uid);
    if (have) return json(200, { ...have, nick: have.nick, already: true });
    if ((await bump(`sd:${addr}:${day}`, 2 * 86400)) > SUBMIT_DAY) return json(429, { error: 'daily limit' });
    const data = await questionData();
    const g = await gradeDay({ questions: data.questions, days: data.days, day: today, ids: body.ids, guesses: body.guesses, extras: (_, q) => acceptedExtras(q) });
    if (!g.ok) return json(400, { error: g.error });
    try {
      await ddb.send(
        new PutItemCommand({
          TableName: TABLE,
          Item: {
            pk: { S: `d#${today}` },
            sk: { S: uid },
            nick: { S: nick },
            score: { N: String(g.score) },
            grades: { S: JSON.stringify(g.grades) },
            at: { S: new Date().toISOString() },
          },
          ConditionExpression: 'attribute_not_exists(sk)',
        }),
      );
    } catch (e) {
      if (e.name !== 'ConditionalCheckFailedException') throw e;
      const again = await entry(today, uid);
      return json(200, { ...again, already: true });
    }
    boardCache.delete(today);
    return json(200, { nick, score: g.score, grades: g.grades });
  }
  return json(404, { error: 'not found' });
}
