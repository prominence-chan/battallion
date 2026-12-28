import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import './style.css';
import {
  GRADE_INFO,
  MAX_SCORE,
  ROUNDS,
  ROUND_SECONDS,
  BANDS,
  bandFor,
  buildIndex,
  playable,
  dateForDay,
  gradeOf,
  matchAnswer,
  questionsForDay,
  randomQuestions,
  shareText,
  todayNumber,
  type Answer,
  type Grade,
  type MatchIndex,
  type Question,
  normalize,
  judgePauses,
  wrongPenaltyMs,
  NO_PAUSE_AFTER,
} from './lib/core.ts';
import { World, rankFor, ratingFor } from './world.ts';
import { LANDMARKS, type PlayerScore } from './lib/ladder.ts';
import type { Team } from './lib/teams.ts';
import { sfx, soundOn, setSound } from './lib/sfx.ts';
import {
  API_URL,
  clearPendingSubmit,
  fetchBoard,
  fetchMe,
  nickKey,
  nickProblem,
  pendingSubmit,
  redeemLink,
  saveNick,
  session as authSession,
  signIn,
  signOut,
  startLink,
  submitDay,
  takeAuthFromUrl,
  type Me,
  type Provider,
} from './lib/account.ts';
import {
  computeStats,
  loadHistory,
  loadProgress,
  markHelpSeen,
  recordResult,
  saveProgress,
  seenHelp,
  type DayProgress,
  type Guess,
} from './lib/storage.ts';

type Mode = 'daily' | 'archive' | 'unlimited';

interface Session {
  mode: Mode;
  questions: Question[];
  indexes: MatchIndex[];
  p: DayProgress;
}

const app = document.getElementById('app')!;
const modalRoot = document.getElementById('modal-root')!;
const world = new World();
document.body.prepend(world.root);

let pool: Question[] = [];
let byId = new Map<string, Question>();
/** sets for days that already went out, frozen so growing the pool doesn't reshuffle them */
let frozenDays: Record<string, string[]> = {};
let session: Session | null = null;
let timer: number | null = null;
let keyHandler: ((e: KeyboardEvent) => void) | null = null;

const CATEGORY_LABELS: Record<string, string> = {
  cross: 'Cross-competition',
  cambc: 'Cambridge BC',
  fcl: 'FCL',
  unsw: 'UNSW',
  bytefight: 'Bytefight',
  aic: 'AI Coliseum',
};
const catLabel = (c?: string) => (c ? (CATEGORY_LABELS[c] ?? c.charAt(0).toUpperCase() + c.slice(1)) : '');

// ---------- helpers ----------

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const GRADE_ORDER: Grade[] = ['gem', 'deepcut', 'rare', 'schooler', 'tooclever', 'plankton'];
const ALL_GRADES: Grade[] = ['gem', 'deepcut', 'rare', 'schooler', 'tooclever', 'plankton', 'miss'];

/** tier name as coloured text: the only tier marker in the UI */
const tierName = (g: Grade, cls = '') => `<span class="tn g-${g} ${cls}">${esc(GRADE_INFO[g].name)}</span>`;
/** a row of small dots, one per round, coloured by tier */
const dots = (grades: Grade[]) => `<span class="dots" aria-hidden="true">${grades.map((g) => `<i class="g-${g}"></i>`).join('')}</span>`;

/** two-digit round numbers for the mono labels: 01, 07 */
const pad2 = (n: number) => String(n).padStart(2, '0');
/** a counter with its leading zeros dimmed: 070 */
function counter(n: number, width = 3): string {
  const s = String(Math.round(n));
  const z = Math.max(0, width - s.length);
  return z ? `<i class="lz">${'0'.repeat(z)}</i>${s}` : s;
}
/** places gained, as an arrow and a count */
const delta = (places: number) => (places > 0 ? `↑${places}` : '–');

function fmtDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function setKeys(h: ((e: KeyboardEvent) => void) | null) {
  if (keyHandler) document.removeEventListener('keydown', keyHandler);
  keyHandler = h;
  if (h) document.addEventListener('keydown', h);
}

function stopTimer() {
  if (timer !== null) clearInterval(timer);
  timer = null;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function countUp(el: HTMLElement, from: number, to: number, ms: number, delay = 0) {
  el.textContent = String(reducedMotion() ? to : from);
  if (reducedMotion() || from === to) return;
  const start = performance.now() + delay;
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / ms));
    const e = 1 - Math.pow(1 - t, 3);
    el.textContent = String(Math.round(from + (to - from) * e));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function toast(msg: string) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('out'), 1600);
  setTimeout(() => t.remove(), 2100);
}

const ICON_MENU = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h16M4 16h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
const ICON_CLOSE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

function wireCommon(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-act]').forEach((el) => {
    el.addEventListener('click', () => act(el.dataset.act!));
  });
}

function act(a: string) {
  if (a === 'home') goHome();
  else if (a === 'help') openHelp();
  else if (a === 'stats') openStats();
  else if (a === 'archive') openArchive();
  else if (a === 'unlimited') startUnlimited();
  else if (a === 'daily') startDay(todayNumber(), 'daily');
  else if (a === 'menu') openMenu();
  else if (a === 'account') openAccount();
}

// ---------- modals ----------

function openModal(title: string, body: string, onClose?: () => void, cls = '') {
  const opener = document.activeElement as HTMLElement | null;
  app.inert = true; // keep keyboard focus inside the dialog
  modalRoot.innerHTML = `<div class="modal-back" data-close>
    <div class="modal ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${ICON_CLOSE}</button></div>
      <div class="modal-body">${body}</div>
    </div></div>`;
  const close = () => {
    modalRoot.innerHTML = '';
    app.inert = false;
    document.removeEventListener('keydown', esc_);
    onClose?.();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    else app.querySelector<HTMLElement>('input, .next, .btn.primary')?.focus({ preventScroll: true });
  };
  const esc_ = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', esc_);
  modalRoot.querySelectorAll<HTMLElement>('[data-close]').forEach((el) =>
    el.addEventListener('click', (e) => {
      if (e.target === el || el.classList.contains('icon-btn')) close();
    }),
  );
  modalRoot.querySelector('.modal-body')?.querySelectorAll<HTMLElement>('[data-day]').forEach((el) =>
    el.addEventListener('click', () => {
      close();
      const d = Number(el.dataset.day);
      startDay(d, d === todayNumber() ? 'daily' : 'archive');
    }),
  );
  modalRoot.querySelectorAll<HTMLElement>('[data-modal-close]').forEach((el) => el.addEventListener('click', close));
  modalRoot.querySelector('.modal-body')?.querySelectorAll<HTMLElement>('[data-go]').forEach((el) =>
    el.addEventListener('click', () => {
      close();
      act(el.dataset.go!);
    }),
  );
  modalRoot.querySelector<HTMLElement>('[data-sound]')?.addEventListener('click', (e) => {
    setSound(!soundOn());
    (e.currentTarget as HTMLElement).querySelector('span')!.textContent = soundOn() ? 'on' : 'off';
  });
  modalRoot.querySelector<HTMLElement>('.modal-head .icon-btn')?.focus();
  return close;
}

function openMenu() {
  const inGame = session && session.p.guesses.length < session.questions.length;
  openModal(
    'Menu',
    `<nav class="menu">
      <button data-go="home">Home${inGame ? '<span>your progress is saved</span>' : ''}</button>
      <button data-go="help">How to play</button>
      <button data-go="stats">Stats</button>
      <button data-go="archive">Archive</button>
      <button data-go="unlimited">Unlimited</button>
      <button data-go="account">${me?.nick ? `Account<span>${esc(me.nick)}</span>` : me ? 'Pick a nickname' : 'Sign in'}</button>
      <button data-sound>Sound<span>${soundOn() ? 'on' : 'off'}</span></button>
    </nav>`,
    undefined,
    'narrow',
  );
}

function openHelp() {
  const rows = ALL_GRADES.map(
    (g) => `<li><span class="tl-name">${tierName(g)}</span><span class="tl-pts">${GRADE_INFO[g].points} pts</span><span class="tl-d">${esc(GRADE_INFO[g].desc)}</span></li>`,
  ).join('');
  openModal(
    'How to play',
    `<ol class="rules">
      <li><b>${ROUNDS} prompts a day,</b> each about the world of Battlecode. Type one answer.</li>
      <li><b>${ROUND_SECONDS} seconds each.</b> Not on the list? Keep trying until one lands or the clock runs out. Close spellings get autocorrected: press Enter again to lock it in.</li>
      <li><b>Misses cost time.</b> Each wrong guess in a row takes a bit more off the clock (${(wrongPenaltyMs(1) / 1000).toFixed(1)}s, then ${(wrongPenaltyMs(2) / 1000).toFixed(1)}s, up to ${(wrongPenaltyMs(99) / 1000).toFixed(0)}s). The clock pauses while the judge checks, until about ${NO_PAUSE_AFTER} misses in a row.</li>
      <li><b>Rarer scores more.</b> Every point climbs you up a ladder of real Battlecode team names. The top is steep: a strong day reaches Pantheon (3201), only a perfect one catches test at 4481.</li>
    </ol>
    <h3>Tiers</h3>
    <ul class="tier-list">${rows}</ul>
    <p class="small">Max score ${MAX_SCORE}. A new set unlocks at midnight New York time.</p>
    <h3>Landmarks on the ladder</h3>
    <ul class="tier-list">${LANDMARKS.map((l) => `<li><span class="tl-name">${esc(l.name)}</span><span class="tl-pts">${l.rating}</span><span class="tl-d">${esc(l.caption)}</span></li>`).join('')}</ul>
    <h3>FAQ</h3>
    <dl class="faq">
      <dt>Do I need exact spelling?</dt>
      <dd>No. Case, punctuation, spaces, accents, a leading "the" and plurals are ignored, and typos, partial names and extra words are forgiven where only one answer could be meant. If we read your answer as something else, the result says so.</dd>
      <dt>What's a test answer?</dt>
      <dd>A clever answer that technically gets around the question: correct on a technicality. It scores a little, and most prompts don't have one.</dd>
      <dt>My answer is right but not on the list?</dt>
      <dd>There's no AI judge right now, so only listed answers count. Spelling is matched generously.</dd>
      <dt>Who decides the tiers?</dt>
      <dd>Tiers are hand-graded guesses at how many Battlecode players would think of each answer. Champion picks are chosen for being satisfying to land.</dd>
      <dt>Can I replay?</dt>
      <dd>The daily set is locked once you start: refreshing won't reroll it. Use Archive for past days or Unlimited for random practice rounds drawn from prompts that already went out.</dd>
      <dt>Who's on the ladder?</dt>
      <dd>Real team names from past MIT Battlecode, Cambridge, UNSW, Florent Code League, ByteFight and AI Coliseum ladders, about half of them from deep in the rankings, shuffled into one simulated season. The ratings are made up. The landmarks aren't (much): ${LANDMARKS.map((l) => `${esc(l.name)} at ${l.rating}`).join(', ')}.</dd>
      <dt>How does score turn into rating?</dt>
      <dd>On a curve that gets steeper near the top. You start at ${ratingFor(0)} (#${rankFor(0)}). Six finalist answers (${6 * GRADE_INFO.deepcut.points} points) reach Pantheon at 3201; above that the curve stretches out, and the last thousand or so rating points need champion picks.</dd>
      <dt>Who are the other players on the ladder?</dt>
      <dd>People who signed in and put that day's score on the ladder, under their nickname. They show up as rows among the teams while you play. Anyone up in the void with empty rungs below them stays hidden until you've answered the last prompt.</dd>
      <dt>Is my data sent anywhere?</dt>
      <dd>Progress and stats live in your browser's local storage. Playing the daily fetches a short-lived session token tied to your network address, used for the ladder. If you sign in (Discord or Google, only to go on the ladder), we keep the account id the provider gives us, your profile picture's URL, your nickname and your daily scores: no email, no name. <a href="/privacy.html">Privacy</a>.</dd>
    </dl>
    <button class="btn primary wide" data-modal-close>Got it</button>`,
    markHelpSeen,
  );
}

function openStats() {
  const s = computeStats(todayNumber());
  const max = Math.max(1, ...Object.values(s.gradeCounts));
  const dist = ALL_GRADES.map((g) => {
    const n = s.gradeCounts[g] ?? 0;
    return `<li>${tierName(g)}<span class="bar g-${g}"><i style="width:${(n / max) * 100}%"></i></span><span class="n">${n}</span></li>`;
  }).join('');
  const recent = s.recent.length
    ? s.recent.map((e) => `<li><span class="d">#${e.day}</span>${dots(e.grades)}<b>${e.score}</b></li>`).join('')
    : '<li class="muted">No games yet.</li>';
  openModal(
    'Stats',
    `<div class="stat-grid">
      <div><b>${s.played}</b><span>Played</span></div>
      <div><b>${s.avg}</b><span>Average</span></div>
      <div><b>${s.best}</b><span>Best</span></div>
      <div><b>${s.streak}</b><span>Streak</span></div>
      <div><b>${s.maxStreak}</b><span>Max streak</span></div>
    </div>
    <h3>Answers by tier</h3><ul class="dist">${dist}</ul>
    <h3>Recent</h3><ul class="recent">${recent}</ul>
    <p class="small">Streaks count daily sets finished from the Play button. Archive and Unlimited games don't count.</p>`,
  );
}

function openArchive() {
  const today = todayNumber();
  const h = loadHistory();
  let items = '';
  for (let d = today; d >= 1; d--) {
    const e = h[d];
    const prog = e ? null : loadProgress(d);
    const status = e
      ? `${dots(e.grades)}<b>${e.score}</b>`
      : prog && prog.guesses.length
        ? `<span class="muted">${prog.guesses.length}/${ROUNDS} played</span>`
        : `<span class="muted">${d === today ? 'Today' : 'Unplayed'}</span>`;
    items += `<li><button data-day="${d}"><span class="dnum">#${d}</span><span class="ddate">${fmtDate(dateForDay(d))}</span>${status}</button></li>`;
  }
  openModal('Archive', `<ul class="archive">${items}</ul>`);
}

// ---------- home ----------

function goHome() {
  stopTimer();
  setKeys(null);
  session = null;
  const today = todayNumber();
  const prog = loadProgress(today);
  const done = prog && prog.guesses.length >= prog.ids.length;
  const label = done
    ? 'See today’s results'
    : prog && (prog.guesses.length || prog.startedAt)
      ? `Resume · ${prog.guesses.length}/${ROUNDS}`
      : `Play #${Math.max(today, 1)}`;
  const s = computeStats(today);
  const score = prog ? prog.guesses.reduce((t, g) => t + g.points, 0) : 0;
  world.setMode('home');
  world.setSeed(`day:${today}`);
  world.setScore(score);
  world.setReveal(!!done);
  showPlayers(today);
  if (done) world.compressVoid(false);
  world.setAnswer('');
  world.setLines(done ? null : score);
  app.innerHTML = `<main class="screen home enter">
    <section class="hero">
      <i class="frame" aria-hidden="true"></i>
      <p class="eyebrow"><span>Daily #${today}</span><span>${fmtDate(dateForDay(today))}</span>${s.streak ? `<span class="hot">${s.streak}-day streak</span>` : ''}</p>
      <h1 class="wordmark">Battallion</h1>
      <p class="tag">Seven Battlecode prompts a day. The rarer your answer, the higher you climb.</p>
      <button class="btn primary big" data-act="daily">${label}<span class="kbd" aria-hidden="true">↵</span></button>
      <p class="spec"><span>${ROUNDS} prompts</span><span>${ROUND_SECONDS}s each</span><span>max ${MAX_SCORE}</span></p>
      <nav class="links">
        <button data-act="unlimited">Unlimited</button>
        <button data-act="archive">Archive</button>
        <button data-act="stats">Stats</button>
        <button data-act="help">How to play</button>
      </nav>
    </section>
    <button class="acct-btn" data-act="account">${accountButton()}</button>
  </main>`;
  paintAccountLink();
  wireCommon(app);
  setKeys((e) => {
    if (e.key === 'Enter' && !e.repeat && !modalRoot.innerHTML && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      startDay(todayNumber(), 'daily');
    }
  });
}

// ---------- sessions ----------

function makeSession(mode: Mode, questions: Question[], p: DayProgress): Session {
  return { mode, questions, indexes: questions.map(buildIndex), p };
}

function persist() {
  if (session && session.mode !== 'unlimited') saveProgress(session.p);
}

function startDay(day: number, mode: Mode) {
  if (day < 1) day = 1;
  let p = loadProgress(day);
  let qs = p ? p.ids.map((id) => byId.get(id)) : [];
  if (!p || qs.some((q) => !q)) {
    const frozen = frozenDays[day]?.map((id) => byId.get(id));
    const chosen = frozen && frozen.every(Boolean) ? (frozen as Question[]) : questionsForDay(pool, day);
    p = { day, ids: chosen.map((q) => q.id), guesses: [], startedAt: null, live: mode === 'daily' };
    qs = chosen;
    saveProgress(p);
  }
  session = makeSession(mode, qs as Question[], p);
  world.setSeed(`day:${day}`);
  world.setScore(totalScore(session));
  world.setReveal(p.guesses.length >= p.ids.length);
  showPlayers(day);
  resume();
}

/** Prompts from days that have already gone out, so Unlimited can't be used to peek at upcoming sets. */
function pastPool(): Question[] {
  const seen = new Map<string, Question>();
  for (let d = 1; d < todayNumber(); d++) {
    const frozen = frozenDays[d]?.map((id) => byId.get(id));
    const set = frozen && frozen.every(Boolean) ? (frozen as Question[]) : questionsForDay(pool, d);
    for (const q of set) seen.set(q.id, q);
  }
  return [...seen.values()];
}

function startUnlimited() {
  const past = pastPool();
  // day 1 has no past yet: fall back to today's set so the button still works
  const qs = randomQuestions(past.length >= ROUNDS ? past : questionsForDay(pool, todayNumber()));
  session = makeSession('unlimited', qs, { day: 0, ids: qs.map((q) => q.id), guesses: [], startedAt: null, live: false });
  world.setSeed(`unlimited:${qs.map((q) => q.id).join(',')}`);
  world.setScore(0);
  world.setReveal(false);
  showPlayers(null);
  resume();
}

function resume() {
  const s = session!;
  const n = s.p.guesses.length;
  if (n >= s.questions.length) return renderResults();
  if (s.p.startedAt === null && n > 0) {
    sfx.start();
    return renderReveal(n - 1);
  }
  sfx.start();
  renderAsk(0.27);
}

function sessionLabel(s: Session): string {
  return s.mode === 'unlimited' ? 'Unlimited' : `#${s.p.day}`;
}

function totalScore(s: Session, upTo = s.p.guesses.length) {
  return s.p.guesses.slice(0, upTo).reduce((t, g) => t + g.points, 0);
}

/** Slim top HUD: menu, rank, round pips, score. `pending` is a round whose pip waits for its landing. */
function hud(s: Session, round: number, score: number, pending = -1): string {
  let pips = '';
  for (let i = 0; i < s.questions.length; i++) {
    const g = s.p.guesses[i];
    pips += g && i !== pending ? `<i class="g-${g.grade}"></i>` : `<i class="${i === round ? 'cur' : ''}"></i>`;
  }
  return `<header class="hud">
    <button class="icon-btn" data-act="menu" aria-label="Menu">${ICON_MENU}</button>
    <div class="hud-stat"><span class="k">Rank</span><b class="h-rank">#${rankFor(score)}</b></div>
    <div class="hud-mid"><span class="k">${s.mode === 'unlimited' ? 'Unlimited · ' : ''}Round <b>${pad2(round + 1)}</b>/${pad2(s.questions.length)}</span><div class="pips" role="img" aria-label="Round ${round + 1} of ${s.questions.length}">${pips}</div></div>
    <div class="hud-stat right"><span class="k">Points</span><b class="h-score" data-v="${score}">${counter(score)}</b></div>
  </header>`;
}

function paintHud(score: number, rank = rankFor(score)) {
  const r = app.querySelector<HTMLElement>('.h-rank');
  const sc = app.querySelector<HTMLElement>('.h-score');
  const rs = `#${rank}`;
  const ss = String(Math.round(score));
  if (r && r.textContent !== rs) r.textContent = rs;
  if (sc && sc.dataset.v !== ss) {
    sc.dataset.v = ss;
    sc.innerHTML = counter(score);
  }
}

// ---------- judge ----------

const JUDGE_URL = API_URL;
/** The AI judge is paused: matching is spelling-only. The session token is still fetched, the ladder needs it. */
const JUDGE_ON: boolean = false;
type Verdict = { idx: number | null; extra?: Answer; note?: string };
const judged = new Map<string, Verdict>();

// The judge wants a session token (signed by the Lambda, tied to your address and today's set). It's
// fetched quietly before the first guess and re-fetched whenever the judge says it's expired or spent.
const TOKEN_KEY = 'battallion:judge-token';
let judgeTok: { token: string; exp: number } | null = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(TOKEN_KEY) ?? 'null');
  } catch {
    return null;
  }
})();
let tokenReq: Promise<string | null> | null = null;

function judgeToken(mode: Mode, fresh = false): Promise<string | null> {
  if (!fresh && judgeTok && judgeTok.exp * 1000 - Date.now() > 60_000) return Promise.resolve(judgeTok.token);
  tokenReq ??= (async () => {
    try {
      const r = await fetch(`${JUDGE_URL}token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return null;
      const j = await r.json();
      if (typeof j.token !== 'string' || !Number.isFinite(j.exp)) return null;
      judgeTok = { token: j.token, exp: j.exp };
      try {
        sessionStorage.setItem(TOKEN_KEY, JSON.stringify(judgeTok));
      } catch {
        /* private mode: keep it in memory */
      }
      return j.token as string;
    } catch {
      return null;
    } finally {
      tokenReq = null;
    }
  })();
  return tokenReq;
}

async function judgeGuess(mode: Mode, qid: string, guess: string): Promise<Verdict> {
  const k = `${qid}\n${guess.toLowerCase()}`;
  const hit = judged.get(k);
  if (hit) return hit;
  const ctl = new AbortController();
  const t = window.setTimeout(() => ctl.abort(), 16000);
  try {
    let r: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await judgeToken(mode, attempt > 0);
      if (!token) return { idx: null, note: 'judge unavailable' };
      r = await fetch(JUDGE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ qid, guess, mode, token }),
        signal: ctl.signal,
      });
      if (r.status !== 401) break; // expired, spent, or the address changed: get a new token and retry once
    }
    if (!r) return { idx: null, note: 'judge unavailable' };
    if (r.status === 429) return { idx: null, note: 'judge rate limited' };
    if (!r.ok) return { idx: null, note: 'judge unavailable' };
    const j = await r.json();
    const out: Verdict = { idx: j.kind === 'match' && Number.isInteger(j.idx) ? (j.idx as number) : null };
    if (j.kind === 'new' && typeof j.answer === 'string' && ['schooler', 'rare', 'deepcut'].includes(j.tier)) {
      out.extra = { answer: j.answer, tier: j.tier, note: `${j.note ? `${j.note}. ` : ''}Not on our list: the judge accepted it.` };
    }
    judged.set(k, out);
    return out;
  } catch {
    return { idx: null, note: 'judge unavailable' };
  } finally {
    window.clearTimeout(t);
  }
}

// ---------- ask ----------

const RING = 2 * Math.PI * 19;

/** @param promptSfxDelay when the "new prompt" sound plays (after the start sound on entry) */
function renderAsk(promptSfxDelay = 0) {
  const s = session!;
  const i = s.p.guesses.length;
  const q = s.questions[i];
  if (s.p.startedAt === null) {
    sfx.prompt(promptSfxDelay);
    s.p.startedAt = Date.now();
    persist();
  }
  let deadline = s.p.startedAt + ROUND_SECONDS * 1000;
  const before = totalScore(s);
  world.setMode('play');
  world.setAnswer('');
  // the ladder stays neutral while you think; the tier lines open when you answer
  world.setLines(null);
  const size = q.prompt.length > 110 ? ' xlong' : q.prompt.length > 64 ? ' long' : '';
  app.innerHTML = `<main class="screen play ask">
    ${hud(s, i, before)}
    <section class="card prompt-card reg enter-card">
      <p class="meta"><span>${q.category ? esc(catLabel(q.category)) : 'Prompt'}</span><span class="meta-r">${esc(sessionLabel(s))}</span></p>
      <h1 class="prompt${size}">${esc(q.prompt)}</h1>
      ${i === 0 ? '<p class="hint">Rarer answers climb higher.</p>' : ''}
    </section>
    <div class="fill"></div>
    <footer class="dock">
      <form class="answer" autocomplete="off">
        <div class="feedback" aria-live="polite"><p class="fix"></p><p class="tried"></p></div>
        <div class="answer-row">
          <div class="timer" aria-hidden="true">
            <svg viewBox="0 0 44 44"><circle class="track" cx="22" cy="22" r="19"/><circle class="arc" cx="22" cy="22" r="19" stroke-dasharray="${RING.toFixed(2)}"/></svg>
            <span class="sec">${ROUND_SECONDS}</span>
          </div>
          <span class="caret" aria-hidden="true">›</span>
          <input name="a" type="text" maxlength="80" placeholder="Type one answer" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send" aria-label="Your answer" />
          <button class="btn primary submit" type="submit">Submit</button>
        </div>
      </form>
    </footer>
  </main>`;
  wireCommon(app);
  setKeys(null);
  const input = app.querySelector<HTMLInputElement>('input')!;
  const arc = app.querySelector<SVGCircleElement>('.timer .arc')!;
  const sec = app.querySelector<HTMLElement>('.sec')!;
  const clock = app.querySelector<HTMLElement>('.timer')!;
  if (s.mode !== 'unlimited') void judgeToken(s.mode); // have a judge token ready before the first guess
  showPlayers(s.mode === 'unlimited' ? null : s.p.day); // players who finished meanwhile join the ladder
  input.focus({ preventScroll: true });
  const tried = app.querySelector<HTMLElement>('.tried')!;
  const fix = app.querySelector<HTMLElement>('.fix')!;
  const btn = app.querySelector<HTMLButtonElement>('form button')!;
  const form = app.querySelector<HTMLFormElement>('form')!;
  const misses: string[] = [];
  let submitted = false;
  let checking = false;
  let paused = false;
  let badT = 0;
  const shake = () => {
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake', 'bad');
    sfx.wrong();
    window.clearTimeout(badT);
    badT = window.setTimeout(() => form.classList.remove('bad'), 700);
  };
  // show "typed -> listed name" above the box and put the listed name in it; Enter again locks it in
  let pendingNew: { typed: string; a: Answer } | null = null;
  const autocorrect = (typed: string, idx: number | Answer) => {
    const to = typeof idx === 'number' ? q.answers[idx].answer : idx.answer;
    pendingNew = typeof idx === 'number' ? null : { typed, a: idx };
    fix.innerHTML = `Did you mean <b>${esc(to)}</b>?${pendingNew ? ' <span class="new">New answer, accepted by the judge.</span>' : ''} <span class="k">Enter to lock it in</span>`;
    input.value = to;
    syncFilled();
    input.focus();
    input.select();
  };
  // each wrong guess in a row takes a little more off the clock (persisted, so a refresh doesn't reset it)
  const penalize = (): number => {
    s.p.fails = (s.p.fails ?? 0) + 1;
    const ms = wrongPenaltyMs(s.p.fails);
    deadline -= ms;
    if (s.p.startedAt !== null) s.p.startedAt -= ms;
    persist();
    clock.classList.remove('hit');
    void clock.offsetWidth;
    clock.classList.add('hit');
    return ms;
  };
  const miss = (t: string) => {
    const ms = penalize();
    if (!misses.some((x) => x.toLowerCase() === t.toLowerCase())) misses.push(t);
    const nopause = JUDGE_ON && s.mode !== 'unlimited' && !judgePauses(s.p.fails ?? 0) ? ' · clock no longer pauses' : '';
    tried.innerHTML = `Not on the list: ${misses.map((x) => `<s>${esc(x)}</s>`).join(', ')} <span class="k pen">−${(ms / 1000).toFixed(1)}s${nopause}</span>`;
    fix.textContent = '';
    input.value = '';
    syncFilled();
    shake();
    input.focus();
  };
  // the judge couldn't be reached: that's not a wrong answer, so don't strike it
  const unchecked = (t: string, note: string) => {
    fix.innerHTML = `Couldn’t check <b>${esc(t)}</b> (${esc(note)}). Try another answer.`;
    input.value = '';
    syncFilled();
    input.focus();
  };
  const lock = (text: string, timedOut: boolean) => {
    submitted = true;
    stopTimer();
    const extra = pendingNew && normalize(text) === normalize(pendingNew.a.answer) ? pendingNew : null;
    const from = input.getBoundingClientRect();
    grade(text, timedOut, extra ?? undefined, from);
  };
  const submit = async (timedOut: boolean) => {
    if (submitted || checking) return;
    const t = input.value.trim();
    if (timedOut) return lock(!t && misses.length ? misses[misses.length - 1] : input.value, true);
    const m = matchAnswer(s.indexes[i], t);
    // only the canonical name locks straight away; aliases and near-misses fill the box first so you can decide
    if (m && m.exact) return lock(input.value, false);
    if (pendingNew && normalize(t) === normalize(pendingNew.a.answer)) return lock(input.value, false);
    if (m) return autocorrect(t, m.idx);
    // Unlimited is spelling-only, and so is everything while the judge is paused
    if (s.mode === 'unlimited' || !JUDGE_ON) return miss(t);
    // nothing close by spelling: ask the judge whether it's one of the listed answers said differently.
    // the clock pauses while it thinks, unless you've already missed a lot in a row
    checking = true;
    paused = judgePauses(s.p.fails ?? 0);
    const pausedAt = Date.now();
    input.disabled = btn.disabled = true;
    btn.textContent = 'Checking';
    fix.innerHTML = `<span class="k">Checking with the judge · clock ${paused ? 'paused' : 'running'}</span>`;
    clock.classList.toggle('paused', paused);
    const v = await judgeGuess(s.mode, q.id, t);
    if (paused) {
      const held = Date.now() - pausedAt;
      deadline += held;
      if (s.p.startedAt !== null) s.p.startedAt += held;
      persist();
    }
    checking = paused = false;
    input.disabled = btn.disabled = false;
    btn.textContent = 'Submit';
    fix.textContent = '';
    clock.classList.remove('paused');
    if (v.idx !== null) autocorrect(t, v.idx);
    else if (v.extra) autocorrect(t, v.extra);
    else if (v.note) unchecked(t, v.note);
    else miss(t);
  };
  const syncFilled = () => form.classList.toggle('filled', input.value.trim().length > 0);
  input.addEventListener('input', () => {
    syncFilled();
    if (fix.textContent === 'Type an answer first') fix.textContent = '';
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!input.value.trim()) {
      fix.innerHTML = '<span class="k">Type an answer first</span>';
      return shake();
    }
    sfx.submit();
    void submit(false);
  });
  function tick() {
    if (paused) return; // the clock is paused: don't drain the ring
    const left = Math.max(0, deadline - Date.now());
    const frac = left / (ROUND_SECONDS * 1000);
    arc.style.strokeDashoffset = String(RING * (1 - frac));
    const secs = String(Math.ceil(left / 1000));
    clock.classList.toggle('crit', left <= 5000);
    if (sec.textContent !== secs) {
      if (sec.textContent && left > 0 && left <= 5000) sfx.tick(Math.ceil(left / 1000));
      sec.textContent = secs;
    }
    // out of time mid-check (clock running): the verdict still lands first, then this locks whatever's in the box
    if (left <= 0 && !checking) void submit(true);
  }
  stopTimer();
  tick();
  if (!submitted) timer = window.setInterval(tick, 100);
}

function grade(input: string, timedOut: boolean, extra?: { typed: string; a: Answer }, from?: DOMRect) {
  const s = session!;
  const i = s.p.guesses.length;
  const q = s.questions[i];
  const m = input.trim() ? matchAnswer(s.indexes[i], input) : null;
  let g: Guess;
  if (m) {
    const a = q.answers[m.idx];
    const gr = gradeOf(a);
    g = { input, idx: m.idx, grade: gr, points: GRADE_INFO[gr].points, fuzzy: !m.exact, timedOut };
  } else if (extra) {
    const gr = extra.a.tier;
    g = { input: extra.typed, idx: null, grade: gr, points: GRADE_INFO[gr].points, fuzzy: normalize(extra.typed) !== normalize(extra.a.answer), timedOut, extra: extra.a };
  } else {
    g = { input, idx: null, grade: 'miss', points: 0, fuzzy: false, timedOut };
  }
  s.p.guesses.push(g);
  s.p.startedAt = null;
  delete s.p.fails;
  persist();
  if (s.p.guesses.length >= s.questions.length && s.mode !== 'unlimited') {
    recordResult({ day: s.p.day, score: totalScore(s), grades: s.p.guesses.map((x) => x.grade), live: s.p.live });
  }
  sfx.grade(g.grade);
  renderReveal(i, true, from);
}

// ---------- reveal ----------

/** Your answer text flies from the input into your row on the ladder. */
function launch(from: DOMRect | undefined, text: string): boolean {
  if (!from || !text || reducedMotion()) return false;
  const to = world.answerRect();
  const f = document.createElement('div');
  f.className = 'launch';
  f.textContent = `“${text}”`;
  f.style.left = `${from.left - 2}px`;
  f.style.top = `${from.top + from.height / 2 - 14}px`;
  document.body.appendChild(f);
  const dx = to.left - from.left - 6;
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  world.root.classList.add('ans-hidden');
  const a = f.animate(
    [
      { transform: 'translate(0, 0) scale(1)' },
      { transform: `translate(${dx * 0.35}px, ${dy * 0.6}px) scale(0.92)`, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.8)`, backgroundColor: 'rgba(28, 41, 66, 0)', borderColor: 'rgba(141, 180, 255, 0)' },
    ],
    { duration: 380, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
  );
  a.onfinish = () => {
    world.root.classList.remove('ans-hidden');
    f.remove();
  };
  return true;
}

function renderReveal(i: number, animate = false, from?: DOMRect) {
  const s = session!;
  const q = s.questions[i];
  const g = s.p.guesses[i];
  const a: Answer | null = g.idx !== null ? q.answers[g.idx] : (g.extra ?? null);
  const info = GRADE_INFO[g.grade];
  const last = i >= s.questions.length - 1;
  const before = totalScore(s, i);
  const after = before + g.points;
  const typed = g.input.trim();
  const shown = typed || (a?.answer ?? '');
  const why =
    g.grade === 'miss'
      ? typed
        ? `Last guess: <s>${esc(typed)}</s>`
        : ''
      : g.extra
        ? 'New answer, accepted by the judge.'
        : g.grade === 'gem' && a && (a.gem_reason || a.note)
          ? `${g.fuzzy ? `Read as ${a.answer}. ` : ''}${a.gem_reason || a.note}`
          : a && g.fuzzy
          ? `Read as ${a.answer}.`
          : '';
  const places = rankFor(before) - rankFor(after);
  const miss = g.grade === 'miss';
  world.setMode('play');
  world.setLines(before);
  app.innerHTML = `<main class="screen play reveal g-${g.grade}">
    ${hud(s, i, animate ? before : after, animate ? i : -1)}
    <section class="readout" aria-live="polite">
      <div class="ro-panel">
        <p class="ro-k"><span>Round ${pad2(i + 1)}<i>/${pad2(s.questions.length)}</i></span><span>${esc(sessionLabel(s))}</span></p>
        ${miss ? '<p class="ro-ans miss">Time’s up</p>' : `<p class="ro-ans">“${esc(shown)}”</p>`}
        <p class="ro-tier">${tierName(g.grade)}<span class="ro-pts">+${g.points}<i> pts</i></span>${places > 0 ? `<span class="ro-up">↑${places} place${places === 1 ? '' : 's'}</span>` : miss ? '<span class="ro-up">rank held</span>' : ''}</p>
        ${why ? `<p class="ro-why">${miss ? why : esc(why)}</p>` : ''}
      </div>
      <p class="sr-only">${esc(info.name)}. ${g.points ? `Plus ${g.points} points.` : 'No points.'} Rank ${rankFor(after)}.</p>
    </section>
    <div class="fill"></div>
    <footer class="dock">
      <button class="btn next${animate ? ' ghost' : ' primary'}"><span class="next-l">${animate ? 'Skip' : last ? 'See results' : 'Next prompt'}</span><span class="kbd" aria-hidden="true">↵</span></button>
    </footer>
  </main>`;
  wireCommon(app);
  const main = app.querySelector<HTMLElement>('main')!;
  const nextBtn = app.querySelector<HTMLButtonElement>('.next')!;
  world.setAnswer(miss ? '' : shown);
  /** after the final answer the void compresses and the card steps aside so test stays in sight */
  const compressUp = (animate: boolean) => {
    if (!main.isConnected || world.busy) return;
    const above = world.compressVoid(animate);
    if (above === null) return;
    const ro = main.querySelector<HTMLElement>('.readout')!;
    const hudEl = main.querySelector<HTMLElement>('.hud');
    const base = (ro.offsetParent ?? main).getBoundingClientRect().top + ro.offsetTop;
    const anchor = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--anchor')) || window.innerHeight * 0.7;
    const room = base - (hudEl ? hudEl.getBoundingClientRect().bottom : 0) - 8;
    const lift = Math.max(0, Math.min(base + ro.offsetHeight - (anchor - above) + 6, room));
    if (lift < 1) return;
    main.style.setProperty('--lift', `${Math.round(lift)}px`);
    main.classList.add('lifted');
  };
  const landed = () => {
    main.classList.add('landed');
    nextBtn.classList.remove('ghost');
    nextBtn.classList.add('primary');
    nextBtn.querySelector('.next-l')!.textContent = last ? 'See results' : 'Next prompt';
    const pip = app.querySelectorAll<HTMLElement>('.pips i')[i];
    if (pip) {
      pip.className = `g-${g.grade} pop`;
    }
    paintHud(after);
    if (last) world.setReveal(true);
    if (document.activeElement === document.body || document.activeElement === nextBtn) nextBtn.focus({ preventScroll: true });
    // a beat to take in the landing, then the void compresses
    if (last) window.setTimeout(() => compressUp(true), reducedMotion() ? 0 : 520);
  };
  if (animate) {
    const flying = launch(from, miss ? '' : shown);
    world.climb(before, after, g.grade, {
      delay: flying ? 400 : 160,
      onTick: paintHud,
      onLand: landed,
    });
  } else {
    world.setScore(after);
    main.classList.add('landed', 'instant');
    if (last) world.setReveal(true);
    if (last) compressUp(false);
  }
  let leaving = false;
  const next = () => {
    if (leaving) return;
    // first press during the climb just lands it
    if (world.busy) return world.finish();
    leaving = true;
    sfx.click();
    if (last) renderResults();
    else renderAsk(0.04);
  };
  nextBtn.addEventListener('click', next);
  // a held Enter auto-repeats clicks on a focused button: don't let it skip rounds
  nextBtn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
  });
  const shownAt = Date.now();
  setKeys((e) => {
    if (e.key !== 'Enter' || e.repeat || modalRoot.innerHTML || Date.now() - shownAt < 400) return;
    if (e.target instanceof HTMLButtonElement) return; // the button's own click handles it
    e.preventDefault();
    next();
  });
  window.scrollTo(0, 0);
  if (!animate) nextBtn.focus({ preventScroll: true });
}

// ---------- results ----------

const CHIP_CAP = 80;

function fullList(q: Question, g: Guess): string {
  const hitIdx = g.idx;
  const extra = g.extra;
  const groups = GRADE_ORDER.map((gr) => {
    const add = extra && extra.tier === gr ? `<li class="you"${extra.note ? ` data-tip="${esc(extra.note)}" tabindex="0"` : ''}>${esc(extra.answer)}<span class="new">new</span></li>` : '';
    const inTier = q.answers.map((a, idx) => ({ a, idx })).filter(({ a }) => gradeOf(a) === gr);
    if (!inTier.length && !add) return '';
    // the notes live in tooltips: the open round is a dense board of chips, not a page of prose
    // scraped lists run to thousands: show the first CHIP_CAP (plus your hit) and count the rest
    const shown = inTier.filter(({ idx }, i) => i < CHIP_CAP || idx === hitIdx);
    const hidden = inTier.length - shown.length;
    const items =
      add +
      shown
        .map(({ a, idx }) => {
          const tip = gr === 'gem' ? a.gem_reason || a.note : a.note;
          return `<li${idx === hitIdx ? ' class="you"' : ''}${tip ? ` data-tip="${esc(tip)}" tabindex="0"` : ''}>${esc(a.answer)}</li>`;
        })
        .join('') +
      (hidden ? `<li class="more">+${hidden} more</li>` : '');
    const n = inTier.length + (add ? 1 : 0);
    return `<div class="tier g-${gr}"><h4>${tierName(gr)}<span class="tc">${n}</span><span class="pts">${GRADE_INFO[gr].points} pts</span></h4><ul>${items}</ul></div>`;
  }).join('');
  return `<div class="tiers">${groups}</div>`;
}

/**
 * Rating after each round on a linear rating axis, with the landmarks it passed (or is chasing) drawn as
 * dashed lines. Plot coordinates are percent: the svg stretches, the labels are html so they don't.
 */
function climbChart(s: Session): string {
  const n = s.questions.length;
  const ratings = [ratingFor(0)];
  let cum = 0;
  for (const g of s.p.guesses) ratings.push(ratingFor((cum += g.points)));
  const lo = Math.floor(ratings[0] / 500) * 500;
  const top = Math.max(...ratings);
  const hi = Math.max(lo + 500, Math.ceil((top + 60) / 500) * 500);
  const step = hi - lo <= 2500 ? 500 : 1000;
  const x = (k: number) => (100 * (k + 0.5)) / (n + 1);
  const y = (r: number) => (1 - (r - lo) / (hi - lo)) * 100;
  const f = (v: number) => v.toFixed(2);
  let grid = '';
  for (let r = lo; r <= hi; r += step) grid += `<span class="c-grid" style="top:${f(y(r))}%"><span>${r}</span></span>`;
  let vgrid = '';
  for (let k = 0; k <= n; k++) vgrid += `<i class="c-v" style="left:${f(x(k))}%"></i>`;
  // landmarks: the highest one reached first, then the next one up, then the rest; never two labels too close
  const inRange = LANDMARKS.filter((l) => l.rating > lo && l.rating < hi).sort((a, b) => b.rating - a.rating);
  const reached = inRange.filter((l) => l.rating <= top);
  const ahead = inRange.filter((l) => l.rating > top).reverse();
  const order = [...reached.slice(0, 1), ...ahead.slice(0, 1), ...reached.slice(1), ...ahead.slice(1)];
  const picked: typeof LANDMARKS = [];
  for (const l of order) {
    if (picked.length >= 3) break;
    if (picked.every((p) => Math.abs(y(p.rating) - y(l.rating)) >= 13)) picked.push(l);
  }
  const lms = picked
    .map(
      (l, j) =>
        `<span class="c-lm lm-${l.id}${l.rating <= top ? ' got' : ''}${j === 2 ? ' x3' : ''}" style="top:${f(y(l.rating))}%"><span><b>${esc(l.name)}</b> ${l.rating}</span></span>`,
    )
    .join('');
  const pts = ratings.map((r, k) => `${f(x(k))},${f(y(r))}`);
  const dots = s.p.guesses
    .map((g, k) => `<i class="c-dot g-${g.grade}" style="left:${f(x(k + 1))}%;top:${f(y(ratings[k + 1]))}%"></i>`)
    .join('');
  let c = 0;
  const cols = s.p.guesses
    .map((g, k) => {
      c += g.points;
      return `<a class="c-col" href="#round-${k + 1}" style="left:${f(x(k + 1))}%;width:${f(100 / (n + 1))}%" aria-label="Round ${k + 1}: ${esc(GRADE_INFO[g.grade].name)}, ${g.points} points, rating ${ratings[k + 1]}, rank ${rankFor(c)}. Show answers."><span class="c-x">R${k + 1}</span><span class="c-p g-${g.grade}">${ratings[k + 1]}</span></a>`;
    })
    .join('');
  return `<figure class="chart">
    <div class="chart-plot">
      ${grid}${vgrid}${lms}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path class="c-area" d="M${pts[0]} L${pts.slice(1).join(' L')} L${f(x(n))},100 L${f(x(0))},100 Z"/>
        <path class="c-line" d="M${pts[0]} L${pts.slice(1).join(' L')}"/>
      </svg>
      <i class="c-dot start" style="left:${f(x(0))}%;top:${f(y(ratings[0]))}%"></i>
      ${dots}
      <span class="c-x0" style="left:${f(x(0))}%">start<b>${ratings[0]}</b></span>
      ${cols}
    </div>
  </figure>`;
}

function bandRange(b: (typeof BANDS)[number]): string {
  const j = BANDS.indexOf(b);
  const hi = j <= 0 ? MAX_SCORE : BANDS[j - 1].min - 5;
  return b.min === hi ? `${hi}` : `${b.min}–${hi}`;
}

function renderResults() {
  stopTimer();
  const s = session!;
  const score = totalScore(s);
  const band = bandFor(score);
  const grades = s.p.guesses.map((g) => g.grade);
  const text = shareText(sessionLabel(s), score, grades);
  if (s.p.guesses.length) sfx.done(score / MAX_SCORE);
  world.setMode('results');
  world.setLines(null);
  world.setScore(score);
  world.setReveal(true);
  world.compressVoid(false);
  world.setAnswer('');
  let run = 0;
  const rows = s.questions
    .map((q, i) => {
      const g = s.p.guesses[i];
      const a = g.idx !== null ? q.answers[g.idx] : (g.extra ?? null);
      const mine = a
        ? esc(a.answer)
        : g.input.trim()
          ? `<s>${esc(g.input.trim())}</s>`
          : '<span class="muted">No answer</span>';
      const places = rankFor(run) - rankFor(run + g.points);
      run += g.points;
      return `<details class="round g-${g.grade}" id="round-${i + 1}" style="--pf:${(g.points / GRADE_INFO.gem.points).toFixed(2)};--i:${i}">
        <summary>
          <span class="rd-n">${pad2(i + 1)}</span>
          <span class="rd-a">${mine}</span>
          <span class="rd-t">${tierName(g.grade)}</span>
          <span class="rd-pts">+${g.points}</span>
          <span class="rd-d${places > 0 ? ' up' : ''}" aria-label="${places > 0 ? `${places} places up` : 'rank held'}">${delta(places)}</span>
          <span class="rd-x" aria-hidden="true"></span>
        </summary>
        <div class="rd-body">
          <p class="rd-q">${esc(q.prompt)}<span class="count">${q.answers.length} accepted</span></p>
          ${fullList(q, g)}
        </div>
      </details>`;
    })
    .join('');
  const when = s.mode === 'unlimited' ? 'Unlimited' : `Daily #${s.p.day} · ${fmtDate(dateForDay(s.p.day))}`;
  const rank = rankFor(score);
  const hits = grades.filter((g) => g !== 'miss').length;
  app.innerHTML = `<main class="screen results enter">
    <header class="topbar">
      <button class="brand" data-act="home" aria-label="Battallion home">Battallion<span>/ match report</span></button>
      <button class="icon-btn" data-act="menu" aria-label="Menu">${ICON_MENU}</button>
    </header>
    <section class="report reg">
      <p class="rp-k"><span>${esc(when)}</span><span class="ok">Complete</span></p>
      <div class="rp-metrics">
        <div class="m m-score"><span class="k">Score</span><p class="big-score" aria-label="${score} of ${MAX_SCORE} points"><span class="num">${score}</span><span class="of">/${MAX_SCORE}</span></p><span class="score-track" aria-hidden="true" style="--fill:${((100 * score) / MAX_SCORE).toFixed(1)}%"></span></div>
        <div class="m m-rank${rank === 1 ? ' top' : ''}"><span class="k">Final rank</span><b class="num">#${rank}</b><span class="d">${rank === 1 ? 'top of the ladder' : `↑${rankFor(0) - rank} places`}</span></div>
        <div class="m m-rt"><span class="k">Rating</span><b class="num">${ratingFor(score)}</b><span class="d">+${ratingFor(score) - ratingFor(0)} from ${ratingFor(0)}</span></div>
      </div>
      <div class="band">
        <p class="band-h"><b>${esc(band.title)}</b><span class="range">${bandRange(band)} pts</span><span class="hits">${hits}/${grades.length} on the list</span></p>
        <p class="band-line">${esc(band.line)}</p>
      </div>
      <div class="share-row">
        <button class="btn primary share">Copy result</button>
        ${s.mode === 'unlimited' ? '<button class="btn" data-act="unlimited">Play again</button>' : '<button class="btn" data-act="unlimited">Unlimited</button>'}
      </div>
      <pre class="share-preview" hidden>${esc(text)}</pre>
      ${onLadder(s) ? '<div class="lb" aria-live="polite"></div>' : ''}
    </section>
    <section class="block">
      <h2 class="sect"><span class="sn">01</span>Rating climb<span class="sr">rating by round</span></h2>
      ${climbChart(s)}
    </section>
    <section class="block">
      <h2 class="sect"><span class="sn">02</span>Round log</h2>
      <div class="rl-head" aria-hidden="true"><span>Rnd</span><span>Your answer</span><span>Tier</span><span>Pts</span><span>Rank Δ</span><span></span></div>
      <div class="rounds">${rows}</div>
    </section>
    <footer class="foot">
      <nav class="links"><button data-act="archive">Archive</button><button data-act="stats">Stats</button><button data-act="help">How to play</button></nav>
      ${s.mode !== 'unlimited' ? '<p>Next set at midnight New York time.</p>' : ''}
    </footer>
  </main>`;
  wireCommon(app);
  setKeys(null);
  countUp(app.querySelector<HTMLElement>('.big-score .num')!, 0, score, 900, 150);
  paintLadderSlot();
  app.querySelector('.share')!.addEventListener('click', () => copy(text));
  app.querySelectorAll<HTMLAnchorElement>('.c-col').forEach((el) =>
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const d = app.querySelector<HTMLDetailsElement>(el.getAttribute('href')!);
      if (!d) return;
      d.open = true;
      d.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      d.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
    }),
  );
  window.scrollTo(0, 0);
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) app.querySelector<HTMLElement>('.share-preview')?.removeAttribute('hidden');
    toast(ok ? 'Copied to clipboard' : 'Copy failed: select the text below');
  }
}

// ---------- players & accounts ----------

/** who's signed in: undefined while it loads, null when signed out */
let me: Me | null | undefined = authSession() ? undefined : null;

const ICON_PERSON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="3.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.2 19.4c1.2-3 3.8-4.6 6.8-4.6s5.6 1.6 6.8 4.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const accountLabel = () => (me?.nick ? esc(me.nick) : me ? 'Account' : 'Sign in');
/** The home screen's top-right profile button: avatar (or initial, or a person icon) and the nickname. */
function accountButton() {
  const initial = me?.nick ? esc(me.nick.replace(/[^A-Za-z0-9]/g, '').charAt(0).toUpperCase()) : '';
  const face = initial ? `<span class="init">${initial}</span>` : ICON_PERSON;
  const pic = me?.avatar ? `<img src="${esc(me.avatar)}" alt="" referrerpolicy="no-referrer" decoding="async" />` : '';
  return `<span class="av">${face}${pic}</span>${me === undefined ? '' : `<span class="nm">${accountLabel()}</span>`}`;
}
function paintAccountLink() {
  app.querySelectorAll<HTMLElement>('.acct-btn').forEach((b) => {
    b.innerHTML = accountButton();
    b.setAttribute('aria-label', me?.nick ? `Account: ${me.nick}` : me ? 'Account' : 'Sign in');
    b.classList.toggle('in', !!me);
    b.classList.toggle('pic', !!me?.avatar);
    // a broken or expired picture falls back to the initial or icon underneath
    b.querySelector('img')?.addEventListener('error', (e) => (e.currentTarget as HTMLElement).remove());
  });
}

const boards = new Map<number, { at: number; players: PlayerScore[] }>();
let boardDay = 0;

/** The day's signed-in players into the ladder (your own row is the "You" row). null: none (Unlimited). */
function showPlayers(day: number | null, maxAge = 60_000) {
  boardDay = day ?? 0;
  if (!day) return world.setPlayers([]);
  const apply = (ps: PlayerScore[]) => {
    if (boardDay !== day) return;
    const mine = me?.nick ? nickKey(me.nick) : null;
    world.setPlayers(ps.filter((p) => nickKey(p.nick) !== mine));
  };
  const hit = boards.get(day);
  if (hit) apply(hit.players);
  if (hit && Date.now() - hit.at < maxAge) return;
  // mark it fresh now so a burst of calls makes one request
  boards.set(day, { at: Date.now(), players: hit?.players ?? [] });
  void fetchBoard(day).then((ps) => {
    boards.set(day, { at: Date.now(), players: ps });
    apply(ps);
  });
}

/** Only a finished daily set, on its own day, goes on the ladder. */
const onLadder = (s: Session) => s.mode === 'daily' && s.p.day === todayNumber() && s.p.guesses.length >= s.questions.length;

const ICON_DISCORD = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.6 5.3A18 18 0 0 0 15.2 4l-.6 1.1a16.6 16.6 0 0 0-5.2 0L8.8 4a18 18 0 0 0-4.4 1.3C1.6 9.4.9 13.4 1.2 17.4a18 18 0 0 0 5.4 2.7l1.2-1.8a11.6 11.6 0 0 1-1.8-.9l.4-.3a12.9 12.9 0 0 0 11.2 0l.4.3c-.6.4-1.2.7-1.8.9l1.2 1.8a18 18 0 0 0 5.4-2.7c.4-4.6-.7-8.6-3.2-12.1ZM8.5 15c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1Zm7 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1Z"/></svg>`;
const ICON_GOOGLE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.6 12.3c0-.8-.1-1.5-.2-2.3H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.8h3.6c2.1-1.9 3.3-4.8 3.3-8.1Z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.8c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.9A11 11 0 0 0 12 23Z"/><path fill="#FBBC05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7H2.1a11 11 0 0 0 0 10l3.7-2.9Z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7l3.7 2.9C6.7 7.3 9.1 5.4 12 5.4Z"/></svg>`;

function openSignIn(forToday: boolean) {
  openModal(
    forToday ? 'Add to leaderboard' : 'Sign in',
    `<p>${forToday ? 'Sign in, pick a nickname, and today’s score goes on the ladder with the teams.' : 'Sign in to put your daily scores on the ladder under a nickname.'}</p>
    <div class="signin">
      <button class="btn wide prov" data-signin="discord">${ICON_DISCORD}<span>Continue with Discord</span></button>
      <button class="btn wide prov" data-signin="google">${ICON_GOOGLE}<span>Continue with Google</span></button>
    </div>
    <p class="small">We keep the account id the provider gives us, your profile picture’s URL and the nickname you pick. No email, no name.</p>`,
    undefined,
    'narrow',
  );
  modalRoot.querySelectorAll<HTMLButtonElement>('[data-signin]').forEach((b) =>
    b.addEventListener('click', () => {
      b.disabled = true;
      signIn(b.dataset.signin as Provider, forToday ? todayNumber() : undefined);
    }),
  );
}

function openNick(first: boolean, then?: () => void) {
  const close = openModal(
    first ? 'Pick a nickname' : 'Change nickname',
    `<p>${first ? 'This is the name your row wears on the ladder, among the teams.' : 'Your row on today’s ladder takes the new name.'}</p>
    <form class="nick-form" autocomplete="off" novalidate>
      <input name="nick" type="text" maxlength="20" value="${esc(me?.nick ?? '')}" placeholder="Nickname" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Nickname" />
      <p class="nick-err" aria-live="polite"><span class="k">2–20 characters: letters, numbers, spaces, _ . -</span></p>
      <p class="nick-link" hidden>Is this you? Log in with your existing account to link: <button type="button" data-link="discord">Discord</button> · <button type="button" data-link="google">Google</button></p>
      <button class="btn primary wide" type="submit">Save</button>
    </form>`,
    undefined,
    'narrow',
  );
  const form = modalRoot.querySelector<HTMLFormElement>('.nick-form')!;
  const input = form.querySelector<HTMLInputElement>('input')!;
  const err = form.querySelector<HTMLElement>('.nick-err')!;
  const btn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  // the name is someone's: maybe yours, under the other sign-in. Log in with that one and the two join up.
  const linkLine = form.querySelector<HTMLElement>('.nick-link')!;
  linkLine.querySelectorAll<HTMLButtonElement>('[data-link]').forEach((b) =>
    b.addEventListener('click', async () => {
      linkLine.querySelectorAll<HTMLButtonElement>('[data-link]').forEach((x) => (x.disabled = true));
      const r = await startLink(b.dataset.link as Provider, 'them');
      if (r.error) {
        err.textContent = `Couldn’t start that: ${r.error}.`;
        linkLine.querySelectorAll<HTMLButtonElement>('[data-link]').forEach((x) => (x.disabled = false));
      }
    }),
  );
  input.addEventListener('input', () => (linkLine.hidden = true));
  input.focus();
  input.select();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    linkLine.hidden = true;
    const bad = nickProblem(input.value);
    if (bad) {
      err.textContent = bad;
      return;
    }
    btn.disabled = input.disabled = true;
    btn.textContent = 'Saving';
    const r = await saveNick(input.value);
    btn.disabled = input.disabled = false;
    btn.textContent = 'Save';
    if ('error' in r) {
      err.textContent = r.error;
      linkLine.hidden = !r.taken;
      input.focus();
      return;
    }
    if (me) {
      me.nick = r.nick;
      if (me.today) me.today.nick = r.nick;
    }
    boards.clear();
    close();
    toast(first ? `You’re ${r.nick}` : `Now ${r.nick}`);
    showPlayers(boardDay || null, 0);
    then?.();
    paintLadderSlot();
  });
}

function openAccount() {
  if (!me) return me === null ? openSignIn(false) : toast('Still signing you in');
  const name = (p: Provider) => (p === 'discord' ? 'Discord' : 'Google');
  const missing = (['discord', 'google'] as Provider[]).filter((p) => !me!.providers.includes(p));
  openModal(
    'Account',
    `<p>Signed in with ${name(me.provider)}${me.nick ? ` as <b class="acct-nick">${esc(me.nick)}</b>` : ', no nickname yet'}.</p>
    ${me.today ? `<p class="small">On today’s ladder with ${me.today.score} points.</p>` : '<p class="small">Finish today’s set and it goes on the ladder automatically.</p>'}
    <div class="acct-provs" aria-label="Linked sign-ins">${(['discord', 'google'] as Provider[])
      .map((p) => `<span class="acct-prov${me!.providers.includes(p) ? ' on' : ''}">${p === 'discord' ? ICON_DISCORD : ICON_GOOGLE}<span>${name(p)}</span>${me!.providers.includes(p) ? '<i>linked</i>' : ''}</span>`)
      .join('')}</div>
    <div class="signin">
      <button class="btn wide" data-acct="nick">${me.nick ? 'Change nickname' : 'Pick a nickname'}</button>
      ${missing.map((p) => `<button class="btn wide prov" data-acct-link="${p}">${p === 'discord' ? ICON_DISCORD : ICON_GOOGLE}<span>Link ${name(p)}</span></button>`).join('')}
      <button class="btn wide ghost" data-acct="out">Sign out</button>
    </div>`,
    undefined,
    'narrow',
  );
  modalRoot.querySelector('[data-acct="nick"]')!.addEventListener('click', () => (me?.nick ? openNick(false) : openNick(true, afterNick)));
  modalRoot.querySelectorAll<HTMLButtonElement>('[data-acct-link]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await startLink(b.dataset.acctLink as Provider, 'me');
      if (r.error) {
        b.disabled = false;
        toast(`Couldn’t link: ${r.error}`);
      }
    }),
  );
  modalRoot.querySelector('[data-acct="out"]')!.addEventListener('click', () => {
    signOut();
    me = null;
    modalRoot.querySelector<HTMLElement>('[data-close]')?.click();
    toast('Signed out');
    showPlayers(boardDay || null, 0);
    paintLadderSlot();
  });
}

let submitting = false;
let submitError = '';

/** The results screen's ladder line: a button when signed out, otherwise today's entry (submitted on sight). */
function paintLadderSlot() {
  paintAccountLink(); // the home link's label follows who's signed in
  const el = app.querySelector<HTMLElement>('.results .lb');
  const s = session;
  if (!el || !s || !onLadder(s)) return;
  let html = '';
  if (me === undefined) html = '<p class="lb-k">Checking the ladder…</p>';
  else if (me === null) html = `<button class="btn lb-add">Add to leaderboard</button><p class="lb-k">Sign in and your score goes on today’s ladder with the teams.</p>`;
  else if (!me.nick) html = `<button class="btn lb-nick">Pick a nickname</button><p class="lb-k">Then your score goes on today’s ladder.</p>`;
  else if (me.today) html = `<p class="lb-ok"><i aria-hidden="true"></i>On today’s ladder as <b>${esc(me.today.nick)}</b><span class="lb-pts">${me.today.score} pts</span></p><button class="lb-link" data-act="account">Account</button>`;
  else if (submitting) html = `<p class="lb-k">Adding <b>${esc(me.nick)}</b> to today’s ladder…</p>`;
  else if (submitError) html = `<p class="lb-err">Couldn’t add it: ${esc(submitError)}</p><button class="btn lb-retry">Try again</button>`;
  el.innerHTML = html;
  el.querySelector('.lb-add')?.addEventListener('click', () => openSignIn(true));
  el.querySelector('.lb-nick')?.addEventListener('click', () => openNick(true, afterNick));
  el.querySelector('.lb-retry')?.addEventListener('click', () => {
    submitError = '';
    void submitToday();
  });
  wireCommon(el);
  if (me && me.nick && !me.today && !submitting && !submitError) void submitToday();
}

/** Put today's finished set on the ladder under your nickname. The server re-grades it. */
async function submitToday() {
  const s = session;
  if (!s || !onLadder(s) || !me?.nick || me.today || submitting) return;
  submitting = true;
  paintLadderSlot();
  const body = {
    day: s.p.day,
    ids: s.p.ids,
    guesses: s.p.guesses.map((g) => ({ input: g.input, ...(g.extra ? { extra: { answer: g.extra.answer, tier: g.extra.tier } } : {}) })),
  };
  let r: Awaited<ReturnType<typeof submitDay>> = { error: 'judge unavailable', status: 0 };
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await judgeToken('daily', attempt > 0);
    if (!token) break;
    r = await submitDay({ ...body, token });
    if (!('error' in r) || r.status !== 401) break;
  }
  submitting = false;
  if ('error' in r) {
    if (r.status === 401 && !authSession()) me = null;
    submitError = r.error;
  } else if (me) {
    me.today = { nick: r.nick, score: r.score };
    clearPendingSubmit();
    if (!r.already) toast('You’re on today’s ladder');
    boards.delete(s.p.day);
  }
  paintLadderSlot();
}

/** Signed in with a nickname: if you left to sign in from today's results, take you back there. */
function afterNick() {
  const d = pendingSubmit();
  if (!d) return;
  clearPendingSubmit();
  const today = todayNumber();
  const prog = loadProgress(today);
  if (d !== today || !prog || prog.guesses.length < prog.ids.length) return;
  if (!(session && onLadder(session))) {
    closeModal();
    startDay(today, 'daily');
  } else paintLadderSlot();
}

const closeModal = () => modalRoot.querySelector<HTMLElement>('.modal-head [data-close]')?.click();

async function loadMe(justSignedIn: boolean) {
  try {
    me = await fetchMe();
  } catch {
    me = null;
    if (justSignedIn) toast('Signed in, but the server didn’t answer. Refresh to retry.');
    paintLadderSlot();
    return;
  }
  paintLadderSlot();
  if (boardDay) showPlayers(boardDay, 0);
  if (!me) return;
  if (!me.nick) {
    if (justSignedIn || pendingSubmit()) openNick(true, afterNick);
    return;
  }
  if (justSignedIn) toast(`Signed in as ${me.nick}`);
  afterNick();
}

// ---------- boot ----------

async function boot() {
  // real team names for the ladder: nice to have, never blocks the game
  const teams = fetch(`${import.meta.env.BASE_URL}data/teams.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { teams?: Team[] } | null) => d?.teams ?? [])
    .catch(() => [] as Team[]);
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/questions.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { questions: Question[]; days?: Record<string, string[]> };
    pool = data.questions.map(playable);
    byId = new Map(pool.map((q) => [q.id, q]));
    frozenDays = data.days ?? {};
    world.setTeams(await teams);
  } catch (e) {
    app.innerHTML = `<main class="screen home"><section class="hero"><h1 class="wordmark">Battallion</h1><p class="err">Couldn't load today's prompts (${esc(String(e))}). Check your connection and refresh.</p></section></main>`;
    return;
  }
  // back from signing in: #auth=<session> (or #auth_error=<why>) in the address bar
  const auth = takeAuthFromUrl();
  if (auth && !('error' in auth)) me = undefined;
  // a refresh mid-game drops you straight back in (the clock kept running)
  const t = todayNumber();
  const prog = loadProgress(t);
  if (prog && prog.guesses.length < prog.ids.length && (prog.guesses.length > 0 || prog.startedAt !== null)) {
    startDay(t, 'daily');
  } else {
    goHome();
    if (!seenHelp() && !auth) openHelp();
  }
  if (auth && 'error' in auth) toast(authErrorText(auth.error, auth.link));
  if (auth && 'linkProof' in auth) return void finishLink(auth.linkProof);
  if (authSession()) void loadMe(!!auth && 'signedIn' in auth);
}

function authErrorText(why: string, link: boolean) {
  if (!link) return why === 'cancelled' ? 'Sign-in cancelled' : `Sign-in failed (${why})`;
  if (why === 'cancelled') return 'Linking cancelled';
  if (why === 'link_expired' || why === 'expired') return 'That link expired. Try again';
  return `Linking failed (${why})`;
}

/** Back from logging in with the other account: join the two, then carry on as the joined account. */
async function finishLink(proof: string) {
  const r = await redeemLink(proof);
  boards.clear();
  if ('error' in r) toast(r.error === 'expired' ? 'That link expired. Try again' : r.error === 'mismatch' ? 'Linking failed (signed in as someone else)' : `Linking failed (${r.error})`);
  else if (r.result === 'linked') toast(r.nick ? `Linked. You’re ${r.nick}` : 'Linked');
  else if (r.result === 'same') toast('Already linked to this account');
  else toast(r.nick ? `Signed in as ${r.nick}` : 'Signed in');
  if (authSession()) await loadMe(false);
  else {
    me = null;
    paintLadderSlot();
  }
}

// Instant floating tooltip for answer chips (especially champion reasons)
(() => {
  const tipEl = document.createElement('div');
  tipEl.className = 'chip-tip';
  tipEl.setAttribute('role', 'tooltip');
  document.body.appendChild(tipEl);
  let active: HTMLElement | null = null;

  function show(target: HTMLElement) {
    const text = target.getAttribute('data-tip');
    if (!text) return hide();
    active = target;
    tipEl.textContent = text;
    const tc = getComputedStyle(target).getPropertyValue('--tc').trim();
    if (tc) tipEl.style.setProperty('--tip-c', tc);
    else tipEl.style.removeProperty('--tip-c');
    tipEl.classList.add('on');
    const r = target.getBoundingClientRect();
    const tr = tipEl.getBoundingClientRect();
    const pad = 12;
    let left = r.left + r.width / 2 - tr.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - tr.width - pad, left));
    const above = r.top - tr.height - 8;
    const top = above >= pad ? above : Math.min(window.innerHeight - tr.height - pad, r.bottom + 8);
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  }

  function hide() {
    active = null;
    tipEl.classList.remove('on');
  }

  document.addEventListener('pointerover', (e) => {
    const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (el) show(el);
    else if (active) hide();
  });
  document.addEventListener('pointerout', (e) => {
    if (!active) return;
    const next = (e.relatedTarget as HTMLElement | null)?.closest?.('[data-tip]');
    if (next !== active) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (el) show(el);
  });
  document.addEventListener('focusout', () => hide());
  window.addEventListener('scroll', hide, { passive: true, capture: true });
})();

boot();
