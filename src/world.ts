// The ladder world: one continuous, simulated season leaderboard that sits behind
// every screen. You are a highlighted row in it. Each round's answer climbs you
// up the list: rows you overtake swap down past you, tier lines open as section
// breaks in the table and light up as you cross them, and your place carries over
// from round to round, so a day is one climb that ends at #1 on a perfect run.
//
// Geometry. Rivals ("seats") are ordered by score. Seat k is placed at the
// lowest score that holds rank k (the same curve as rankFor), sampled at least
// GAP points apart, so the list reads #1, #2, #3 near the summit and skips ranks
// further down. Rows sit on integer slots: rivals you've passed keep slot j,
// rivals ahead of you sit one slot up (j + 1), and you take the slot between.
// Tier lines sit on half slots and open a small gap so their label never
// collides with a row. Slot -> pixels goes through pxOf(), which adds those gaps.
import { GRADE_INFO, MAX_SCORE, hashStr, mulberry32, type Grade } from './lib/core.ts';

export const ratingFor = (score: number) => Math.round(1200 + 2 * score);
/** Simulated rank: 0 pts -> #1001, a perfect 700 -> #1. */
export const rankFor = (score: number) =>
  1 + Math.max(0, Math.ceil(1000 * Math.pow(Math.max(0, 1 - score / MAX_SCORE), 2) - 1e-9));

const GAP = 6; // min points between sampled rival rows
const FLOOR = -110; // rivals continue below a fresh start
const SWAP_MS = 240;
const LINE_MS = 420;

const ADJ = [
  'quiet', 'rapid', 'lazy', 'tiny', 'iron', 'paper', 'glass', 'neon', 'hollow', 'lucky', 'sleepy', 'rogue',
  'silent', 'mellow', 'odd', 'brisk', 'amber', 'cobalt', 'velvet', 'dusty', 'fuzzy', 'pocket', 'stray', 'sunny',
  'minty', 'salty', 'frosty', 'soft', 'loud', 'crisp', 'humble', 'jolly', 'nimble', 'polar', 'rusty', 'spicy',
];
const NOUN = [
  'otter', 'gecko', 'badger', 'raven', 'comet', 'walrus', 'lemur', 'newt', 'moth', 'yak', 'heron', 'koala',
  'quokka', 'tapir', 'marmot', 'kestrel', 'puffin', 'ibis', 'axolotl', 'bison', 'lynx', 'okapi', 'pangolin',
  'wombat', 'teapot', 'pretzel', 'noodle', 'waffle', 'cactus', 'acorn', 'kumquat', 'mango', 'toaster', 'kettle',
];

function handleFor(rank: number): string {
  const r = mulberry32(hashStr(`battallion:seat:${rank}`));
  const a = ADJ[Math.floor(r() * ADJ.length)];
  const b = NOUN[Math.floor(r() * NOUN.length)];
  const n = 1 + Math.floor(r() * 98);
  switch (Math.floor(r() * 8)) {
    case 0: return `${a}_${b}`;
    case 1: return `${a}${b[0].toUpperCase()}${b.slice(1)}`;
    case 2: return `${b}${n}`;
    case 3: return `${a}-${b}s`;
    case 4: return `team ${b}`;
    case 5: return `${b}_${n}`;
    case 6: return `${a}${b}`;
    default: return `the ${a} ${b}s`;
  }
}

interface Seat {
  s: number;
  rank: number;
  el: HTMLElement;
  rankEl: HTMLElement;
  /** visually below you (its overtake has played) */
  passed: boolean;
  /** rank label already bumped (+1) for this overtake */
  bumped: boolean;
  near: boolean;
}

interface Line {
  y: number; // slot boundary (j + 0.5)
  grades: Grade[];
  el: HTMLElement;
  w: number; // gap weight 0..1 (animated in/out)
  target: number;
  hit: boolean;
}

export const LINE_GRADES: Grade[] = ['plankton', 'tooclever', 'schooler', 'rare', 'deepcut', 'gem'];

export type WorldMode = 'home' | 'play' | 'results';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
/** climb: a firm launch, steady through the middle, a soft settle */
const climbEase = (t: number) => 0.5 * (1 - (1 - t) * (1 - t)) + 0.5 * t * t * (3 - 2 * t);

function el(tag: string, cls: string, html = ''): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

export interface ClimbOpts {
  /** ms before the climb starts (room for the answer to fly into your row) */
  delay?: number;
  /** score and the rank shown on your row (never better than a row still above you) */
  onTick?: (score: number, rank: number) => void;
  onLand?: () => void;
}

export class World {
  readonly root: HTMLElement;
  private plane: HTMLElement;
  private rowsEl: HTMLElement;
  private linesEl: HTMLElement;
  private rulerEl: HTMLElement;
  private you: HTMLElement;
  private youRank: HTMLElement;
  private youRating: HTMLElement;
  private youAns: HTMLElement;
  private seats: Seat[] = [];
  private ticks: { s: number; el: HTMLElement }[] = [];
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
  private climbing: { from: number; to: number; t0: number; dur: number; opts: ClimbOpts } | null = null;
  private landPending: ClimbOpts | null = null;
  private youPx = 0;
  private following = false;

  constructor() {
    this.root = el('div', 'world');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.dataset.mode = this.mode;
    this.plane = el('div', 'plane');
    this.rulerEl = el('div', 'ruler');
    this.linesEl = el('div', 'lines');
    this.rowsEl = el('div', 'rows');
    this.you = el(
      'div',
      'you-band',
      `<div class="row you"><span class="r-rank">#1001</span><span class="r-name"><b>You</b><span class="r-ans"></span></span><span class="r-rt">1200</span></div>`,
    );
    this.youRank = this.you.querySelector('.r-rank')!;
    this.youRating = this.you.querySelector('.r-rt')!;
    this.youAns = this.you.querySelector('.r-ans')!;
    this.plane.append(this.rulerEl, this.linesEl, this.rowsEl, this.you);
    this.root.append(this.plane, el('div', 'scrim'), el('div', 'ruler-k', 'Rating'));
    this.build();
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  private build() {
    const out: { s: number; rank: number }[] = [];
    let k = 1;
    for (;;) {
      const s = MAX_SCORE * (1 - Math.sqrt((k - 1) / 1000));
      if (s < FLOOR) break;
      out.push({ s, rank: k });
      k = Math.max(k + 1, rankFor(s - GAP));
    }
    out.reverse();
    const frag = document.createDocumentFragment();
    this.seats = out.map(({ s, rank }) => {
      const row = el(
        'div',
        'row',
        `<span class="r-rank">#${rank}</span><span class="r-name">${handleFor(rank)}</span><span class="r-rt">${Math.floor(1200 + 2 * s)}</span>`,
      );
      frag.appendChild(row);
      return { s, rank, el: row, rankEl: row.firstElementChild as HTMLElement, passed: false, bumped: false, near: false };
    });
    this.rowsEl.appendChild(frag);
    this.rowsEl.appendChild(el('div', 'summit', '<span>Top of the ladder</span>'));
    // rating ruler: a tick every 10 points, a label every 50 (= 100 rating)
    const rf = document.createDocumentFragment();
    for (let s = Math.ceil(FLOOR / 10) * 10; s <= MAX_SCORE; s += 10) {
      const major = s % 50 === 0;
      const t = el('div', `tick${major ? ' major' : ''}`, major ? `<span>${ratingFor(s)}</span>` : '');
      rf.appendChild(t);
      this.ticks.push({ s, el: t });
    }
    this.rulerEl.appendChild(rf);
  }

  // ---------- geometry ----------

  /** score -> continuous slot boundary coordinate (seat j sits at boundary j + 0.5) */
  private boundary(score: number): number {
    const S = this.seats;
    if (score <= S[0].s) return 0.5 + (score - S[0].s) / GAP;
    for (let j = 0; j < S.length - 1; j++) {
      if (score < S[j + 1].s) return j + 0.5 + (score - S[j].s) / (S[j + 1].s - S[j].s);
    }
    return S.length - 0.5 + (score - S[S.length - 1].s) / 20;
  }

  private countPassed(score: number): number {
    let n = 0;
    while (n < this.seats.length && this.seats[n].s <= score + 1e-9) n++;
    return n;
  }

  private pxOf(y: number): number {
    let px = y * this.P;
    for (const l of this.lines) px += this.G * l.w * clamp(y - l.y + 0.5, 0, 1);
    return px;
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
    this.kick();
  }

  // ---------- state ----------

  /** Jump to a score with no climb (resume, new session). */
  setScore(score: number) {
    this.climbing = null;
    this.landPending = null;
    this.score = score;
    this.passed = this.logical = this.countPassed(score);
    this.queue = [];
    this.cur = null;
    this.seats.forEach((st, j) => {
      st.passed = j < this.passed;
      st.bumped = st.passed;
      st.rankEl.textContent = `#${st.passed ? st.rank + 1 : st.rank}`;
      st.el.classList.remove('passing');
    });
    this.you.classList.remove('rising', 'slip', 'landed');
    this.you.removeAttribute('data-g');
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

  /** Screen rect of your answer label (for the launch animation). */
  answerRect(): DOMRect {
    return this.youAns.getBoundingClientRect();
  }

  /** Tier lines for a round starting at `before`; null clears them. */
  setLines(before: number | null) {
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
    const b = this.boundary(MAX_SCORE);
    return (this.boundary(score) - a) / (b - a);
  }

  // ---------- climb ----------

  get busy() {
    return this.climbing !== null || this.landPending !== null;
  }

  climb(from: number, to: number, grade: Grade, opts: ClimbOpts) {
    this.setScore(from);
    this.you.dataset.g = grade;
    if (reduced()) {
      this.setScore(to);
      this.you.dataset.g = grade;
      this.land(grade, opts);
      return;
    }
    if (to <= from) {
      // a miss: hold the spot, a small slip
      this.you.classList.add('slip');
      this.climbing = { from, to: from, t0: performance.now() + (opts.delay ?? 120), dur: 420, opts };
      this.kick();
      return;
    }
    const rows = this.countPassed(to) - this.countPassed(from);
    this.you.classList.add('rising');
    const dur = clamp(450 + rows * 95, 650, 2400);
    this.climbing = { from, to, t0: performance.now() + (opts.delay ?? 140), dur, opts };
    this.kick();
  }

  /** Land immediately (skip). */
  finish() {
    const c = this.climbing;
    const p = this.landPending;
    if (!c && !p) return;
    const opts = c?.opts ?? p!;
    const g = (this.you.dataset.g ?? 'miss') as Grade;
    const to = c ? c.to : this.score;
    this.setScore(to);
    this.you.dataset.g = g;
    this.lines.forEach((l) => {
      if (l.target && !l.hit && this.passed - 0.5 >= l.y) this.hitLine(l, false);
    });
    this.land(g, opts);
  }

  private land(g: Grade, opts: ClimbOpts) {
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
    this.paintYou(this.score);
    opts.onTick?.(this.score, rankFor(this.score));
    opts.onLand?.();
    this.kick();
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

  private tickPassed = -1;

  /** Rating ticks sit between the rows that straddle them, wherever those rows are now. */
  private paintTicks() {
    const S = this.seats;
    const m = this.passed;
    this.tickPassed = m;
    const slot = (j: number) => (j < m ? j : j + 1);
    for (const t of this.ticks) {
      let y: number;
      if (t.s < S[0].s) y = slot(0) + (t.s - S[0].s) / GAP;
      else if (t.s >= S[S.length - 1].s) y = slot(S.length - 1) + (t.s - S[S.length - 1].s) / 20;
      else {
        let j = 0;
        while (t.s >= S[j + 1].s) j++;
        y = slot(j) + ((t.s - S[j].s) / (S[j + 1].s - S[j].s)) * (slot(j + 1) - slot(j));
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
    const active = this.frame(now);
    if (active) this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  private swapProgress(now: number): number {
    return this.cur ? easeInOut(clamp((now - this.cur.t0) / this.cur.dur, 0, 1)) : 0;
  }

  private youY(now: number): number {
    return this.passed + this.swapProgress(now);
  }

  private startSwap(now: number) {
    const j = this.queue.shift()!;
    // a backlog plays faster so the row never falls far behind the score
    const dur = clamp(SWAP_MS / (1 + 0.9 * this.queue.length), 45, SWAP_MS);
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
        this.score = c.from + (c.to - c.from) * climbEase(k);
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

    // overtakes: one row at a time slides down past you
    if (!this.cur && this.queue.length) this.startSwap(now);
    while (this.cur) {
      const st = this.seats[this.cur.j];
      const p = (now - this.cur.t0) / this.cur.dur;
      this.dirty.add(st);
      if (p >= 0.5 && !st.bumped) {
        st.bumped = true;
        st.rankEl.textContent = `#${st.rank + 1}`;
      }
      if (p < 1) break;
      st.passed = true;
      st.el.classList.remove('passing');
      this.passed++;
      this.cur = null;
      if (this.queue.length) this.startSwap(now);
    }
    if (this.cur || this.queue.length) active = true;

    // what your row and the HUD show: a row still above you keeps its place
    // (and its rating stays above yours) until it has actually crossed you
    const opts = c?.opts ?? this.landPending;
    if (opts) {
      let shown = this.score;
      const pc = this.cur ? (now - this.cur.t0) / this.cur.dur : 1;
      if (this.cur && pc < 0.5) shown = Math.min(shown, this.seats[this.cur.j].s - 0.01);
      else if (this.queue.length) shown = Math.min(shown, this.seats[this.queue[0]].s - 0.01);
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

    // your row, the camera and the anchor
    const yY = this.youY(now);
    this.youPx = this.pxOf(yY);
    const target = this.youPx;
    const moving = !!c || !!this.landPending || !!this.cur || this.queue.length > 0;
    if (moving) this.following = true;
    if (reduced() || !this.following) this.cam = target;
    else {
      // your row leads; the camera follows a beat behind and settles after you land
      this.cam += (target - this.cam) * (1 - Math.exp(-dt / 160));
      this.cam = clamp(this.cam, target - this.P * 1.6, target + this.P * 1.6);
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
      this.paintTicks();
      this.layoutDirty = false;
      this.dirty.clear();
    } else {
      for (const st of this.dirty) paintSeat(st, this.seats.indexOf(st));
      this.dirty.clear();
      if (this.tickPassed !== this.passed) this.paintTicks();
    }

    // rows around you are lit, the rest of the ladder recedes
    for (let j = 0; j < this.seats.length; j++) {
      const st = this.seats[j];
      const near = Math.abs((st.passed ? j : j + 1) - yY) <= 3.5;
      if (near !== st.near) {
        st.near = near;
        st.el.classList.toggle('near', near);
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
