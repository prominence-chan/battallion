// Battallion judge front door (Lambda function URL). Public, so it rate-limits and caches in DynamoDB;
// the actual check runs on the battallion-judge EC2 box (judge/server.py), called directly with a
// shared secret. It answers {kind:'match', idx} (a listed answer), {kind:'none'}, or rarely {kind:'new', answer, tier, note}
// for a correct answer the list missed. Accepted new answers are kept per question (x:<qid>) and fed back
// to the worker so later variants land on the same one.
//
// POST /token {mode} mints a session token (HMAC, bound to the caller's address bucket, the battallion day,
// the mode, and a 2h expiry). POST / {qid, guess, mode, token} judges a guess; it needs a valid token, and
// refuses Unlimited (local matching only). Limits count uncached verdicts per address bucket (IPv4 address
// or IPv6 /64) per battallion day (New York midnight), per minute, per token, and globally per day.
//
// Player accounts live here too (see players.mjs): GET /auth/<discord|google> starts a sign-in, POST /me, /nick,
// /submit and /board read and write the daily player ladder, POST /link/start and /link join two sign-ins (link.mjs).
//
// Deploy: node scripts/sync_api_core.mjs && cd api && zip -q /tmp/judge.zip index.mjs lib.mjs core.mjs accounts.mjs score.mjs players.mjs link.mjs &&
//   aws lambda update-function-code --function-name battallion-judge --zip-file fileb:///tmp/judge.zip --region us-east-1
import { DynamoDBClient, UpdateItemCommand, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { addrKey, judgeMode, nyDay, signToken, verifyToken } from './lib.mjs';
import { playerRoute, oauthGet } from './players.mjs';

const TABLE = 'battallion-judge';
const WORKER = process.env.WORKER_URL; // http://<eip>:8787/
const SECRET = process.env.WORKER_SECRET;
const DATA_URL = 'https://battallion.skyenxt.com/data/questions.json';
const TOKEN_SECRET = process.env.TOKEN_SECRET;
const IP_MIN = Number(process.env.IP_MIN ?? 10); // judged guesses per address bucket per minute
const IP_DAY = Number(process.env.IP_DAY ?? 250); // per address bucket per battallion day
const GLOBAL_DAY = Number(process.env.GLOBAL_DAY ?? 3000); // everyone, per battallion day
const TOKEN_CAP = Number(process.env.TOKEN_CAP ?? 60); // judged guesses per session token
const TOKEN_TTL = Number(process.env.TOKEN_TTL ?? 2 * 3600); // seconds
const MINT_MIN = Number(process.env.MINT_MIN ?? 6); // tokens per address bucket per minute
const MINT_DAY = Number(process.env.MINT_DAY ?? 100); // per address bucket per battallion day
const WAIT_MS = 14000;
const TIERS = ['schooler', 'rare', 'deepcut'];

const ddb = new DynamoDBClient({ region: 'us-east-1' });

let pool = null;
let poolData = null;
let poolAt = 0;
/** questions.json, refetched every 10 minutes: {questions, days} */
async function questionData() {
  if (poolData && Date.now() - poolAt < 10 * 60 * 1000) return poolData;
  const r = await fetch(DATA_URL);
  if (!r.ok) throw new Error(`data ${r.status}`);
  const d = await r.json();
  poolData = { questions: d.questions, days: d.days ?? {} };
  pool = new Map(d.questions.map((q) => [q.id, q]));
  poolAt = Date.now();
  return poolData;
}
async function questions() {
  await questionData();
  return pool;
}

const norm = (s) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const reply = (code, body) => ({ statusCode: code, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function bump(key, ttlSec) {
  const r = await ddb.send(
    new UpdateItemCommand({
      TableName: TABLE,
      Key: { pk: { S: key } },
      UpdateExpression: 'ADD n :one SET #t = if_not_exists(#t, :ttl)',
      ExpressionAttributeNames: { '#t': 'ttl' },
      ExpressionAttributeValues: { ':one': { N: '1' }, ':ttl': { N: String(Math.floor(Date.now() / 1000) + ttlSec) } },
      ReturnValues: 'UPDATED_NEW',
    }),
  );
  return Number(r.Attributes.n.N);
}

async function cached(key) {
  const r = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: key } }, ConsistentRead: true }));
  return r.Item?.verdict ? JSON.parse(r.Item.verdict.S) : null;
}

async function mint(body, addr, day) {
  if (!judgeMode(body.mode)) return reply(403, { error: 'no judge in this mode' });
  const minute = new Date().toISOString().slice(0, 16);
  if ((await bump(`km:${addr}:${minute}`, 120)) > MINT_MIN) return reply(429, { error: 'slow down' });
  if ((await bump(`kd:${addr}:${day}`, 2 * 86400)) > MINT_DAY) return reply(429, { error: 'daily limit' });
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL;
  return reply(200, { token: signToken(TOKEN_SECRET, { addr, day, mode: body.mode, exp }), exp });
}

/** judge-accepted new answers for a question (x:<qid>:<listed count>), shared with players.mjs for grading */
export async function acceptedExtras(q) {
  const xr = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: `x:${q.id}:${q.answers.length}` } }, ConsistentRead: true }));
  return xr.Item?.list ? JSON.parse(xr.Item.list.S) : [];
}

export const handler = async (event) => {
  if (event.requestContext?.http?.method === 'GET') {
    if (event.rawPath?.startsWith('/auth/')) return oauthGet(event, { bump });
    return reply(404, { error: 'not found' });
  }
  let body;
  try {
    body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body ?? '');
  } catch {
    return reply(400, { error: 'bad json' });
  }
  if (!body || typeof body !== 'object') return reply(400, { error: 'bad json' });
  if (!TOKEN_SECRET) return reply(503, { error: 'judge unavailable' });
  const addr = addrKey(event.requestContext?.http?.sourceIp);
  const day = nyDay();
  if (event.rawPath === '/token') return mint(body, addr, day);
  if (['/me', '/nick', '/submit', '/board', '/link/start', '/link'].includes(event.rawPath)) {
    return playerRoute(event.rawPath, body, { addr, day, bump, questionData, acceptedExtras, tokenSecret: TOKEN_SECRET });
  }

  if (!judgeMode(body.mode)) return reply(403, { error: 'no judge in this mode' });
  const tok = verifyToken(TOKEN_SECRET, body.token, { addr, day });
  if (!tok.ok) return reply(401, { error: 'token', reason: tok.reason });
  const qid = typeof body.qid === 'string' ? body.qid.slice(0, 80) : '';
  const guess = typeof body.guess === 'string' ? body.guess.trim().slice(0, 80) : '';
  if (!qid || !norm(guess)) return reply(400, { error: 'missing qid/guess' });
  const q = (await questions()).get(qid);
  if (!q) return reply(404, { error: 'unknown question' });

  // judge-accepted new answers for this question (fed back to the worker)
  const xkey = `x:${qid}:${q.answers.length}`;
  const extra = await acceptedExtras(q);
  // list sizes in the key so edits to a question's list (or a newly accepted answer) don't serve stale verdicts
  const key = `m:${qid}:${q.answers.length}:${extra.length}:${norm(guess)}`;
  const hit = await cached(key);
  if (hit) return reply(200, hit); // cached verdicts don't count against any limit

  // the LLM judge is paused (its EC2 box is stopped): cached verdicts above still answer
  if (process.env.JUDGE_ON !== '1') return reply(503, { error: 'judge paused' });

  // the token's own budget first: when it's spent the page mints a new one and retries, without having
  // burned the address's minute/day budget on the rejected attempt
  if ((await bump(`t:${tok.t.i}`, TOKEN_TTL + 600)) > TOKEN_CAP) return reply(401, { error: 'token', reason: 'spent' });
  const minute = new Date().toISOString().slice(0, 16);
  if ((await bump(`r:${addr}:${minute}`, 120)) > IP_MIN) return reply(429, { error: 'slow down' });
  if ((await bump(`ad:${addr}:${day}`, 2 * 86400)) > IP_DAY) return reply(429, { error: 'daily limit' });
  if ((await bump(`gd:${day}`, 2 * 86400)) > GLOBAL_DAY) return reply(429, { error: 'judge is off for today' });

  let v;
  try {
    const r = await fetch(WORKER, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-judge-secret': SECRET },
      body: JSON.stringify({ qid, guess, extra }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (!r.ok) return reply(502, { error: 'judge unavailable' });
    v = await r.json();
  } catch {
    return reply(504, { error: 'judge timed out' });
  }
  let verdict = { kind: 'none' };
  if (v.kind === 'match' && Number.isInteger(v.idx)) verdict = { kind: 'match', idx: v.idx };
  else if (v.kind === 'new' && typeof v.answer === 'string' && TIERS.includes(v.tier)) {
    verdict = { kind: 'new', answer: v.answer.slice(0, 60), tier: v.tier, note: String(v.note ?? '').slice(0, 120) };
    const listed = new Set(q.answers.flatMap((a) => [a.answer, ...(a.aliases ?? [])]).map(norm));
    if (!listed.has(norm(verdict.answer)) && !extra.some((e) => norm(e.answer) === norm(verdict.answer)) && extra.length < 60) {
      const { kind, ...e } = verdict;
      extra.push({ ...e, guess, at: new Date().toISOString() });
      await ddb.send(new PutItemCommand({ TableName: TABLE, Item: { pk: { S: xkey }, list: { S: JSON.stringify(extra) } } }));
    }
  }
  await ddb.send(new PutItemCommand({
    TableName: TABLE,
    Item: { pk: { S: key }, verdict: { S: JSON.stringify(verdict) }, ttl: { N: String(Math.floor(Date.now() / 1000) + 30 * 86400) } },
  }));
  return reply(200, verdict);
};
