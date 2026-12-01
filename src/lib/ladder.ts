// The simulated ladder's numbers, all in one place: how a day's score turns into
// a rating, how a rating turns into a rank, and the landmark teams that sit at
// fixed ratings. Self-contained (no DOM) so Node can load it for tests.
//
// Tuning: edit SCORE_CURVE (score -> rating) and RANK_CURVE (rating -> teams
// above you). Both are knot tables; values between knots are interpolated
// (monotone cubic for the score curve, log-linear for the rank curve), so any
// monotone set of knots stays smooth and never goes backwards.

export const MAX_POINTS = 700;

/**
 * Score -> rating. Flat-ish at the bottom (a nudge per easy answer), steady
 * through the middle, steep at the top: six finalists (510) reach Pantheon (3201),
 * the stretch just above it is gentler, and the last climb to 4481 needs champion
 * picks (only a perfect 700 gets there).
 */
export const SCORE_CURVE: [score: number, rating: number][] = [
  [0, 700],
  [30, 860],
  [70, 1030],
  [110, 1173], // examplefuncsplayer: about two lectureplayer answers in
  [150, 1250], // dev_test
  [205, 1420],
  [240, 1500], // the 1500 start line
  [260, 1538], // lectureplayer
  [305, 1790],
  [360, 2140],
  [410, 2500],
  [450, 2790],
  [480, 2995],
  [510, 3201], // Pantheon: six finalists
  [560, 3420],
  [610, 3680],
  [650, 3950],
  [680, 4220],
  [700, 4481], // test: perfect day only
];

/**
 * Rating -> how many teams sit above that rating (continuous). Above Pantheon
 * there is only test: the void. Below, the ladder thickens fast; the top hundred
 * is kept sparse (each step up thinner than the last) so climbing it is reachable.
 */
export const RANK_CURVE: [rating: number, above: number][] = [
  [3201, 1], // Pantheon is #2
  [3099, 2],
  [3026, 3], // Intercontinental Fish #4
  [2960, 4],
  [2800, 5],
  [2600, 8], // the top thins out more the higher you go, so top 100/50/25/10 are reachable
  [2400, 14],
  [2200, 27],
  [2000, 55],
  [1800, 110],
  [1600, 260],
  [1500, 390],
  [1400, 540],
  [1300, 720],
  [1200, 900],
  [1100, 1060],
  [1000, 1190],
  [900, 1290],
  [800, 1360],
  [650, 1420],
  [500, 1470],
];

export const TOP_RATING = 4481;
/** lowest rating the ladder draws (rivals continue below a fresh start) */
export const FLOOR_RATING = 560;
/** minimum rating between two drawn rows (deep ranks get sampled, the summit is every rank) */
export const ROW_GAP = 15;
/** empty rungs drawn in the void between Pantheon and test */
export const VOID_ROWS = 18;
/** once the day is done the void draws compressed: rating from Pantheon to the first compressed rung */
export const VOID_STEP = 90;
/** each compressed rung is this much further (in rating) above the last, tighter the higher you go */
export const VOID_GROWTH = 1.35;

/**
 * Ratings of the empty rungs between Pantheon and test: evenly spaced, the void's
 * normal scale while you play. Purely visual: the score curve decides who gets there.
 */
export function voidRungs(): number[] {
  const p = RANK_CURVE[0][0];
  return Array.from({ length: VOID_ROWS }, (_, i) => p + ((TOP_RATING - p) * (i + 1)) / (VOID_ROWS + 1));
}

/**
 * The void's compressed scale, used after the final answer: a handful of rungs spaced
 * wider and wider so the whole void is only a few rows tall and test sits on screen
 * above you. Returned with Pantheon and test as the ends; rung k is k rows up.
 */
export function compressedVoid(): number[] {
  const out = [RANK_CURVE[0][0]];
  let r = out[0];
  let step = VOID_STEP;
  while (r + step < TOP_RATING - step * 0.55) {
    r += step;
    out.push(r);
    step *= VOID_GROWTH;
  }
  out.push(TOP_RATING);
  return out;
}

/** rating in the void -> rows above Pantheon on the compressed scale */
export function compressedRows(rating: number): number {
  const k = compressedVoid();
  if (rating <= k[0]) return 0;
  for (let i = 1; i < k.length; i++) if (rating <= k[i]) return i - 1 + (rating - k[i - 1]) / (k[i] - k[i - 1]);
  return k.length - 1;
}

export type LandmarkKind = 'team' | 'mark';

export interface Landmark {
  id: string;
  rating: number;
  /** team name on the row ('team') or the marker label ('mark') */
  name: string;
  /** short caption shown when you pass it */
  caption: string;
  /** subtle tag in the competition column */
  tag: string;
  kind: LandmarkKind;
}

/**
 * Landmarks. Teams are real rows on the ladder; marks are thin rules. Captions
 * exaggerate a little: it's flavor.
 */
export const LANDMARKS: Landmark[] = [
  { id: 'test', rating: 4481, name: 'test', tag: 'cambc ’26', kind: 'team', caption: 'test is the best. Highest recorded elo, via exploiting the engine.' },
  { id: 'pantheon', rating: 3201, name: 'Pantheon', tag: 'cambc ’26', kind: 'team', caption: 'Highest elo reached at the end of any battlecode. Back-to-back cambc champions.' },
  { id: 'ifish', rating: 3026, name: 'Intercontinental Fish', tag: 'cambc ’26', kind: 'team', caption: 'cambc Autumn\'s #1 seed going into Finals, and the last wall before Pantheon.' },
  { id: 'caterpillow', rating: 2095, name: 'subscribe to caterpillow', tag: 'MIT ’26', kind: 'team', caption: 'You better be subscribed. MIT Battlecode 2026 champions.' },
  { id: 'chad-gdp', rating: 2705, name: 'chad gdp', tag: 'UNSW ’26', kind: 'team', caption: 'Won the UNSW Grand Final 8-5 over aAah. This is them at their peak.' },
  { id: 'smite', rating: 2438, name: 'smite', tag: 'MIT ’22', kind: 'team', caption: 'Top of the 2022 MIT ladder: the highest MIT ladder score on record.' },
  { id: 'better-efp', rating: 1877, name: 'betterexamplefuncsplayer', tag: 'MIT ’25', kind: 'team', caption: 'examplefuncsplayer with one more if statement. Peaked here after a thousand ranked games and never let anyone forget it.' },
  { id: 'lectureplayer', rating: 1538, name: 'lectureplayer', tag: 'MIT ’24', kind: 'team', caption: 'The bot from the lectures. Sits just above the starting line, smugly.' },
  { id: 'cambc-start', rating: 1500, name: 'Starting rating', tag: '', kind: 'mark', caption: 'Every new cambc team starts at 1500. So does nearly every other ladder. Everything below this is losing to bots.' },
  { id: 'dev-test', rating: 1250, name: 'dev_test', tag: 'ByteFight ’26', kind: 'team', caption: 'ByteFight\'s TA test bot. Never once cracked 1500.' },
  { id: 'examplefuncsplayer', rating: 1173, name: 'examplefuncsplayer', tag: 'reference', kind: 'team', caption: 'MIT\'s reference player: moves randomly, sometimes wins. Ended 2023 at 1173.' },
];

// ---------- interpolation ----------

/** Fritsch–Carlson monotone cubic through (xs, ys). */
function monotone(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  const d: number[] = [];
  const m: number[] = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0] + m[0] * (x - xs[0]);
    if (x >= xs[n - 1]) return ys[n - 1] + m[n - 1] * (x - xs[n - 1]);
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

const ratingCurve = monotone(
  SCORE_CURVE.map((k) => k[0]),
  SCORE_CURVE.map((k) => k[1]),
);

/** Continuous rating for a (possibly fractional) score. */
export function ratingAt(score: number): number {
  return ratingCurve(score);
}

export const ratingFor = (score: number) => Math.round(ratingAt(score));

/** Inverse of ratingAt (bisection; the curve is monotone). */
export function scoreAt(rating: number): number {
  let lo = -400;
  let hi = MAX_POINTS + 50;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (ratingAt(mid) < rating) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Continuous count of teams strictly above a rating. */
export function teamsAbove(rating: number): number {
  if (rating >= TOP_RATING) return 0;
  if (rating >= RANK_CURVE[0][0]) return 1;
  const K = RANK_CURVE;
  for (let i = 0; i < K.length - 1; i++) {
    const [r0, a0] = K[i];
    const [r1, a1] = K[i + 1];
    if (rating >= r1) {
      const t = (r0 - rating) / (r0 - r1);
      return Math.exp(Math.log(a0) + t * (Math.log(a1) - Math.log(a0)));
    }
  }
  // below the last knot: keep the last slope
  const [r0, a0] = K[K.length - 2];
  const [r1, a1] = K[K.length - 1];
  return a1 + ((a1 - a0) / (r0 - r1)) * (r1 - rating);
}

/** Rank for a rating: one more than the teams above it (ties with a row count as passing it). */
export const rankAtRating = (rating: number) => 1 + Math.ceil(teamsAbove(rating) - 1e-9);

const TEAM_MARKS = () => LANDMARKS.filter((l) => l.kind === 'team').map((l) => ({ rating: l.rating, rank: rankAtRating(l.rating) }));
let teamMarks: { rating: number; rank: number }[] | null = null;

/**
 * Rank for a rating, never level with a landmark team still above you
 * (landmarks sit at their own ratings, slightly off the smooth curve).
 */
export function rankAtRatingShown(rating: number): number {
  teamMarks ??= TEAM_MARKS();
  let r = rankAtRating(rating);
  for (const m of teamMarks) if (m.rating > rating + 1e-9) r = Math.max(r, m.rank + 1);
  return r;
}

/** Rank for a day's score. */
export const rankFor = (score: number) => rankAtRatingShown(ratingAt(score));

/** The rating where rank k starts (lowest rating that still holds rank k). */
export function ratingOfRank(k: number): number {
  if (k <= 1) return TOP_RATING;
  if (k === 2) return RANK_CURVE[0][0];
  // teamsAbove is decreasing in rating: find r with teamsAbove(r) = k - 1
  let lo = FLOOR_RATING - 600;
  let hi = RANK_CURVE[0][0];
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (teamsAbove(mid) > k - 1) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Ratings of the rows drawn on the ladder (summit first), with their ranks. */
export function ladderRows(): { rating: number; rank: number; landmark?: Landmark }[] {
  const rows: { rating: number; rank: number; landmark?: Landmark }[] = [];
  const teams = LANDMARKS.filter((l) => l.kind === 'team');
  let k = 1;
  let last = Infinity;
  for (;;) {
    const r = ratingOfRank(k);
    if (r < FLOOR_RATING) break;
    if (last - r >= ROW_GAP || k <= 2) {
      rows.push({ rating: r, rank: k });
      last = r;
    }
    k++;
  }
  // landmark teams take their rank's row; generic rows crowding them step aside
  for (const t of teams) {
    const rank = rankAtRating(t.rating);
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (!row.landmark && (row.rank === rank || Math.abs(row.rating - t.rating) < ROW_GAP * 0.6)) rows.splice(i, 1);
    }
    rows.push({ rating: t.rating, rank, landmark: t });
  }
  rows.sort((a, b) => b.rating - a.rating);
  return rows;
}

// ---------- players ----------

/** A signed-in player's result for the day, drawn as a row on the ladder. */
export interface PlayerScore {
  nick: string;
  score: number;
}

export interface LadderRow {
  rating: number;
  rank: number;
  landmark?: Landmark;
  player?: PlayerScore;
}

/**
 * Players above Pantheon with at least one empty rung of the void between them and Pantheon stay hidden
 * until you've played the day's last prompt: the void is the reveal.
 */
export function hiddenInVoid(score: number): boolean {
  return ratingAt(score) > voidRungs()[0] + 1e-9;
}

/**
 * The ladder with the day's players in it. Each player takes the rank their rating would hold; generic rows
 * crowding a player step aside (as they do for landmarks), landmarks never do. Players above Pantheon
 * hold #2 like the void itself. Summit first.
 */
export function withPlayers(rows: LadderRow[], players: PlayerScore[]): LadderRow[] {
  const out = rows.slice();
  for (const p of players) {
    const rating = ratingAt(p.score);
    const rank = rating >= RANK_CURVE[0][0] && rating < TOP_RATING ? 2 : rankAtRatingShown(rating);
    for (let i = out.length - 1; i >= 0; i--) {
      const row = out[i];
      if (!row.landmark && !row.player && row.rank > 2 && (row.rank === rank || Math.abs(row.rating - rating) < ROW_GAP * 0.6)) out.splice(i, 1);
    }
    out.push({ rating, rank, player: p });
  }
  out.sort((a, b) => b.rating - a.rating);
  return out;
}
