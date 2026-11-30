// The ladder world: one continuous, simulated season leaderboard that sits behind
// every screen. You are a highlighted row in it. Each round's answer climbs you
// up the list: rows you overtake swap down past you, tier lines open as section
// breaks in the table and light up as you cross them, landmark teams flash their
// caption as you pass them, and your place carries over from round to round.
//
// Geometry. Rows ("seats") come from lib/ladder.ts: every rank near the summit,
// sampled ranks deeper down, landmark teams at their fixed ratings, and a stack
// of empty rungs in the void between Pantheon and test. Each seat lives at the
// score where your rating reaches it. Rows sit on integer slots: rivals you've
// passed keep slot j, rivals ahead of you sit one slot up (j + 1), and you take
// the slot between. Tier lines sit on half slots and open a small gap so their
// label never collides with a row. Slot -> pixels goes through pxOf(). Once the
// day is done the void eases to a compressed scale so test sits on screen.
//
// The climb escalates with the tier you landed (CLIMB below): a nudge, a steady
// climb, a quick streak, a surge, and for a champion pick the whole moment.
import { GRADE_INFO, type Grade } from './lib/core.ts';
import {
  FLOOR_RATING,
  LANDMARKS,
  MAX_POINTS,
  TOP_RATING,
  ladderRows,
  rankFor,
  ratingFor,
  scoreAt,
  compressedRows,
  voidRungs,
  withPlayers,
  hiddenInVoid,
  type Landmark,
  type PlayerScore,
} from './lib/ladder.ts';
import { VoidField } from './field.ts';
import { dealNames, type Dealt, type Team } from './lib/teams.ts';

export { rankFor, ratingFor };

const LINE_MS = 420;
/** how long the void takes to ease into its compressed scale after the final answer */
const SQUEEZE_MS = 650;

type Fx = 'nudge' | 'steady' | 'streak' | 'surge' | 'moment';

interface ClimbProfile {
  fx: Fx;
  /** total climb time: base + per row passed + per rating point, clamped */
  base: number;
  perRow: number;
  perRating: number;
  min: number;
  max: number;
  /** ms per overtake when there's no backlog (a backlog plays faster) */
  swap: number;
  /** how far (in rows) your row may run ahead of the camera */
  lead: number;
  /** a quiet beat before a champion launch */
  charge: number;
  ease: (t: number) => number;
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
/** a firm launch, steady through the middle, a soft settle */
const steady = (t: number) => 0.5 * (1 - (1 - t) * (1 - t)) + 0.5 * t * t * (3 - 2 * t);
const quick = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
/** slow to start, a rush through the middle, a long soft landing */
const surge = (t: number) => (t < 0.36 ? 0.36 * Math.pow(t / 0.36, 1.7) : 0.36 + 0.64 * (1 - Math.pow(1 - (t - 0.36) / 0.64, 3)));

/** Tunable climb choreography per tier. */
const CLIMB: Record<Exclude<Grade, 'miss'>, ClimbProfile> = {
  plankton: { fx: 'nudge', base: 520, perRow: 110, perRating: 0, min: 620, max: 1000, swap: 320, lead: 1.2, charge: 0, ease: easeOut },
  tooclever: { fx: 'nudge', base: 520, perRow: 110, perRating: 0, min: 620, max: 1000, swap: 320, lead: 1.2, charge: 0, ease: easeOut },
  schooler: { fx: 'steady', base: 620, perRow: 120, perRating: 0, min: 900, max: 1700, swap: 230, lead: 1.6, charge: 0, ease: steady },
  rare: { fx: 'streak', base: 640, perRow: 62, perRating: 0.25, min: 1000, max: 1900, swap: 150, lead: 2.2, charge: 0, ease: quick },
  deepcut: { fx: 'surge', base: 760, perRow: 50, perRating: 0.35, min: 1150, max: 2200, swap: 110, lead: 2.8, charge: 0, ease: surge },
  gem: { fx: 'moment', base: 860, perRow: 46, perRating: 0.42, min: 1400, max: 2400, swap: 100, lead: 3.2, charge: 140, ease: surge },
};

interface Seat {
  s: number;
  rating: number;
  rank: number;
  el: HTMLElement;
  rankEl: HTMLElement | null;
  nameEl: HTMLElement | null;
  tagEl: HTMLElement | null;
  landmark?: Landmark;
  /** a signed-in player's row for the day */
  player?: PlayerScore;
  /** a player high in the void, drawn as an empty rung until the reveal */
  hidden: boolean;
  ghost: boolean;
  /** visually below you (its overtake has played) */
  passed: boolean;
  /** rank label already bumped (+1) for this overtake */
  bumped: boolean;
  depth: number;
}

interface Line {
  y: number; // slot boundary (j + 0.5)
  grades: Grade[];
  el: HTMLElement;
  w: number; // gap weight 0..1 (animated in/out)
  target: number;
  hit: boolean;
}

/** things pinned to a rating between rows: ruler ticks, marker rules */
interface Pin {
  s: number;
  el: HTMLElement;
  mark?: Landmark;
}

export const LINE_GRADES: Grade[] = ['plankton', 'tooclever', 'schooler', 'rare', 'deepcut', 'gem'];

export type WorldMode = 'home' | 'play' | 'results';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function el(tag: string, cls: string, html = ''): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

const escHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface ClimbOpts {
  /** ms before the climb starts (room for the answer to fly into your row) */
  delay?: number;
  /** score and the rank shown on your row (never better than a row still above you) */
  onTick?: (score: number, rank: number) => void;
  onLand?: () => void;
}

export class World {
  readonly root: HTMLElement;
  private shaker: HTMLElement;
  private plane: HTMLElement;
  private rowsEl: HTMLElement;
  private linesEl: HTMLElement;
  private rulerEl: HTMLElement;
  private capsEl: HTMLElement;
  private you: HTMLElement;
  private youRank: HTMLElement;
  private youRating: HTMLElement;
  private youAns: HTMLElement;
  private youStreak: HTMLElement;
  private seats: Seat[] = [];
  private pins: Pin[] = [];
  private lines: Line[] = [];
  private P = 36; // px per slot
  private G = 26; // px gap a tier line opens
  private anchor = 0; // screen y of your row
  private anchorTarget = 0;
  private cam = 0; // px
  private passed = 0; // rows visually below you
  private logical = 0; // rows your score has actually passed
  /** overtakes waiting to play, one at a time, so each one reads */
  private queue: number[] = [];
  private cur: { j: number; t0: number; dur: number } | null = null;
  private score = 0;
  private mode: WorldMode = 'home';
  private raf = 0;
  private last = 0;
  private layoutDirty = true;
  private dirty = new Set<Seat>();
  private climbing: { from: number; to: number; t0: number; dur: number; opts: ClimbOpts; prof: ClimbProfile } | null = null;
  private landPending: ClimbOpts | null = null;
  private prof: ClimbProfile | null = null;
  private youPx = 0;
  private following = false;
  private streak = 0;
  private shownScore = 0;
  private sweepAt = -1;
  private fxTimer = 0;
  private teams: Team[] = [];
  private seed = '';
  private field = new VoidField();
  private pantheonJ = 0;
  /**
   * After the final answer the void eases from its normal scale to the compressed one
   * (lib/ladder.ts compressedVoid): `squeeze` 0 normal, 1 compressed. `knots[k]` is
   * where integer slot k sits on the compressed scale.
   */
  private squeeze = 0;
  private squeezeAnim: { t0: number; dur: number } | null = null;
  private knots: number[] | null = null;
  /** the day's players: applied between climbs (seats are rebuilt, so never mid-animation) */
  private players: PlayerScore[] = [];
  private pendingPlayers: PlayerScore[] | null = null;

  constructor() {
    this.root = el('div', 'world');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.dataset.mode = this.mode;
    this.shaker = el('div', 'shaker');
    this.plane = el('div', 'plane');
    this.rulerEl = el('div', 'ruler');
    this.linesEl = el('div', 'lines');
    this.rowsEl = el('div', 'rows');
    this.you = el(
      'div',
      'you-band',
      `<i class="yb-glow"></i><i class="yb-clip"><i class="yb-sweep"></i></i><i class="yb-burst"></i><div class="row you"><span class="r-rank">#1</span><span class="r-name"><b>You</b><span class="r-ans"></span></span><span class="r-streak"></span><span class="r-rt">1000</span></div>`,
    );
    this.youRank = this.you.querySelector('.r-rank')!;
    this.youRating = this.you.querySelector('.r-rt')!;
    this.youAns = this.you.querySelector('.r-ans')!;
    this.youStreak = this.you.querySelector('.r-streak')!;
    this.capsEl = el('div', 'caps');
    this.plane.append(this.rulerEl, this.linesEl, this.rowsEl, this.you);
    this.shaker.append(this.plane);
    this.root.append(this.field.el, this.shaker, el('div', 'speed', '<i></i>'.repeat(9)), el('div', 'scrim'), el('div', 'ruler-k', 'Rating'), this.capsEl);
    this.build();
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  /** The rows: the ladder, the day's players in it, and the empty rungs of the void. Rebuilt when players change. */
  private buildSeats() {
    for (const st of this.seats) st.el.remove();
    const rows = withPlayers(ladderRows(), this.players);
    const out: { rating: number; rank: number; landmark?: Landmark; player?: PlayerScore; ghost?: boolean }[] = rows.slice();
    for (const r of voidRungs()) out.push({ rating: r, rank: 2, ghost: true });
    // at equal ratings a player sits just below the team (so Pantheon stays the void's floor)
    out.sort((a, b) => a.rating - b.rating || (b.player ? 1 : 0) - (a.player ? 1 : 0));
    const frag = document.createDocumentFragment();
    this.seats = out.map(({ rating, rank, landmark, player, ghost }) => {
      let row: HTMLElement;
      const hidden = !!player && hiddenInVoid(player.score);
      if (ghost) row = el('div', 'row ghost');
      else {
        const cls = landmark ? ` lm lm-${landmark.id}` : player ? ` pl${hidden ? ' pl-hid' : ''}` : '';
        const name = landmark ? landmark.name : player ? player.nick : '';
        const tag = landmark ? landmark.tag : player ? 'player' : '';
        row = el(
          'div',
          `row${cls}`,
          `<span class="r-rank">#${rank}</span><span class="r-name"><span class="r-team">${escHtml(name)}</span><span class="r-tag">${escHtml(tag)}</span></span><span class="r-rt">${Math.round(rating)}</span>${landmark ? `<span class="r-note" aria-hidden="true">${escHtml(landmark.caption)}</span>` : ''}`,
        );
      }
      if (landmark) row.title = landmark.caption;
      frag.appendChild(row);
      return {
        s: player ? player.score : scoreAt(rating),
        rating,
        rank,
        el: row,
        rankEl: row.querySelector<HTMLElement>('.r-rank'),
        nameEl: row.querySelector<HTMLElement>('.r-team'),
        tagEl: row.querySelector<HTMLElement>('.r-tag'),
        landmark,
        player,
        hidden,
        ghost: !!ghost,
        passed: false,
        bumped: false,
        depth: -1,
      };
    });
    this.pantheonJ = this.seats.findIndex((st) => st.landmark?.id === 'pantheon');
    this.rowsEl.prepend(frag);
  }

  private build() {
    const pantheon = ladderRows()[1].rating;
    this.buildSeats();
    this.rowsEl.appendChild(el('div', 'summit', '<span>Top of the ladder</span>'));
    // the void gets one quiet line of its own
    const voidNote = el('div', 'void-note', '<span>Nobody has been up here legitimately.</span>');
    this.rowsEl.appendChild(voidNote);
    this.pins.push({ s: scoreAt((pantheon + TOP_RATING) / 2), el: voidNote });
    // rating ruler: a tick every 50, a label every 100 (every 250 in the void)
    const rf = document.createDocumentFragment();
    for (let r = Math.ceil(FLOOR_RATING / 50) * 50; r <= TOP_RATING; r += 50) {
      const inVoid = r > pantheon;
      const major = inVoid ? r % 250 === 0 : r % 100 === 0;
      // compressed, the void keeps a tick every 100 and a label every 500
      const thin = inVoid && r < TOP_RATING ? (r % 100 ? ' v-thin' : major && r % 500 ? ' v-nolabel' : '') : '';
      const t = el('div', `tick${major ? ' major' : ''}${thin}`, major ? `<span>${r}</span>` : '');
      rf.appendChild(t);
      this.pins.push({ s: scoreAt(r), el: t });
    }
    // landmarks get a coloured tick on the ruler; marks get a rule across the ladder
    for (const l of LANDMARKS) {
      const t = el('div', `tick lm lm-${l.id}`);
      rf.appendChild(t);
      this.pins.push({ s: scoreAt(l.rating), el: t });
      if (l.kind === 'mark') {
        const m = el('div', `mark lm-${l.id}`, `<span class="mk-l"><span>${escHtml(l.name)}<i>${l.rating}</i></span></span><span class="mk-note" aria-hidden="true">${escHtml(l.caption)}</span>`);
        this.rowsEl.appendChild(m);
        this.pins.push({ s: scoreAt(l.rating), el: m, mark: l });
      }
    }
    this.rulerEl.appendChild(rf);
    this.deal();
  }

  /** Real team names for the rival rows (call once the list has loaded). */
  setTeams(teams: Team[]) {
    this.teams = teams;
    this.deal();
  }

  /** Reshuffle which teams sit where: same seed, same ladder. */
  setSeed(seed: string) {
    if (seed === this.seed) return;
    this.seed = seed;
    this.deal();
  }

  private names: Map<number, Dealt> | null = null;

  /** Team names by rank, dealt over the ladder without players, so players arriving never reshuffle the teams. */
  private deal(fresh = true) {
    if (fresh || !this.names) {
      const ranks = ladderRows()
        .filter((r) => !r.landmark)
        .map((r) => r.rank);
      const names = dealNames(ranks, this.teams, this.seed || 'battallion', LANDMARKS.map((l) => l.name));
      this.names = new Map(ranks.map((r, i) => [r, names[i]]));
    }
    for (const st of this.seats) {
      if (st.ghost || st.landmark || st.player) continue;
      const d = this.names.get(st.rank);
      st.nameEl!.textContent = d?.name ?? '';
      st.tagEl!.textContent = d?.tag ?? '';
    }
  }

  // ---------- players ----------

  /** The day's signed-in players (your own row excluded by the caller). Applied once nothing is moving. */
  setPlayers(players: PlayerScore[]) {
    const same = (a: PlayerScore[]) => a.length === players.length && a.every((p, i) => p.nick === players[i].nick && p.score === players[i].score);
    if (same(this.pendingPlayers ?? this.players)) return;
    this.pendingPlayers = players.slice();
    this.kick();
  }

  /** Players high in the void show once the day's last prompt is done (and hide again for a fresh day). */
  setReveal(on: boolean) {
    this.root.classList.toggle('pl-reveal', on);
  }

  private get canRebuild() {
    return !this.climbing && !this.landPending && !this.cur && !this.queue.length && !this.squeezeAnim;
  }

  private applyPlayers() {
    this.players = this.pendingPlayers!;
    this.pendingPlayers = null;
    const compressed = !!this.knots;
    const g = this.you.dataset.g;
    const landed = this.you.classList.contains('landed');
    this.buildSeats();
    this.deal(false);
    // tier lines sit between seats: put them back between the right ones
    for (const l of this.lines) {
      if (this.linesBefore !== null) l.y = this.countPassed(this.linesBefore + GRADE_INFO[l.grades[0]].points) - 0.5;
    }
    this.setScore(this.score);
    if (g) this.you.dataset.g = g;
    if (landed) this.you.classList.add('landed');
    if (compressed) this.compressVoid(false);
  }

  // ---------- geometry ----------

  /** score -> continuous slot boundary coordinate (seat j sits at boundary j + 0.5) */
  private boundary(score: number): number {
    const S = this.seats;
    if (score <= S[0].s) return 0.5 + (score - S[0].s) / (S[1].s - S[0].s);
    for (let j = 0; j < S.length - 1; j++) {
      if (score < S[j + 1].s) return j + 0.5 + (score - S[j].s) / (S[j + 1].s - S[j].s);
    }
    return S.length - 0.5 + (score - S[S.length - 1].s) / 4;
  }

  private countPassed(score: number): number {
    let n = 0;
    while (n < this.seats.length && this.seats[n].s <= score + 1e-9) n++;
    return n;
  }

  private pxOf(y: number): number {
    let px = (this.squeeze && this.knots ? y + this.squeeze * (this.warp(y) - y) : y) * this.P;
    for (const l of this.lines) px += this.G * l.w * clamp(y - l.y + 0.5, 0, 1);
    return px;
  }

  /** slot -> slot on the compressed scale */
  private warp(y: number): number {
    const K = this.knots!;
    const N = K.length - 1;
    if (y <= 0) return y;
    if (y >= N) return K[N] + (y - N);
    const k = Math.floor(y);
    return K[k] + (K[k + 1] - K[k]) * (y - k);
  }

  private resize() {
    const H = window.innerHeight;
    const W = window.innerWidth;
    this.P = Math.round(clamp(H / 25, 30, 40));
    this.G = Math.round(this.P * 0.78);
    this.root.style.setProperty('--P', `${this.P}px`);
    document.documentElement.style.setProperty('--P', `${this.P}px`);
    this.root.style.setProperty('--G', `${this.G}px`);
    this.root.classList.toggle('wide', W >= 900);
    this.anchorTarget = this.anchorFor(H);
    this.anchor = this.anchorTarget;
    document.documentElement.style.setProperty('--anchor', `${this.anchorFor(H, 'play')}px`);
    this.layoutDirty = true;
    this.cam = this.pxOf(this.youY(performance.now()));
    this.frame(performance.now());
  }

  private anchorFor(H: number, mode = this.mode): number {
    if (mode === 'results') return Math.round(H * 0.42);
    return Math.round(Math.min(H * 0.7, H - 150));
  }

  setMode(mode: WorldMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.root.dataset.mode = mode;
    this.anchorTarget = this.anchorFor(window.innerHeight);
    if (reduced()) this.anchor = this.anchorTarget;
    if (mode !== 'play') this.clearCaps();
    this.kick();
  }

  // ---------- state ----------

  /** Jump to a score with no climb (resume, new session). */
  setScore(score: number) {
    this.climbing = null;
    this.landPending = null;
    this.score = this.shownScore = score;
    this.passed = this.logical = this.countPassed(score);
    this.queue = [];
    this.cur = null;
    this.seats.forEach((st, j) => {
      st.passed = j < this.passed;
      st.bumped = st.passed;
      if (st.rankEl) st.rankEl.textContent = `#${st.passed ? st.rank + 1 : st.rank}`;
      st.el.classList.remove('passing');
    });
    for (const p of this.pins) if (p.mark) p.el.classList.toggle('hit', p.s <= score + 1e-9);
    this.you.classList.remove('rising', 'slip', 'landed');
    this.you.removeAttribute('data-g');
    this.uncompress();
    this.endFx(true);
    this.paintYou(score);
    this.layoutDirty = true;
    this.following = false;
    this.cam = this.pxOf(this.passed);
    this.frame(performance.now());
  }

  setAnswer(text: string) {
    this.youAns.textContent = text ? `“${text}”` : '';
    this.you.classList.toggle('has-ans', !!text);
  }

  // ---------- the compressed void ----------

  /**
   * The day is done: ease the void from its normal scale to the compressed one, so test
   * sits on screen above you. Animated, or instant (resume, results, reduced motion).
   * Returns how far (px) test's row, blurb and the summit label reach above your row once compressed, or
   * null when there is no test above you to show.
   */
  compressVoid(animate: boolean): number | null {
    const T = this.seats.length - 1;
    if (this.passed > T || this.climbing || this.landPending) return null;
    if (!this.knots) {
      // slot k holds seat k below you, you at m, seat k - 1 above you. Gaps between
      // void seats take their height on the compressed scale; your own slot keeps a row.
      const m = this.passed;
      const pj = this.pantheonJ;
      const rows = this.seats.map((st, j) => (j >= pj ? compressedRows(st.rating) : 0));
      // players up here keep at least a row between them and the row below (everything above moves up)
      let lastRow = 0;
      let shift = 0;
      for (let j = pj + 1; j <= T; j++) {
        rows[j] += shift;
        if (this.seats[j].ghost) continue;
        if (rows[j] < lastRow + 1) {
          shift += lastRow + 1 - rows[j];
          rows[j] = lastRow + 1;
        }
        lastRow = rows[j];
      }
      const gap = (i: number) => (i >= pj && i < T ? rows[i + 1] - rows[i] : 1);
      const K = [0];
      for (let k = 0; k <= T; k++) {
        const w = k < m - 1 ? gap(k) : k === m - 1 ? 1 : k === m ? (m >= 1 ? gap(m - 1) : 1) : gap(k - 1);
        K.push(K[k] + w);
      }
      this.knots = K;
      // tier lines still above you have nothing left to say
      const anim = animate && !reduced();
      for (const l of this.lines) {
        if (l.target && l.y > this.passed) {
          l.target = 0;
          if (!anim) l.w = 0;
          l.el.classList.add('out');
        }
      }
      if (anim) this.squeezeAnim = { t0: performance.now(), dur: SQUEEZE_MS };
      else this.setSqueeze(1);
      this.root.classList.add('compressed');
      this.layoutDirty = true;
      this.kick();
    }
    const K = this.knots;
    return this.P * (K[T + 1] - K[this.passed] + 1.1) + 16;
  }

  private setSqueeze(f: number) {
    this.squeeze = f;
    this.root.style.setProperty('--squeeze', f.toFixed(3));
    this.layoutDirty = true;
  }

  private uncompress() {
    if (!this.knots && !this.squeeze) return;
    this.knots = null;
    this.squeezeAnim = null;
    this.setSqueeze(0);
    this.root.classList.remove('compressed');
  }

  /** Screen rect of your answer label (for the launch animation). */
  answerRect(): DOMRect {
    return this.youAns.getBoundingClientRect();
  }

  /** Tier lines for a round starting at `before`; null clears them. */
  private linesBefore: number | null = null;

  setLines(before: number | null) {
    if (before !== null) this.linesBefore = before;
    const anim = !reduced();
    for (const l of this.lines) {
      l.target = 0;
      l.el.classList.add('out');
    }
    if (before !== null) {
      const groups = new Map<number, Grade[]>();
      for (const g of LINE_GRADES) {
        const T = before + GRADE_INFO[g].points;
        const j = this.countPassed(T) - 1;
        const y = j + 0.5;
        groups.set(y, [...(groups.get(y) ?? []), g]);
      }
      for (const [y, grades] of groups) {
        const main = grades.find((g) => g !== 'tooclever') ?? grades[0];
        const label = grades
          .map((g) => `<span class="ln-n g-${g}">${GRADE_INFO[g].name}<i>+${GRADE_INFO[g].points}</i></span>`)
          .join('');
        const e = el('div', `line g-${main}${grades.length === 1 && main === 'tooclever' ? ' alt' : ''}`, `<span class="ln-l">${label}</span>`);
        e.dataset.grades = grades.join(' ');
        this.linesEl.appendChild(e);
        this.lines.push({ y, grades, el: e, w: anim ? 0 : 1, target: 1, hit: false });
      }
    }
    if (!anim) this.lines = this.lines.filter((l) => (l.target === 0 ? (l.el.remove(), false) : true));
    this.layoutDirty = true;
    this.kick();
  }

  /** 0 at a fresh start, 1 at #1: where a score sits on the ladder (for the results chart) */
  ladderPos(score: number): number {
    const a = this.boundary(0);
    const b = this.boundary(MAX_POINTS);
    return (this.boundary(score) - a) / (b - a);
  }

  // ---------- captions ----------

  private caption(l: Landmark) {
    if (this.mode !== 'play') return;
    const c = el(
      'div',
      `cap lm-${l.id}`,
      `<b>${escHtml(l.name)}</b><span class="cap-rt">${l.rating}</span><span class="cap-t">${escHtml(l.id === 'test' ? `Tied. ${l.caption} You did it legit.` : l.caption)}</span>`,
    );
    this.capsEl.prepend(c);
    const caps = [...this.capsEl.children] as HTMLElement[];
    caps.slice(2).forEach((x) => x.remove());
    const hold = l.id === 'test' ? 3400 : 2600;
    window.setTimeout(() => c.classList.add('out'), hold);
    window.setTimeout(() => c.remove(), hold + 400);
  }

  private clearCaps() {
    this.capsEl.textContent = '';
  }

  // ---------- climb ----------

  get busy() {
    return this.climbing !== null || this.landPending !== null;
  }

  climb(from: number, to: number, grade: Grade, opts: ClimbOpts) {
    this.setScore(from);
    this.you.dataset.g = grade;
    if (reduced()) {
      const crossed = this.crossed(from, to);
      this.setScore(to);
      this.you.dataset.g = grade;
      crossed.slice(-2).forEach((l) => this.caption(l));
      this.land(grade, opts);
      return;
    }
    if (to <= from || grade === 'miss') {
      // a miss: hold the spot, a small slip
      this.you.classList.add('slip');
      this.prof = null;
      this.climbing = { from, to: from, t0: performance.now() + (opts.delay ?? 120), dur: 420, opts, prof: CLIMB.plankton };
      this.kick();
      return;
    }
    const prof = CLIMB[grade];
    const rows = this.countPassed(to) - this.countPassed(from);
    const dR = ratingFor(to) - ratingFor(from);
    const dur = clamp(prof.base + rows * prof.perRow + dR * prof.perRating, prof.min, prof.max);
    this.prof = prof;
    this.streak = 0;
    this.youStreak.textContent = '';
    this.you.classList.add('rising');
    window.clearTimeout(this.fxTimer);
    this.root.dataset.fx = prof.fx;
    this.root.classList.remove('fx-land');
    const start = performance.now() + (opts.delay ?? 140);
    if (prof.charge) {
      // the beat before: your row gathers light, every landmark on screen glints
      this.root.classList.add('fx-charge');
      window.setTimeout(() => {
        this.root.classList.remove('fx-charge');
        this.root.classList.add('fx-go');
      }, start - performance.now() + prof.charge);
    }
    this.sweepAt = prof.fx === 'moment' ? start + prof.charge + dur * 0.52 : -1;
    this.climbing = { from, to, t0: start + prof.charge, dur, opts, prof };
    this.kick();
  }

  /** landmarks strictly above `from` and at or below `to` */
  private crossed(from: number, to: number): Landmark[] {
    return LANDMARKS.filter((l) => {
      const s = scoreAt(l.rating);
      return s > from + 1e-9 && s <= to + 1e-9;
    }).sort((a, b) => a.rating - b.rating);
  }

  /** Land immediately (skip). */
  finish() {
    const c = this.climbing;
    const p = this.landPending;
    if (!c && !p) return;
    const opts = c?.opts ?? p!;
    const g = (this.you.dataset.g ?? 'miss') as Grade;
    const to = c ? c.to : this.score;
    const missed = this.crossed(this.shownScore, to);
    this.setScore(to);
    this.you.dataset.g = g;
    missed.slice(-1).forEach((l) => this.caption(l));
    this.lines.forEach((l) => {
      if (l.target && !l.hit && this.passed - 0.5 >= l.y) this.hitLine(l, false);
    });
    this.land(g, opts, true);
  }

  private land(g: Grade, opts: ClimbOpts, quiet = false) {
    this.climbing = null;
    this.landPending = null;
    this.you.classList.remove('rising');
    this.you.classList.add('landed');
    if (g !== 'miss') {
      // the line you settled on stays lit
      for (const l of this.lines) {
        if (l.target && l.grades.includes(g)) {
          l.el.classList.add('land');
          l.el.querySelectorAll('.ln-n').forEach((n) => n.classList.toggle('other', !n.classList.contains(`g-${g}`)));
        }
        if (l.target && !l.hit && this.passed - 0.5 >= l.y) this.hitLine(l, false);
      }
    }
    const prof = this.prof;
    if (prof && !quiet && !reduced()) {
      this.root.classList.remove('fx-go', 'fx-charge');
      this.root.classList.add('fx-land');
      if (prof.fx === 'moment') this.shake();
      this.fxTimer = window.setTimeout(() => this.endFx(), prof.fx === 'moment' ? 1300 : 800);
    } else this.endFx();
    this.paintYou(this.score);
    this.shownScore = this.score;
    opts.onTick?.(this.score, rankFor(this.score));
    opts.onLand?.();
    this.kick();
  }

  private endFx(hard = false) {
    window.clearTimeout(this.fxTimer);
    this.root.classList.remove('fx-charge', 'fx-go', 'fx-land', 'moving');
    delete this.root.dataset.fx;
    this.sweepAt = -1;
    if (hard) {
      this.streak = 0;
      this.youStreak.textContent = '';
      this.capsEl.textContent = '';
    }
  }

  private shake() {
    this.shaker.animate(
      [
        { transform: 'translate3d(0,0,0)' },
        { transform: 'translate3d(-3px,1px,0)', offset: 0.18 },
        { transform: 'translate3d(2px,-1px,0)', offset: 0.42 },
        { transform: 'translate3d(-1px,0,0)', offset: 0.7 },
        { transform: 'translate3d(0,0,0)' },
      ],
      { duration: 340, easing: 'ease-out' },
    );
  }

  private sweep() {
    const s = this.you.querySelector<HTMLElement>('.yb-sweep')!;
    s.animate(
      [
        { transform: 'translate3d(-40%,0,0)', opacity: 0 },
        { opacity: 1, offset: 0.3 },
        { transform: 'translate3d(140%,0,0)', opacity: 0 },
      ],
      { duration: 720, easing: 'cubic-bezier(.3,0,.3,1)' },
    );
  }

  private hitLine(l: Line, flash: boolean) {
    l.hit = true;
    l.el.classList.add('hit');
    if (flash) {
      l.el.classList.remove('flash');
      void l.el.offsetWidth;
      l.el.classList.add('flash');
    }
  }

  private paintYou(score: number, rank = rankFor(score)) {
    const r = `#${rank}`;
    if (this.youRank.textContent !== r) this.youRank.textContent = r;
    const rt = String(ratingFor(score));
    if (this.youRating.textContent !== rt) this.youRating.textContent = rt;
  }

  private bumpStreak() {
    this.streak++;
    const fx = this.prof?.fx;
    if (fx !== 'streak' && fx !== 'surge' && fx !== 'moment') return;
    if (this.streak < 2) return;
    this.youStreak.textContent = `↑${this.streak}`;
    this.youStreak.animate([{ transform: 'scale(1.25)', opacity: 1 }, { transform: 'scale(1)', opacity: 1 }], { duration: 160, easing: 'ease-out' });
  }

  private pinPassed = -1;

  /** Ticks and marks sit between the rows that straddle them, wherever those rows are now. */
  private paintPins() {
    const S = this.seats;
    const m = this.passed;
    this.pinPassed = m;
    const slot = (j: number) => (j < m ? j : j + 1);
    for (const t of this.pins) {
      let y: number;
      if (t.s < S[0].s) y = slot(0) + (t.s - S[0].s) / (S[1].s - S[0].s);
      else if (t.s >= S[S.length - 1].s) y = slot(S.length - 1) + (t.s - S[S.length - 1].s) / 4;
      else {
        let j = 0;
        while (t.s >= S[j + 1].s) j++;
        y = slot(j) + ((t.s - S[j].s) / (S[j + 1].s - S[j].s)) * (slot(j + 1) - slot(j));
        // marker rules sit on the boundary between rows, on your side of it once crossed
        if (t.mark) y = slot(j + 1) - slot(j) === 2 ? (t.s <= this.shownScore + 1e-9 ? slot(j) + 0.5 : slot(j + 1) - 0.5) : slot(j) + 0.5;
      }
      t.el.style.transform = `translate3d(0, ${(-this.pxOf(y)).toFixed(1)}px, 0)`;
    }
  }

  // ---------- frame loop ----------

  private kick() {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private loop(now: number) {
    this.raf = 0;
    if (this.pendingPlayers && this.canRebuild) this.applyPlayers();
    const active = this.frame(now);
    if (active || (this.pendingPlayers && this.canRebuild)) this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private swapProgress(now: number): number {
    return this.cur ? easeInOut(clamp((now - this.cur.t0) / this.cur.dur, 0, 1)) : 0;
  }

  private youY(now: number): number {
    return this.passed + this.swapProgress(now);
  }

  private startSwap(now: number) {
    const j = this.queue.shift()!;
    const base = this.prof?.swap ?? 240;
    // a backlog plays faster so the row never falls far behind the score
    const dur = clamp(base / (1 + 0.9 * this.queue.length), 34, base);
    this.cur = { j, t0: now, dur };
    this.seats[j].el.classList.add('passing');
  }

  /** One frame. Returns true while anything is still moving. */
  private frame(now: number): boolean {
    const dt = Math.min(64, Math.max(0, now - this.last));
    this.last = now;
    let active = false;

    // climb: drive the score, fire overtakes
    const c = this.climbing;
    if (c) {
      active = true;
      const k = clamp((now - c.t0) / c.dur, 0, 1);
      if (c.to > c.from) {
        this.score = c.from + (c.to - c.from) * c.prof.ease(k);
        if (k >= 1) this.score = c.to;
        while (this.logical < this.seats.length && this.seats[this.logical].s <= this.score + 1e-9) {
          this.seats[this.logical].bumped = false;
          this.queue.push(this.logical++);
        }
      }
      if (k >= 1) {
        this.climbing = null;
        this.landPending = c.opts;
      }
    }
    if (this.sweepAt > 0 && now >= this.sweepAt) {
      this.sweepAt = -1;
      this.sweep();
    }

    // overtakes: one row at a time slides down past you
    if (!this.cur && this.queue.length) this.startSwap(now);
    while (this.cur) {
      const st = this.seats[this.cur.j];
      const p = (now - this.cur.t0) / this.cur.dur;
      this.dirty.add(st);
      if (p >= 0.5 && !st.bumped) {
        st.bumped = true;
        if (st.rankEl) st.rankEl.textContent = `#${st.rank + 1}`;
        if (!st.ghost && !(st.hidden && !this.root.classList.contains('pl-reveal'))) this.bumpStreak();
        if (st.landmark) {
          this.caption(st.landmark);
          st.el.classList.add('lm-hit');
        }
      }
      if (p < 1) break;
      st.passed = true;
      st.el.classList.remove('passing');
      this.passed++;
      this.cur = null;
      if (this.queue.length) this.startSwap(now);
    }
    const swapping = !!this.cur || this.queue.length > 0;
    if (swapping) active = true;
    const fast = swapping && !!this.cur && this.cur.dur < 90;
    if (fast !== this.root.classList.contains('moving')) this.root.classList.toggle('moving', fast);

    // what your row and the HUD show: a row still above you keeps its place
    // (and its rating stays above yours) until it has actually crossed you
    const opts = c?.opts ?? this.landPending;
    if (opts) {
      let shown = this.score;
      const pc = this.cur ? (now - this.cur.t0) / this.cur.dur : 1;
      if (this.cur && pc < 0.5) shown = Math.min(shown, this.seats[this.cur.j].s - 0.01);
      else if (this.queue.length) shown = Math.min(shown, this.seats[this.queue[0]].s - 0.01);
      // marker rules (cambc start) fire as your rating crosses them
      for (const p of this.pins) {
        if (p.mark && p.s > this.shownScore + 1e-9 && p.s <= shown + 1e-9) {
          p.el.classList.add('hit');
          this.caption(p.mark);
        }
      }
      this.shownScore = Math.max(this.shownScore, shown);
      this.paintYou(shown);
      opts.onTick?.(shown, rankFor(shown));
    }

    // line gaps opening / closing
    for (const l of this.lines) {
      if (l.w !== l.target) {
        active = true;
        this.layoutDirty = true;
        const step = dt / LINE_MS;
        l.w = l.target > l.w ? Math.min(l.target, l.w + step) : Math.max(l.target, l.w - step);
      }
    }
    const gone = this.lines.filter((l) => l.target === 0 && l.w === 0);
    if (gone.length) {
      gone.forEach((l) => l.el.remove());
      this.lines = this.lines.filter((l) => !gone.includes(l));
      this.layoutDirty = true;
    }

    // the void easing into its compressed scale
    const sa = this.squeezeAnim;
    if (sa) {
      active = true;
      const k = clamp((now - sa.t0) / sa.dur, 0, 1);
      this.setSqueeze(easeInOut(k));
      if (k >= 1) this.squeezeAnim = null;
    }

    // your row, the camera and the anchor
    const yY = this.youY(now);
    this.youPx = this.pxOf(yY);
    const target = this.youPx;
    const moving = !!c || !!this.landPending || swapping;
    if (moving) this.following = true;
    if (reduced() || !this.following) this.cam = target;
    else {
      // your row leads; the camera follows a beat behind and settles after you land
      const lead = (this.prof?.lead ?? 1.6) * this.P;
      this.cam += (target - this.cam) * (1 - Math.exp(-dt / 170));
      this.cam = clamp(this.cam, target - lead, target + lead);
      if (Math.abs(target - this.cam) > 0.5) active = true;
      else {
        this.cam = target;
        if (!moving) this.following = false;
      }
    }
    if (this.anchor !== this.anchorTarget) {
      this.anchor += (this.anchorTarget - this.anchor) * (1 - Math.exp(-dt / 120));
      if (Math.abs(this.anchor - this.anchorTarget) < 0.5) this.anchor = this.anchorTarget;
      else active = true;
    }

    // paint
    this.plane.style.transform = `translate3d(0, ${(this.anchor + this.cam).toFixed(1)}px, 0)`;
    this.capsEl.style.transform = `translate3d(0, ${(this.anchor + this.P / 2 + 10).toFixed(1)}px, 0)`;
    this.you.style.transform = `translate3d(0, ${(-this.youPx).toFixed(1)}px, 0)`;
    const all = this.layoutDirty;
    const paintSeat = (st: Seat, j: number) => {
      let y = st.passed ? j : j + 1;
      if (this.cur && this.cur.j === j) y = j + 1 - this.swapProgress(now);
      st.el.style.transform = `translate3d(0, ${(-this.pxOf(y)).toFixed(1)}px, 0)`;
    };
    if (all) {
      this.seats.forEach(paintSeat);
      const top = this.rowsEl.querySelector<HTMLElement>('.summit')!;
      top.style.transform = `translate3d(0, ${(-this.pxOf(this.seats.length + 1.1)).toFixed(1)}px, 0)`;
      for (const l of this.lines) l.el.style.transform = `translate3d(0, ${(-this.pxOf(l.y)).toFixed(1)}px, 0)`;
      this.paintPins();
      this.layoutDirty = false;
      this.dirty.clear();
    } else {
      for (const st of this.dirty) paintSeat(st, this.seats.indexOf(st));
      this.dirty.clear();
      if (this.pinPassed !== this.passed) this.paintPins();
    }

    // the void above Pantheon gets its telemetry field, wherever it sits on screen
    const pj = this.pantheonJ;
    const pSlot = this.seats[pj].passed ? pj : this.cur?.j === pj ? pj + 1 - this.swapProgress(now) : pj + 1;
    this.field.update({
      edge: this.anchor + this.cam - this.pxOf(pSlot) - this.P / 2,
      off: this.anchor + this.cam,
      inVoid: clamp(yY - pSlot, 0, 1),
      P: this.P,
    });

    // rows around you are lit, the rest of the ladder recedes (three steps)
    for (let j = 0; j < this.seats.length; j++) {
      const st = this.seats[j];
      const d = this.squeeze ? Math.abs(this.pxOf(st.passed ? j : j + 1) - this.youPx) / this.P : Math.abs((st.passed ? j : j + 1) - yY);
      const depth = d <= 3.2 ? 0 : d <= 8 ? 1 : 2;
      if (depth !== st.depth) {
        st.el.classList.toggle('near', depth === 0);
        st.el.classList.toggle('mid', depth === 1);
        st.depth = depth;
      }
    }

    // lines light up as your row crosses them
    for (const l of this.lines) {
      if (l.target && !l.hit && (this.climbing || this.landPending) && yY >= l.y) this.hitLine(l, true);
    }

    // land once the last overtake has settled
    if (this.landPending && !this.cur && !this.queue.length) {
      const opts = this.landPending;
      this.land((this.you.dataset.g ?? 'miss') as Grade, opts);
    } else if (this.landPending) active = true;
    return active;
  }
}
