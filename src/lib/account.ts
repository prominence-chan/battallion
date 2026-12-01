// Player accounts on the page: the login session (a signed token from the API, kept in local storage),
// the nickname, putting today's result on the ladder, and reading a day's players. Sign-in itself is a
// full-page trip to Discord or Google through the API, which sends the browser back with #auth=<session>.
import type { PlayerScore } from './ladder.ts';

export const API_URL = 'https://q76wo44gmzyvpzvxqzsvgmzdhi0fxual.lambda-url.us-east-1.on.aws/';
/** where sign-in starts (and where the providers send you back to) */
export const AUTH_URL = API_URL;

const SESSION_KEY = 'battallion:session';
const PENDING_KEY = 'battallion:pending-submit';

export type Provider = 'discord' | 'google';

export interface Me {
  nick: string | null;
  /** the one you signed in with this time */
  provider: Provider;
  /** every sign-in that opens this account (Discord and Google once linked) */
  providers: Provider[];
  /** profile picture URL from the provider (captured at sign-in; null until the next sign-in for older accounts) */
  avatar: string | null;
  /** today's entry on the ladder, if any */
  today: { nick: string; score: number } | null;
}

function get(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function put(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage disabled: you stay signed in for this page only */
  }
}

let memSession: string | null = null;
export const session = () => memSession ?? get(SESSION_KEY);
export function signOut() {
  memSession = null;
  put(SESSION_KEY, null);
}

/** Same rule as the server: case, spaces and punctuation don't make a different name. */
export const nickKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Client-side check before asking the server (which has the final word: uniqueness, reserved, rude). */
export function nickProblem(raw: string): string | null {
  const n = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (n.length < 2) return 'At least 2 characters.';
  if (n.length > 20) return 'At most 20 characters.';
  if (!/^[A-Za-z0-9 _.\-]+$/.test(n)) return 'Letters, numbers, spaces and _ . - only.';
  if (nickKey(n).length < 2) return 'Needs a few letters or numbers.';
  return null;
}

const keepSession = (s: string) => {
  memSession = s;
  put(SESSION_KEY, s);
};

export type AuthTrip = { signedIn: true } | { linkProof: string } | { error: string; link: boolean };

/**
 * Picks up the result of a sign-in trip from the URL fragment (and clears it from the address bar).
 * {signedIn} when a session arrived, {linkProof} when a link trip came back (redeem it with redeemLink),
 * {error} when the trip failed (link: it was a link trip, and you're still signed in as before), or null.
 */
export function takeAuthFromUrl(): AuthTrip | null {
  const h = location.hash;
  if (!h.startsWith('#auth') && !h.startsWith('#link')) return null;
  const q = new URLSearchParams(h.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const s = q.get('auth');
  if (s && /^bs1\.[\w-]+\.[\w-]+$/.test(s)) {
    keepSession(s);
    return { signedIn: true };
  }
  const l = q.get('link');
  if (l && /^blp\.[\w-]+\.[\w-]+$/.test(l)) return { linkProof: l };
  return { error: q.get('auth_error') ?? 'failed', link: q.get('link') === '1' };
}

/** Leave for the provider. `submitDay` is remembered so the result goes on the ladder once you're back. */
export function signIn(provider: Provider, submitDay?: number) {
  if (submitDay) put(PENDING_KEY, String(submitDay));
  location.href = `${AUTH_URL}auth/${provider}?o=${encodeURIComponent(location.origin)}`;
}

/**
 * Sign in with another provider to join that account to this one. `keep`: 'them' when you're claiming a name
 * another account has (theirs is kept), 'me' from the account dialog (yours is kept when both have names).
 * Leaves the page, or returns an error.
 */
export async function startLink(provider: Provider, keep: 'them' | 'me'): Promise<{ error: string }> {
  try {
    const { status, j } = await post<{ link: string }>('link/start', { session: session(), keep });
    if (status !== 200 || typeof j.link !== 'string') return { error: status === 401 ? 'signed out' : j.error ?? `HTTP ${status}` };
    location.href = `${AUTH_URL}auth/${provider}?o=${encodeURIComponent(location.origin)}&link=${encodeURIComponent(j.link)}`;
    return { error: '' };
  } catch {
    return { error: 'couldn’t reach the server' };
  }
}

export type LinkResult = { result: 'linked' | 'same' | 'switched'; nick: string | null } | { error: string };

/** Back from a link trip: join the accounts (needs this page's session, the one that started it). */
export async function redeemLink(proof: string): Promise<LinkResult> {
  try {
    const { status, j } = await post<{ result: 'linked' | 'same' | 'switched'; nick: string | null; session?: string }>('link', { session: session(), proof });
    if (status !== 200) return { error: j.error ?? `HTTP ${status}` };
    if (j.result === 'switched' && typeof j.session === 'string' && /^bs1\.[\w-]+\.[\w-]+$/.test(j.session)) keepSession(j.session);
    return { result: j.result, nick: j.nick ?? null };
  } catch {
    return { error: 'couldn’t reach the server' };
  }
}

export function pendingSubmit(): number | null {
  const v = Number(get(PENDING_KEY));
  return Number.isInteger(v) && v > 0 ? v : null;
}
export const clearPendingSubmit = () => put(PENDING_KEY, null);

async function post<T>(path: string, body: unknown): Promise<{ status: number; j: T & { error?: string } }> {
  const r = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  return { status: r.status, j };
}

/** Who's signed in (null when signed out; a dead session is dropped). Throws when the API can't be reached. */
export async function fetchMe(): Promise<Me | null> {
  const s = session();
  if (!s) return null;
  const { status, j } = await post<Me>('me', { session: s });
  if (status === 401) {
    signOut();
    return null;
  }
  if (status !== 200) throw new Error(j.error ?? `HTTP ${status}`);
  const avatar = typeof j.avatar === 'string' && /^https:\/\/(cdn\.discordapp\.com|[a-z0-9-]+\.googleusercontent\.com)\//.test(j.avatar) ? j.avatar : null;
  const known = (p: unknown): p is Provider => p === 'discord' || p === 'google';
  const providers = Array.isArray(j.providers) ? j.providers.filter(known) : [];
  if (!providers.includes(j.provider)) providers.push(j.provider);
  return { nick: j.nick ?? null, provider: j.provider, providers, avatar, today: j.today ? { nick: j.today.nick, score: j.today.score } : null };
}

/** `taken`: another account has that name (maybe yours, signed in with the other provider: link it). */
export async function saveNick(nick: string): Promise<{ nick: string } | { error: string; taken?: boolean }> {
  try {
    const { status, j } = await post<{ nick: string; taken?: boolean }>('nick', { session: session(), nick });
    return status === 200 ? { nick: j.nick } : { error: j.error ?? 'Could not save that.', taken: status === 409 && j.taken === true };
  } catch {
    return { error: 'Couldn’t reach the server. Try again.' };
  }
}

export interface SubmitBody {
  token: string;
  day: number;
  ids: string[];
  guesses: { input: string; extra?: { answer: string; tier: string } }[];
}

export async function submitDay(b: SubmitBody): Promise<{ nick: string; score: number; already?: boolean } | { error: string; status: number }> {
  try {
    const { status, j } = await post<{ nick: string; score: number; already?: boolean }>('submit', { session: session(), ...b });
    return status === 200 ? { nick: j.nick, score: j.score, already: j.already } : { error: j.error ?? 'Could not add it.', status };
  } catch {
    return { error: 'Couldn’t reach the server.', status: 0 };
  }
}

/** A day's players, highest first. Empty on any failure: the ladder just has no players in it. */
export async function fetchBoard(day: number): Promise<PlayerScore[]> {
  try {
    const { status, j } = await post<{ players: PlayerScore[] }>('board', { day });
    if (status !== 200 || !Array.isArray(j.players)) return [];
    return j.players.filter((p) => typeof p.nick === 'string' && Number.isFinite(p.score));
  } catch {
    return [];
  }
}
