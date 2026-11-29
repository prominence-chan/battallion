// Pure helpers for the judge front door (no AWS imports, so tests can load them directly).
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

/** The battallion day: YYYY-MM-DD in America/New_York (same key the game uses; sets reset at NY midnight). */
export function nyDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Rate-limit bucket for a source address: IPv4 as the full address, IPv6 by its /64 prefix
 * (one household or phone usually gets a whole /64, so per-address limits on IPv6 would be trivial to dodge).
 * IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as the IPv4 address. Anything unparseable shares one bucket.
 */
export function addrKey(ip) {
  if (typeof ip !== 'string') return 'unknown';
  let s = ip.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(':')) return isV4(s) ? s.split('.').map(Number).join('.') : 'unknown';
  // dotted IPv4 tail (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) -> two hex groups
  const tail = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    if (!isV4(tail[2])) return 'unknown';
    const [a, b, c, d] = tail[2].split('.').map(Number);
    s = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return 'unknown';
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups = head;
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return 'unknown';
    groups = [...head, ...Array(fill).fill('0'), ...rest];
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return 'unknown';
  const n = groups.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return `${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
  return `${n.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}

function isV4(s) {
  const p = s.split('.');
  return p.length === 4 && p.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255);
}

// ---------- session tokens ----------
// v1.<base64url(json payload)>.<base64url(hmac-sha256)>, payload { a: address bucket, d: battallion day,
// m: mode, e: expiry (epoch s), i: random id for the per-token counter }. Stateless: only the per-token use
// counter lives in DynamoDB.

const MODES = ['daily', 'archive'];
const mac = (secret, data) => createHmac('sha256', secret).update(data).digest();

export function signToken(secret, { addr, day, mode, exp, id = randomBytes(9).toString('base64url') }) {
  const body = `v1.${Buffer.from(JSON.stringify({ a: addr, d: day, m: mode, e: exp, i: id })).toString('base64url')}`;
  return `${body}.${mac(secret, body).toString('base64url')}`;
}

/** {ok: true, t} or {ok: false, reason}: missing | invalid | expired | address | day | mode */
export function verifyToken(secret, token, { addr, day, now = Date.now() }) {
  if (typeof token !== 'string' || !token) return { ok: false, reason: 'missing' };
  if (!secret) return { ok: false, reason: 'invalid' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || token.length > 400) return { ok: false, reason: 'invalid' };
  const want = mac(secret, `${parts[0]}.${parts[1]}`);
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: 'invalid' };
  let t;
  try {
    t = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (!t || typeof t.i !== 'string' || !Number.isFinite(t.e)) return { ok: false, reason: 'invalid' };
  if (t.e * 1000 <= now) return { ok: false, reason: 'expired' };
  if (t.d !== day) return { ok: false, reason: 'day' };
  if (t.a !== addr) return { ok: false, reason: 'address' };
  if (!MODES.includes(t.m)) return { ok: false, reason: 'mode' };
  return { ok: true, t };
}

/** Modes that may use the LLM judge. Unlimited is local matching only. */
export const judgeMode = (m) => MODES.includes(m);
