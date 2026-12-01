// Pure helpers for player accounts (no AWS imports, so tests can load them directly): signed login
// sessions and OAuth state, nickname rules, and the OAuth provider URLs.
import { createHmac, timingSafeEqual } from 'node:crypto';

const mac = (secret, data) => createHmac('sha256', secret).update(data).digest();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** `<kind>.<base64url(json)>.<base64url(hmac)>`: stateless, tamper-evident, expiring. */
export function sign(secret, kind, payload) {
  const body = `${kind}.${b64(payload)}`;
  return `${body}.${mac(secret, body).toString('base64url')}`;
}

/** The payload, or null when the token is missing, forged, of another kind, or past `e` (epoch s). */
export function unsign(secret, kind, token, now = Date.now()) {
  if (!secret || typeof token !== 'string' || token.length > 800) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== kind) return null;
  const want = mac(secret, `${parts[0]}.${parts[1]}`);
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let p;
  try {
    p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch {
    return null;
  }
  if (!p || typeof p !== 'object' || !Number.isFinite(p.e) || p.e * 1000 <= now) return null;
  return p;
}

export const SESSION_TTL = 120 * 86400; // seconds
export const STATE_TTL = 15 * 60;

/** A login session for user id `uid` ("discord:123", "google:456"). */
export const signSession = (secret, uid, now = Date.now()) => sign(secret, 'bs1', { u: uid, e: Math.floor(now / 1000) + SESSION_TTL });
export function verifySession(secret, token, now = Date.now()) {
  const p = unsign(secret, 'bs1', token, now);
  return p && typeof p.u === 'string' && /^(discord|google):[\w-]{1,64}$/.test(p.u) ? p.u : null;
}

// ---------- OAuth ----------

export const PROVIDERS = {
  discord: {
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    scope: 'identify',
  },
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid profile', // profile only for the picture; the name that comes with it isn't kept
  },
};

/** Where the site may ask to be sent back to after signing in. */
export const RETURN_ORIGINS = ['https://battallion.pantheonofducks.com', 'http://localhost:5173'];
export const returnOrigin = (o) => (RETURN_ORIGINS.includes(o) ? o : RETURN_ORIGINS[0]);

/** `pick`: show Discord's consent screen (with its "Not you?") even when approved before: linking another account. */
export function authorizeUrl(provider, { clientId, redirectUri, state, pick = false }) {
  const p = PROVIDERS[provider];
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: p.scope, state });
  if (provider === 'discord') q.set('prompt', pick ? 'consent' : 'none'); // none: skip the consent screen when they've already approved
  if (provider === 'google') q.set('prompt', 'select_account');
  return `${p.authorize}?${q}`;
}

/** The `sub` claim of an id_token we just got straight from Google's token endpoint (TLS, so no signature check needed). */
export function googleSub(idToken, clientId) {
  try {
    const c = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString());
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!aud.includes(clientId) || !['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)) return null;
    return typeof c.sub === 'string' && /^\d{1,64}$/.test(c.sub) ? c.sub : null;
  } catch {
    return null;
  }
}

/** The `picture` claim of that id_token (needs the profile scope), if it's an https Google image URL. */
export function googlePicture(idToken) {
  try {
    const c = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString());
    return cleanAvatar(c.picture);
  } catch {
    return null;
  }
}

/** A Discord user's avatar (from /users/@me): their own, or the default one Discord would show. */
export function discordAvatar(u) {
  if (!u || typeof u.id !== 'string' || !/^\d{1,30}$/.test(u.id)) return null;
  if (typeof u.avatar === 'string' && /^(a_)?[0-9a-f]{32}$/.test(u.avatar)) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64`;
  // default avatars: new usernames by id, legacy name#1234 accounts by discriminator
  const legacy = u.discriminator && u.discriminator !== '0' && /^\d{1,4}$/.test(u.discriminator);
  const i = legacy ? Number(u.discriminator) % 5 : Number((BigInt(u.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${i}.png`;
}

/** Only https image URLs on the providers' own CDNs are kept (and shown), and not absurdly long ones. */
export function cleanAvatar(url) {
  if (typeof url !== 'string' || url.length > 400) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    if (u.hostname === 'cdn.discordapp.com' || /^[a-z0-9-]+\.googleusercontent\.com$/.test(u.hostname)) return u.href;
  } catch {
    /* not a URL */
  }
  return null;
}

// ---------- nicknames ----------

export const NICK_MIN = 2;
export const NICK_MAX = 20;

/** Names that would read as part of the game itself. */
const RESERVED = new Set(
  [
    'you', 'me', 'test', 'pantheon', 'intercontinental fish', 'subscribe to caterpillow', 'caterpillow', 'chad gdp', 'smite',
    'betterexamplefuncsplayer', 'examplefuncsplayer', 'lectureplayer', 'dev_test', 'starting rating', 'battallion', 'admin',
    'administrator', 'moderator', 'mod', 'staff', 'official', 'system', 'null', 'undefined', 'anonymous', 'unranked', 'player',
    'teh devs', 'prominence', 'prominence chan', 'judge',
  ].map((n) => nickKey(n)),
);

/** Uniqueness key: case, spaces and punctuation don't make a different name ("Foo Bar" = "foo_bar" = "foobar"). */
export function nickKey(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Trim, NFKC, collapse runs of spaces. */
export function cleanNick(s) {
  return String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

// leetspeak and lookalikes folded before the word check
const LEET = { 0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'l' };
// anywhere in the name, even run together with other words
const BAD_ANYWHERE = [
  'fuck', 'shit', 'cunt', 'bitch', 'whore', 'slut', 'nigger', 'nigga', 'faggot', 'fagot', 'retard', 'kike',
  'chink', 'tranny', 'pussy', 'cock', 'dildo', 'porn', 'hitler', 'nazi', 'rapist', 'molest', 'pedo', 'wank', 'twat', 'jizz',
  'blowjob', 'handjob', 'motherf', 'asshole', 'arsehole', 'bastard', 'penis', 'vagina', 'killyourself',
];
// short ones that hide inside innocent words (class, sussex, analysis, grape, spice): whole words only
const BAD_WORD = ['ass', 'arse', 'fag', 'fags', 'rape', 'raped', 'sex', 'anal', 'anus', 'tit', 'tits', 'dick', 'dicks', 'spic', 'coon', 'nig', 'niga', 'fuk', 'cum', 'kys', 'boner', 'hoe', 'hoes', 'piss', 'kkk', 'milf'];
// innocent words that contain a BAD_ANYWHERE string
const SAFE = ['niger', 'scunthorpe', 'shitake', 'peacock', 'cockpit', 'cockatoo', 'hancock', 'woodcock', 'cocktail', 'kysmet', 'pedometer', 'pedometers', 'pedal', 'torpedo', 'encyclopedia', 'cockroach', 'stopedo', 'expedo', 'biped', 'speedo'];

function fold(s) {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[0-9@$!|]/g, (c) => LEET[c] ?? c);
}

/** True when a nickname reads as a slur or obscenity (a basic guard, not a moderation system). */
export function rude(nick) {
  const f = fold(nick);
  const words = f.split(/[^a-z]+/).filter(Boolean);
  let run = words.join('');
  for (const ok of SAFE) run = run.split(ok).join('_');
  const squeezed = run.replace(/(.)\1+/g, '$1'); // fuuuck -> fuck
  if (BAD_ANYWHERE.some((b) => run.includes(b) || squeezed.includes(b.replace(/(.)\1+/g, '$1')))) return true;
  const squeezedWords = words.map((w) => w.replace(/(.)\1+/g, '$1'));
  return words.some((w) => BAD_WORD.includes(w)) || squeezedWords.some((w) => BAD_WORD.includes(w)) || BAD_WORD.includes(words.join(''));
}

/** {ok: true, nick, key} or {ok: false, error} for a proposed nickname. */
export function checkNick(raw) {
  const nick = cleanNick(raw);
  if (nick.length < NICK_MIN) return { ok: false, error: `At least ${NICK_MIN} characters.` };
  if (nick.length > NICK_MAX) return { ok: false, error: `At most ${NICK_MAX} characters.` };
  if (!/^[A-Za-z0-9 _.\-]+$/.test(nick)) return { ok: false, error: 'Letters, numbers, spaces and _ . - only.' };
  const key = nickKey(nick);
  if (key.length < NICK_MIN) return { ok: false, error: 'Needs a few letters or numbers.' };
  if (RESERVED.has(key)) return { ok: false, error: 'That name is taken.' };
  if (rude(nick)) return { ok: false, error: 'Pick something else.' };
  return { ok: true, nick, key };
}
