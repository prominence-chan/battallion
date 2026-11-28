// Battallion judge front door (Lambda function URL). Public, so it rate-limits and caches in DynamoDB;
// the actual check runs on the battallion-judge EC2 box (judge/server.py), called directly with a
// shared secret. It answers {kind:'match', idx} (a listed answer), {kind:'none'}, or rarely {kind:'new', answer, tier, note}
// for a correct answer the list missed. Accepted new answers are kept per question (x:<qid>) and fed back
// to the worker so later variants land on the same one.
import { DynamoDBClient, UpdateItemCommand, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';

const TABLE = 'battallion-judge';
const WORKER = process.env.WORKER_URL; // http://<eip>:8787/
const SECRET = process.env.WORKER_SECRET;
const DATA_URL = 'https://battallion.pantheonofducks.com/data/questions.json';
const IP_MIN = Number(process.env.IP_MIN ?? 10); // judged guesses per IP per minute
const IP_DAY = Number(process.env.IP_DAY ?? 100); // per IP per day
const GLOBAL_DAY = Number(process.env.GLOBAL_DAY ?? 3000); // everyone, per day
const WAIT_MS = 14000;
const TIERS = ['schooler', 'rare', 'deepcut'];

const ddb = new DynamoDBClient({ region: 'us-east-1' });

let pool = null;
let poolAt = 0;
async function questions() {
  if (pool && Date.now() - poolAt < 10 * 60 * 1000) return pool;
  const r = await fetch(DATA_URL);
  if (!r.ok) throw new Error(`data ${r.status}`);
  pool = new Map((await r.json()).questions.map((q) => [q.id, q]));
  poolAt = Date.now();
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

export const handler = async (event) => {
  let body;
  try {
    body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body ?? '');
  } catch {
    return reply(400, { error: 'bad json' });
  }
  const qid = typeof body.qid === 'string' ? body.qid.slice(0, 80) : '';
  const guess = typeof body.guess === 'string' ? body.guess.trim().slice(0, 80) : '';
  if (!qid || !norm(guess)) return reply(400, { error: 'missing qid/guess' });
  const q = (await questions()).get(qid);
  if (!q) return reply(404, { error: 'unknown question' });

  // judge-accepted new answers for this question (fed back to the worker)
  const xkey = `x:${qid}:${q.answers.length}`;
  const xr = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: xkey } }, ConsistentRead: true }));
  const extra = xr.Item?.list ? JSON.parse(xr.Item.list.S) : [];
  // list sizes in the key so edits to a question's list (or a newly accepted answer) don't serve stale verdicts
  const key = `m:${qid}:${q.answers.length}:${extra.length}:${norm(guess)}`;
  const hit = await cached(key);
  if (hit) return reply(200, hit);

  const ip = event.requestContext?.http?.sourceIp ?? 'unknown';
  const iso = new Date().toISOString();
  if ((await bump(`r:${ip}:${iso.slice(0, 16)}`, 120)) > IP_MIN) return reply(429, { error: 'slow down' });
  if ((await bump(`r:${ip}:${iso.slice(0, 10)}`, 2 * 86400)) > IP_DAY) return reply(429, { error: 'daily limit' });
  if ((await bump(`g:${iso.slice(0, 10)}`, 2 * 86400)) > GLOBAL_DAY) return reply(429, { error: 'judge is off for today' });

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
