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
  /** scraped extras (big rule-based lists): matched locally like answers, but not sent to the judge */
  more?: Answer[];
  sources?: string[];
}

/** The question as the client plays it: listed answers first (judge indices stay valid), then the scraped extras. */
export function playable(q: Question): Question {
  return q.more?.length ? { ...q, answers: [...q.answers, ...q.more], more: undefined } : q;
}

export const TIERS: Tier[] = ['plankton', 'tooclever', 'schooler', 'rare', 'deepcut'];

export interface GradeInfo {
  points: number;
  name: string;
  emoji: string;
  desc: string;
}

export const GRADE_INFO: Record<Grade, GradeInfo> = {
  plankton: { points: 10, name: 'examplefuncsplayer', emoji: '🫧', desc: 'The answer the whole ladder spams first.' },
  tooclever: { points: 15, name: 'test', emoji: '🔓', desc: 'Clever: technically answers the prompt by slipping around it. Most prompts have none.' },
  schooler: { points: 30, name: 'lectureplayer', emoji: '🔧', desc: 'Solid. Plenty of players would get there.' },
  rare: { points: 60, name: 'one shot', emoji: '📡', desc: 'Genuinely uncommon. Few people say this.' },
  deepcut: { points: 85, name: 'finalist', emoji: '🛰️', desc: 'Deep cut. You read the specs, the postmortems, and the changelog.' },
  gem: { points: 100, name: 'champion', emoji: '🏆', desc: 'The hand-picked best answer (one or two per prompt).' },
  miss: { points: 0, name: 'Bytecode Exceeded', emoji: '⬛', desc: 'The clock ran out before you hit anything on the list. Wrong guesses cost a little time, then you try again.' },
};

export const ROUNDS = 7;
export const ROUND_SECONDS = 25;
export const MAX_SCORE = ROUNDS * GRADE_INFO.gem.points;

// ---------- wrong-guess clock ----------
// Each wrong guess in a row takes a little more off the clock, and once you've missed NO_PAUSE_AFTER
// in a row the clock stops pausing while the judge checks, so spamming guesses can't stall a prompt.
// The streak is per prompt: it resets when that prompt ends (a correct answer, or the clock).

export const PENALTY_STEP_MS = 300;
export const PENALTY_MAX_MS = 3000;
export const NO_PAUSE_AFTER = 10;

/** Time taken off the clock for the nth wrong guess in a row (n = 1 for the first). */
export function wrongPenaltyMs(n: number): number {
  if (!(n >= 1)) return 0;
  return Math.min(PENALTY_MAX_MS, Math.floor(n) * PENALTY_STEP_MS);
}

/** Whether the clock pauses while the judge checks, given the wrong guesses already in a row. */
export function judgePauses(fails: number): boolean {
  return fails < NO_PAUSE_AFTER;
}

export const LAUNCH_DATE = '2026-11-28';
export const SITE_URL = 'https://battallion.skyenxt.com';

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

/** Word tokens for order-insensitive matching: same cleanup as normalize, plurals dropped per word, filler words removed. */
export function tokens(s: string): string[] {
  const t = s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/#/g, ' sharp ')
    // split camelCase / snake_case so "VoronoiCore" and "voronoi_core" share words
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return t
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 3 && /[^sui]s$/.test(w) ? w.slice(0, -1) : w));
}
const FILLER = new Set(['the', 'a', 'an', 'of', 'and']);

/** Optimal-string-alignment distance (Levenshtein + adjacent swaps), capped: returns max+1 once it can't be <= max. */
export function levenshtein(a: string, b: string, max = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const n = b.length;
  let pp = new Array(n + 1).fill(0);
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) v = Math.min(v, pp[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [pp, prev, cur] = [prev, cur, pp];
  }
  return prev[n];
}

/** Typo budget for a key of this length. */
export function fuzzBudget(len: number): number {
  if (len >= 12) return 4;
  if (len >= 8) return 3;
  if (len >= 5) return 2;
  if (len >= 4) return 1;
  return 0;
}

// ---------- matching ----------

interface Key {
  key: string;
  idx: number;
  canonical: boolean;
  words: string[];
  /** words sorted and joined: order-insensitive form */
  bag: string;
}

export interface MatchIndex {
  exact: Map<string, Key>;
  keys: Key[];
}

export function answerKeys(a: Answer): string[] {
  return answerForms(a).map((f) => f.key);
}

function answerForms(a: Answer): { key: string; words: string[] }[] {
  const out: { key: string; words: string[] }[] = [];
  for (const s of [a.answer, ...(a.aliases ?? [])]) {
    const k = normalize(s);
    if (k && !out.some((o) => o.key === k)) out.push({ key: k, words: tokens(s) });
  }
  return out;
}

export function buildIndex(q: Question): MatchIndex {
  const exact = new Map<string, Key>();
  const keys: Key[] = [];
  q.answers.forEach((a, idx) => {
    answerForms(a).forEach(({ key, words }, i) => {
      const k: Key = { key, idx, canonical: i === 0, words, bag: [...words].sort().join('') };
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

/** The single answer idx among hits, or null when they point at different answers. */
function only(hits: { k: Key; d: number }[]): { k: Key; d: number } | null {
  if (!hits.length) return null;
  const best = Math.min(...hits.map((h) => h.d));
  const top = hits.filter((h) => h.d === best);
  if (new Set(top.map((h) => h.k.idx)).size > 1) return null;
  return top.find((h) => h.k.canonical) ?? top[0];
}

/**
 * Exact (normalized) first; then, as autocorrect suggestions, in order: same words in another order,
 * small typos (incl. swapped letters, also on the reordered form), a part of exactly one answer's name
 * ("voronoi" -> voronoi_core), and an answer's name plus one extra word. It's generous on purpose (no judge
 * behind it), but anything that could mean two different answers is left alone, and numbers must agree.
 */
export function matchAnswer(index: MatchIndex, input: string): MatchResult | null {
  const r = matchInner(index, input);
  if (r) return r;
  // "TowerTracker.java", "voronoi_core.py": a source-file name for a listed class or module
  const bare = input.trim().replace(SOURCE_EXT, '');
  return bare !== input.trim() && bare ? matchInner(index, bare) : null;
}
const SOURCE_EXT = /\.(java|kt|scala|py|cpp|cc|cxx|c|h|hpp|hh|rs|ts|js|go|ml|cs)$/i;

function matchInner(index: MatchIndex, input: string): MatchResult | null {
  const n = normalize(input);
  if (!n) return null;
  const hit = index.exact.get(n);
  if (hit) return { idx: hit.idx, exact: hit.canonical, fuzzy: false, distance: 0 };
  const words = tokens(input);
  const bag = [...words].sort().join('');
  const fuzzy = (k: Key, d: number): MatchResult => ({ idx: k.idx, exact: false, fuzzy: true, distance: d });

  // 1. reordered words ("nav bug" -> Bug Nav)
  if (words.length > 1) {
    const r = only(index.keys.filter((k) => k.bag === bag).map((k) => ({ k, d: 0 })));
    if (r) return fuzzy(r.k, 0);
  }
  if (n.length < 3) return null;

  // 2. typos, on the plain and the reordered form
  const typos: { k: Key; d: number }[] = [];
  for (const k of index.keys) {
    const budget = Math.min(fuzzBudget(k.key.length), fuzzBudget(Math.max(n.length, 5)));
    // a different number is a different answer, not a typo
    if (budget === 0 || digits(n) !== digits(k.key)) continue;
    let d = levenshtein(n, k.key, budget);
    if (words.length > 1 && k.words.length > 1) d = Math.min(d, levenshtein(bag, k.bag, budget));
    if (d <= budget) typos.push({ k, d });
  }
  if (typos.length) {
    const r = only(typos);
    return r ? fuzzy(r.k, r.d) : null;
  }

  // 3. part of exactly one answer: whole words of it, or a chunk of its name (4+ chars, a decent share of it)
  const parts = index.keys.filter((k) => {
    if (words.length && words.every((w) => k.words.includes(w)) && words.length < k.words.length) return true;
    if (n.length >= 3 && k.key.startsWith(n)) return true;
    if (n.length >= 4 && k.key.includes(n) && n.length * 4 >= k.key.length) return true;
    // initials: "jps" -> Jump Point Search
    if (k.words.length >= 3 && n === k.words.map((w) => w[0]).join('')) return true;
    // every typed word is (nearly) one of the answer's words: "voronio" -> voronoi_core
    return words.length > 0 && words.every((w) => w.length >= 4 && k.words.some((x) => digits(w) === digits(x) && levenshtein(w, x, 2) <= (w.length >= 7 ? 2 : 1)));
  });
  if (new Set(parts.map((k) => k.idx)).size === 1) return fuzzy(parts[0], 1);
  if (parts.length) return null;

  // 4. an answer's whole name with extra words around it ("some bugnav algorithm"); the longest name wins
  if (words.length > 1) {
    const inside: { k: Key; d: number }[] = [];
    for (let from = 0; from < words.length; from++) {
      for (let to = from + 1; to <= words.length; to++) {
        const run = words.slice(from, to).join('');
        const k = run.length >= 4 ? index.exact.get(run) : undefined;
        if (k) inside.push({ k, d: -run.length });
      }
    }
    const r = only(inside);
    if (r) return fuzzy(r.k, 1);
  }
  return null;
}

const digits = (s: string) => s.replace(/\D+/g, ' ').trim();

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
  { min: 700, title: 'Flawless Victory', line: 'Seven champion picks. You caught test at 4481, and you didn’t even need an exploit.' },
  { min: 640, title: 'Into the Void', line: 'Above Pantheon. Nobody has been up here legitimately. Until now?' },
  { min: 510, title: 'Pantheon Territory', line: 'The highest legit elo ever, matched. Somebody clip this.' },
  { min: 440, title: 'Grand Finals', line: 'Top ten. Your bot is on the livestream.' },
  { min: 340, title: 'Finalist', line: 'You know where the bodies (and the bytecode) are buried.' },
  { min: 240, title: 'Qualified', line: 'Solid bracket run. Top hundred, comfortably.' },
  { min: 150, title: 'Ladder Grinder', line: 'Respectable elo. Keep scrimming.' },
  { min: 80, title: 'Sprint Survivor', line: 'You beat examplefuncsplayer and made it past the first sprint.' },
  { min: 30, title: 'examplefuncsplayer', line: 'It moves randomly and sometimes wins.' },
  { min: 0, title: 'Died on Turn 1', line: 'Exception in thread "main". Try again tomorrow.' },
];

export function bandFor(score: number): ScoreBand {
  return BANDS.find((b) => score >= b.min) ?? BANDS[BANDS.length - 1];
}

export function shareText(label: string, score: number, grades: Grade[]): string {
  const emojis = grades.map((g) => GRADE_INFO[g].emoji).join('');
  return `Battallion ${label} 🤖\n${score}\n\n${emojis}\n${SITE_URL}`;
}
