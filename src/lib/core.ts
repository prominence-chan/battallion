// Core game logic: tiers, normalization, matching, daily selection.
// Self-contained (no imports) so Node can load it directly for validation/tests.

export type Tier = 'plankton' | 'tooclever' | 'schooler' | 'rare' | 'deepcut';
export type Grade = Tier | 'gem' | 'miss';

export interface Answer {
  answer: string;
  aliases?: string[];
  tier: Tier;
  gem?: boolean;
  gem_reason?: string;
  note?: string;
}

export interface Question {
  id: string;
  prompt: string;
  category?: string;
  blurb?: string;
  date?: string; // YYYY-MM-DD pin
  answers: Answer[];
  sources?: string[];
}

export const TIERS: Tier[] = ['plankton', 'tooclever', 'schooler', 'rare', 'deepcut'];

export interface GradeInfo {
  points: number;
  name: string;
  emoji: string;
  desc: string;
}

export const GRADE_INFO: Record<Grade, GradeInfo> = {
  plankton: { points: 10, name: 'Spam Bot', emoji: '🫧', desc: 'The answer the whole ladder spams first.' },
  tooclever: { points: 15, name: 'Loophole', emoji: '🔓', desc: 'Clever: technically answers the prompt by slipping around it. Most prompts have none.' },
  schooler: { points: 30, name: 'Scrim Regular', emoji: '🔧', desc: 'Solid. Plenty of players would get there.' },
  rare: { points: 60, name: 'Ladder Climber', emoji: '📡', desc: 'Genuinely uncommon. Few people say this.' },
  deepcut: { points: 85, name: 'Finalist', emoji: '🛰️', desc: 'Deep cut. You read the specs, the postmortems, and the changelog.' },
  gem: { points: 100, name: 'Champion', emoji: '🏆', desc: 'The hand-picked best answer (one or two per prompt).' },
  miss: { points: 0, name: 'Bytecode Exceeded', emoji: '⬛', desc: 'The clock ran out before you hit anything on the list. Wrong guesses just let you try again.' },
};

export const ROUNDS = 7;
export const ROUND_SECONDS = 25;
export const MAX_SCORE = ROUNDS * GRADE_INFO.gem.points;
export const LAUNCH_DATE = '2026-11-28';
export const SITE_URL = 'https://battallion.pantheonofducks.com';

export function gradeOf(a: Answer): Grade {
  return a.gem ? 'gem' : a.tier;
}

// ---------- normalization ----------

export function normalize(s: string): string {
  let t = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/#/g, ' sharp ');
  t = t.replace(/^the\s+/, '');
  const words = t.split(/[^a-z0-9]+/).filter(Boolean);
  const last = words.length - 1;
  // naive plural: drop a trailing "s" on the last word (not -ss/-us/-is: glass, plus, analysis)
  if (last >= 0 && words[last].length > 3 && /[^sui]s$/.test(words[last])) words[last] = words[last].slice(0, -1);
  return words.join('');
}

export function levenshtein(a: string, b: string, max = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Typo budget for a key of this length. */
export function fuzzBudget(len: number): number {
  if (len >= 9) return 2;
  if (len >= 5) return 1;
  return 0;
}

// ---------- matching ----------

interface Key {
  key: string;
  idx: number;
  canonical: boolean;
}

export interface MatchIndex {
  exact: Map<string, Key>;
  keys: Key[];
}

export function answerKeys(a: Answer): string[] {
  const out: string[] = [];
  for (const s of [a.answer, ...(a.aliases ?? [])]) {
    const k = normalize(s);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

export function buildIndex(q: Question): MatchIndex {
  const exact = new Map<string, Key>();
  const keys: Key[] = [];
  q.answers.forEach((a, idx) => {
    answerKeys(a).forEach((key, i) => {
      const k: Key = { key, idx, canonical: i === 0 };
      keys.push(k);
      const existing = exact.get(key);
      // canonical names win over aliases; otherwise first wins
      if (!existing || (k.canonical && !existing.canonical)) exact.set(key, k);
    });
  });
  return { exact, keys };
}

export interface MatchResult {
  idx: number;
  /** true when typed text normalizes to the canonical name exactly */
  exact: boolean;
  fuzzy: boolean;
  distance: number;
}

export function matchAnswer(index: MatchIndex, input: string): MatchResult | null {
  const n = normalize(input);
  if (!n) return null;
  const hit = index.exact.get(n);
  if (hit) return { idx: hit.idx, exact: hit.canonical, fuzzy: false, distance: 0 };
  if (n.length < 4) return null;
  let best: { k: Key; d: number } | null = null;
  for (const k of index.keys) {
    const budget = Math.min(fuzzBudget(k.key.length), fuzzBudget(Math.max(n.length, 5)));
    if (budget === 0) continue;
    const d = levenshtein(n, k.key, budget);
    if (d > budget) continue;
    if (!best || d < best.d || (d === best.d && k.canonical && !best.k.canonical)) best = { k, d };
  }
  if (!best) return null;
  return { idx: best.k.idx, exact: false, fuzzy: true, distance: best.d };
}

// ---------- dates & daily selection ----------

/** YYYY-MM-DD in America/New_York for the given instant. */
export function nyDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function dateToUtcDays(d: string): number {
  const [y, m, day] = d.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, day) / 86400000);
}

export function dayNumberFor(date: string): number {
  return dateToUtcDays(date) - dateToUtcDays(LAUNCH_DATE) + 1;
}

export function dateForDay(n: number): string {
  const ms = (dateToUtcDays(LAUNCH_DATE) + n - 1) * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function todayNumber(now: Date = new Date()): number {
  return dayNumberFor(nyDate(now));
}

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(arr: T[], rand: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Prompts for day N. The unpinned pool is laid out as an endless sequence of
 * seeded shuffles (one per cycle), so nothing repeats until the pool is used up.
 * Day N reads 7 slots starting at (N-1)*7. Questions pinned with a `date`
 * take over that day's slots first.
 */
export function questionsForDay(pool: Question[], n: number, count = ROUNDS): Question[] {
  const date = dateForDay(n);
  const pinned = pool.filter((q) => q.date === date).slice(0, count);
  const rotation = pool.filter((q) => !q.date).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out = pinned.slice();
  if (rotation.length === 0) return out;
  const cycleOrder = new Map<number, Question[]>();
  const at = (i: number): Question => {
    const c = Math.floor(i / rotation.length);
    let order = cycleOrder.get(c);
    if (!order) {
      order = shuffle(rotation, mulberry32(hashStr(`battallion:cycle:${c}`)));
      cycleOrder.set(c, order);
    }
    return order[i % rotation.length];
  };
  const start = Math.max(0, n - 1) * count;
  for (let i = start; out.length < count && i < start + count + rotation.length; i++) {
    const q = at(i);
    if (!out.some((o) => o.id === q.id)) out.push(q);
  }
  return out;
}

export function randomQuestions(pool: Question[], count = ROUNDS, rand: () => number = Math.random): Question[] {
  return shuffle(pool, rand).slice(0, count);
}

// ---------- results ----------

export interface ScoreBand {
  min: number;
  title: string;
  line: string;
}

export const BANDS: ScoreBand[] = [
  { min: 700, title: 'Flawless Victory', line: 'Seven champion picks. The devs would like a word.' },
  { min: 550, title: 'Grand Finals', line: 'Livestream-worthy. Somebody clip this.' },
  { min: 430, title: 'Finalist', line: 'You know where the bodies (and the bytecode) are buried.' },
  { min: 320, title: 'Qualified', line: 'Solid bracket run. Your bot would make the stream.' },
  { min: 220, title: 'Ladder Grinder', line: 'Respectable elo. Keep scrimming.' },
  { min: 140, title: 'Sprint Survivor', line: 'You made it past the first sprint.' },
  { min: 70, title: 'examplefuncsplayer', line: 'It moves randomly and sometimes wins.' },
  { min: 0, title: 'Died on Turn 1', line: 'Exception in thread "main". Try again tomorrow.' },
];

export function bandFor(score: number): ScoreBand {
  return BANDS.find((b) => score >= b.min) ?? BANDS[BANDS.length - 1];
}

export function shareText(label: string, score: number, grades: Grade[]): string {
  const emojis = grades.map((g) => GRADE_INFO[g].emoji).join('');
  return `Battallion ${label} 🤖\n${score}\n\n${emojis}\n${SITE_URL}`;
}
