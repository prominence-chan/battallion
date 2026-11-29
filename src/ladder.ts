// The ladder stage: a simulated season leaderboard your answers climb.
// World space is cumulative points 0..MAX_SCORE (700). Each round's tier
// thresholds sit at (points before this round) + tier points; the answer chip
// rises from your position past them and settles at its tier.
import { GRADE_INFO, MAX_SCORE, type Grade } from './lib/core.ts';
import { tierIcon } from './icons.ts';

export const ratingFor = (score: number) => 1200 + 2 * score;
/** Simulated rank: 0 pts -> #1001, a perfect 700 -> #1. */
export const rankFor = (score: number) => 1 + Math.ceil(1000 * Math.pow(Math.max(0, 1 - score / MAX_SCORE), 2));

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Threshold lines, bottom to top. Loophole only shows when you actually landed one. */
const LINE_GRADES: Grade[] = ['plankton', 'tooclever', 'schooler', 'rare', 'deepcut', 'gem'];

// Fictional teams that populate the ladder. Deliberately not real team names or
// strategy terms, so they can't hint at answers.
const TEAMS = [
  'off_by_one', 'Rubber Ducks', 'it compiled', 'last minute commit', 'segfault squad', 'beep boop',
  '404 strat not found', 'ctrl-alt-defeat', 'three bots in a trenchcoat', 'merge conflict', 'the night shift',
  'hello_world_bots', 'spaghetti fc', 'lag spike', 'final_final_v2', 'no sleep till finals', 'stack overflowers',
  'gg no re', 'half-baked', 'patch notes', 'eventually consistent', 'sprint snackers', 'kernel panic',
  'heap of trouble', 'while(true)', 'two bots one map', 'quiet quitters', 'mirror match', 'dont @ me',
  'tea & tiles', 'mostly harmless', 'early bird specials', 'ping pong bots', 'rng carries', 'sleep deprived',
  'free real estate', 'compile errors', 'rookie numbers', 'the understudies', 'tab vs spaces',
  'semicolon gang', 'git push --force', 'definitely not bots',
];

interface Row { s: number; name: string; el?: HTMLElement }
const ROWS: Row[] = (() => {
  const out: Row[] = [];
  let s = 6;
  let k = 0;
  while (s < MAX_SCORE - 8) {
    out.push({ s, name: TEAMS[(k * 17) % TEAMS.length] });
    k++;
    s += 13 + ((k * 7919) % 9); // 13..21 pts apart, deterministic
  }
  return out;
})();

export interface Segment { grade: Grade; points: number }

export interface StageOpts {
  /** cumulative points before the round being shown */
  before: number;
  /** earlier rounds (for the season rail) */
  segments: Segment[];
  mode: 'ask' | 'reveal';
  /** reveal: the grade and answer text on the chip */
  grade?: Grade;
  points?: number;
  label?: string;
  /** ask: pan the camera up from here on entry */
  panFrom?: number;
  onTick?: (score: number) => void;
  onLand?: () => void;
}

export function stageHTML(): string {
  return `<section class="stage" aria-hidden="true">
    <div class="viewport"><div class="world"></div></div>
    <div class="hud"><span class="hud-k">Simulated ladder</span><span class="hud-r"><span class="delta"></span><b class="rank">#1001</b><span class="rating">1200</span></span></div>
    <div class="rail"><span class="rail-top">#1</span><div class="rail-track"><div class="rail-segs"></div><div class="rail-you"><span>you</span></div></div><span class="rail-bot">pts</span></div>
  </section>`;
}

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 4);
/** climb curve: ~120ms launch, near-linear through the crossings, soft settle */
const climbEase = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) * 0.35 + (1 - Math.pow(1 - t, 2)) * 0.65;

export class Stage {
  private el: HTMLElement;
  private world: HTMLElement;
  private o: StageOpts;
  private ppp = 4; // px per point in the world view
  private railPpp = 0.5;
  private gained = 0; // points gained so far this reveal (animated)
  private lines: { g: Grade; at: number; el: HTMLElement; hit: boolean }[] = [];
  private chip: HTMLElement | null = null;
  private raf = 0;
  private done = false;
  private ro: ResizeObserver | null = null;
  private seg: HTMLElement | null = null;

  constructor(el: HTMLElement, o: StageOpts) {
    this.el = el;
    this.o = o;
    this.world = el.querySelector('.world')!;
    this.build();
    this.layout();
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(el);
  }

  private build() {
    const o = this.o;
    let h = '';
    for (const r of ROWS) {
      const near = r.s > o.before && r.s <= o.before + 100;
      h += `<div class="team${r.s <= o.before ? ' passed' : ''}${near ? ' near' : ''}" data-s="${r.s}"><span class="t-rank">#${rankFor(r.s)}</span><span class="t-name">${esc(r.name)}</span><span class="t-rt">${ratingFor(r.s)}</span></div>`;
    }
    h += `<div class="summit" data-s="${MAX_SCORE}"><span>#1 · top of the ladder</span></div>`;
    const showLoophole = o.mode === 'reveal' && o.grade === 'tooclever';
    for (const g of LINE_GRADES) {
      if (g === 'tooclever' && !showLoophole) continue;
      const pts = GRADE_INFO[g].points;
      h += `<div class="th g-${g}${g === 'tooclever' ? ' alt' : ''}" data-at="${o.before + pts}"><span class="th-l">${tierIcon(g)}${esc(GRADE_INFO[g].name)}<b>+${pts}</b></span></div>`;
    }
    h += `<div class="start" data-s="${o.before}"></div>`;
    if (o.mode === 'reveal') {
      const tag = o.grade ? `${GRADE_INFO[o.grade].name} · +${o.points ?? 0}` : '';
      h += `<div class="chip" data-s="${o.before}" data-tag="${esc(tag)}"><span class="chip-t">${o.label ? `“${esc(o.label)}”` : 'no answer'}</span></div>`;
    } else {
      h += `<div class="you-mark" data-s="${o.before}"><span>YOU</span></div>`;
    }
    this.world.innerHTML = h;
    this.chip = this.world.querySelector('.chip');
    if (this.chip) requestAnimationFrame(() => this.world.style.setProperty('--chip-w', `${this.chip!.offsetWidth}px`));
    ROWS.forEach((r) => (r.el = this.world.querySelector<HTMLElement>(`.team[data-s="${r.s}"]`) ?? undefined));
    this.lines = [...this.world.querySelectorAll<HTMLElement>('.th')].map((el) => ({
      g: [...el.classList].find((c) => c.startsWith('g-'))!.slice(2) as Grade,
      at: Number(el.dataset.at),
      el,
      hit: false,
    }));
    // season rail: earlier rounds stacked, plus a growing segment for this one
    const track = this.el.querySelector<HTMLElement>('.rail-segs')!;
    let acc = 0;
    let rh = '';
    for (const sg of o.segments) {
      if (sg.points > 0) rh += `<i class="g-${sg.grade}" data-a="${acc}" data-p="${sg.points}"></i>`;
      acc += sg.points;
    }
    if (o.mode === 'reveal' && o.grade) rh += `<i class="g-${o.grade} cur" data-a="${o.before}" data-p="0"></i>`;
    track.innerHTML = rh;
    this.seg = track.querySelector('.cur');
  }

  layout() {
    const H = this.el.clientHeight;
    const padB = Math.min(84, H * 0.16);
    const padT = Math.min(104, H * 0.17); // clear the HUD
    this.ppp = Math.max(1.6, (H - padB - padT) / 100);
    this.world.style.setProperty('--ppp', `${this.ppp}px`);
    this.world.style.height = `${MAX_SCORE * this.ppp + 400}px`;
    this.world.style.bottom = `${padB}px`;
    this.world.querySelectorAll<HTMLElement>('[data-s]').forEach((el) => (el.style.bottom = `${Number(el.dataset.s) * this.ppp}px`));
    this.lines.forEach((l) => (l.el.style.bottom = `${l.at * this.ppp}px`));
    const track = this.el.querySelector<HTMLElement>('.rail-track')!;
    this.railPpp = track.clientHeight / MAX_SCORE;
    track.querySelectorAll<HTMLElement>('i').forEach((i) => {
      i.style.bottom = `${Number(i.dataset.a) * this.railPpp}px`;
      i.style.height = `${Number(i.dataset.p) * this.railPpp}px`;
    });
    this.camera(this.o.mode === 'ask' && this.o.panFrom !== undefined && !this.panned ? this.o.panFrom : this.o.before, false);
    this.paint();
  }

  private panned = false;

  private camera(score: number, animate: boolean) {
    this.world.style.transition = animate && !reduced() ? 'transform 0.9s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
    this.world.style.transform = `translateY(${score * this.ppp}px)`;
  }

  /** ask mode: slide the ladder from last round's spot to the current one */
  pan() {
    if (this.o.panFrom === undefined || this.panned) return;
    this.panned = true;
    void this.world.offsetWidth;
    this.camera(this.o.before, true);
  }

  private paint() {
    const o = this.o;
    const now = o.before + this.gained;
    if (this.chip) this.chip.style.transform = `translateY(${-this.gained * this.ppp}px)`;
    if (this.seg) this.seg.style.height = `${Math.max(0, this.gained) * this.railPpp}px`;
    const you = this.el.querySelector<HTMLElement>('.rail-you')!;
    you.style.bottom = `${now * this.railPpp}px`;
    this.el.querySelector('.rank')!.textContent = `#${rankFor(now)}`;
    const up = rankFor(o.before) - rankFor(now);
    this.el.querySelector('.delta')!.textContent = up > 0 ? `▲${up}` : '';
    this.el.querySelector('.rating')!.textContent = String(Math.round(ratingFor(now)));
    for (const l of this.lines) {
      if (!l.hit && now >= l.at - 0.01 && this.gained > 0) {
        l.hit = true;
        l.el.classList.add('hit');
      }
    }
    for (const r of ROWS) if (r.el && r.s <= now && r.s > o.before && !r.el.classList.contains('passed')) r.el.classList.add('passed', 'just');
    o.onTick?.(Math.round(now));
  }

  /** Run the climb. Resolves when it lands (or immediately if skipped / reduced motion). */
  climb(animate: boolean) {
    const o = this.o;
    const target = o.points ?? 0;
    const g = o.grade ?? 'miss';
    if (!animate || reduced()) return this.finish();
    const delay = 260;
    if (g === 'miss') {
      // sputters up, glitches, drops back: nothing scored
      const dur = 900;
      const start = performance.now() + delay;
      const step = (t: number) => {
        const k = Math.min(1, Math.max(0, (t - start) / dur));
        const up = k < 0.45 ? easeOut(k / 0.45) * 6 : 6 * (1 - Math.pow((k - 0.45) / 0.55, 2));
        this.chip!.style.transform = `translateY(${-up * this.ppp}px)`;
        if (k > 0.4) this.chip!.classList.add('sputter');
        if (k < 1) this.raf = requestAnimationFrame(step);
        else this.finish();
      };
      this.raf = requestAnimationFrame(step);
      return;
    }
    const dur = 700 + target * 9; // Champion ~1.6s, Spam Bot ~0.8s
    const start = performance.now() + delay;
    this.chip!.classList.add('rising');
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - start) / dur));
      this.gained = target * climbEase(k);
      this.paint();
      if (g === 'tooclever') this.chip!.style.translate = `${Math.sin(k * Math.PI) * 28}px 0`;
      if (k < 1) this.raf = requestAnimationFrame(step);
      else this.finish();
    };
    this.raf = requestAnimationFrame(step);
  }

  get finished() {
    return this.done;
  }

  finish() {
    if (this.done) return;
    this.done = true;
    cancelAnimationFrame(this.raf);
    const o = this.o;
    this.gained = o.points ?? 0;
    if (this.chip) {
      this.chip.style.translate = '';
      this.chip.classList.remove('rising', 'sputter');
      this.chip.classList.add('landed', `g-${o.grade ?? 'miss'}`);
    }
    this.paint();
    if (o.grade && o.grade !== 'miss') {
      const at = o.before + (o.points ?? 0);
      this.lines.forEach((l) => {
        if (l.at <= at) l.el.classList.add('hit');
        if (l.g === o.grade) l.el.classList.add('land');
      });
    }
    this.el.classList.add('is-landed');
    o.onLand?.();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
  }
}
