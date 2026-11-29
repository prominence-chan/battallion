import '@fontsource-variable/inter';
import './style.css';
import {
  GRADE_INFO,
  MAX_SCORE,
  ROUNDS,
  ROUND_SECONDS,
  BANDS,
  bandFor,
  buildIndex,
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
} from './lib/core.ts';
import { World, rankFor, ratingFor } from './world.ts';
import { LANDMARKS, ratingOfRank, scoreAt } from './lib/ladder.ts';
import type { Team } from './lib/teams.ts';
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
      <dd>No. Case, punctuation, spaces, accents, a leading "the" and plurals are ignored, and small typos are forgiven on longer names. If we read your answer as something else, the result says so.</dd>
      <dt>What's a test answer?</dt>
      <dd>A clever answer that technically gets around the question: correct on a technicality. It scores a little, and most prompts don't have one.</dd>
      <dt>My answer is right but not on the list?</dt>
      <dd>Guesses that don't match get sent to an AI judge. Very occasionally, if it's sure the answer is correct, it accepts it as new and grades how obscure it is.</dd>
      <dt>Who decides the tiers?</dt>
      <dd>Tiers are hand-graded guesses at how many Battlecode players would think of each answer. Champion picks are chosen for being satisfying to land.</dd>
      <dt>Can I replay?</dt>
      <dd>The daily set is locked once you start: refreshing won't reroll it. Use Archive for past days or Unlimited for random practice rounds drawn from prompts that already went out.</dd>
      <dt>Who's on the ladder?</dt>
      <dd>Real team names from past MIT Battlecode, Cambridge, UNSW, Florent Code League and ByteFight ladders, about half of them from deep in the rankings, shuffled into one simulated season. The ratings are made up. The landmarks aren't (much): ${LANDMARKS.map((l) => `${esc(l.name)} at ${l.rating}`).join(', ')}.</dd>
      <dt>How does score turn into rating?</dt>
      <dd>On a curve that gets steeper near the top. You start at ${ratingFor(0)} (#${rankFor(0)}). A day of mostly finalist and one-shot answers lands around Pantheon; the last thousand or so rating points need champion picks.</dd>
      <dt>Is my data sent anywhere?</dt>
      <dd>Progress and stats live in your browser's local storage. Guesses that aren't close to a listed answer are sent to the judge to check.</dd>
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
  world.setAnswer('');
  world.setLines(done ? null : score);
  app.innerHTML = `<main class="screen home enter">
    <section class="hero">
      <p class="eyebrow"><span>#${today}</span><span>${fmtDate(dateForDay(today))}</span>${s.streak ? `<span>${s.streak}-day streak</span>` : ''}</p>
      <h1 class="wordmark">Battallion</h1>
      <p class="tag">Seven Battlecode prompts a day. The rarer your answer, the higher you climb.</p>
      <button class="btn primary big" data-act="daily">${label}</button>
      <nav class="links">
        <button data-act="unlimited">Unlimited</button>
        <button data-act="archive">Archive</button>
        <button data-act="stats">Stats</button>
        <button data-act="help">How to play</button>
      </nav>
    </section>
  </main>`;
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
  resume();
}

function resume() {
  const s = session!;
  const n = s.p.guesses.length;
  if (n >= s.questions.length) return renderResults();
  if (s.p.startedAt === null && n > 0) return renderReveal(n - 1);
  renderAsk();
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
    <div class="hud-mid"><div class="pips" role="img" aria-label="Round ${round + 1} of ${s.questions.length}">${pips}</div><span class="k">${s.mode === 'unlimited' ? 'Unlimited · ' : ''}${round + 1} / ${s.questions.length}</span></div>
    <div class="hud-stat right"><span class="k">Points</span><b class="h-score">${score}</b></div>
  </header>`;
}

function paintHud(score: number, rank = rankFor(score)) {
  const r = app.querySelector<HTMLElement>('.h-rank');
  const sc = app.querySelector<HTMLElement>('.h-score');
  const rs = `#${rank}`;
  const ss = String(Math.round(score));
  if (r && r.textContent !== rs) r.textContent = rs;
  if (sc && sc.textContent !== ss) sc.textContent = ss;
}

// ---------- judge ----------

const JUDGE_URL = 'https://q76wo44gmzyvpzvxqzsvgmzdhi0fxual.lambda-url.us-east-1.on.aws/';
type Verdict = { idx: number | null; extra?: Answer; note?: string };
const judged = new Map<string, Verdict>();

async function judgeGuess(qid: string, guess: string): Promise<Verdict> {
  const k = `${qid}\n${guess.toLowerCase()}`;
  const hit = judged.get(k);
  if (hit) return hit;
  const ctl = new AbortController();
  const t = window.setTimeout(() => ctl.abort(), 16000);
  try {
    const r = await fetch(JUDGE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ qid, guess }),
      signal: ctl.signal,
    });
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

function renderAsk() {
  const s = session!;
  const i = s.p.guesses.length;
  const q = s.questions[i];
  if (s.p.startedAt === null) {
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
    <section class="card prompt-card enter-card">
      ${q.category ? `<p class="meta">${esc(catLabel(q.category))}</p>` : ''}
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
  input.focus({ preventScroll: true });
  const tried = app.querySelector<HTMLElement>('.tried')!;
  const fix = app.querySelector<HTMLElement>('.fix')!;
  const btn = app.querySelector<HTMLButtonElement>('form button')!;
  const form = app.querySelector<HTMLFormElement>('form')!;
  const misses: string[] = [];
  let submitted = false;
  let checking = false;
  let badT = 0;
  const shake = () => {
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake', 'bad');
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
  const miss = (t: string) => {
    if (!misses.some((x) => x.toLowerCase() === t.toLowerCase())) misses.push(t);
    tried.innerHTML = `Not on the list: ${misses.map((x) => `<s>${esc(x)}</s>`).join(', ')}`;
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
    // nothing close by spelling: ask the judge whether it's one of the listed answers said differently.
    // the clock pauses while it thinks
    checking = true;
    const pausedAt = Date.now();
    input.disabled = btn.disabled = true;
    btn.textContent = 'Checking';
    fix.innerHTML = '<span class="k">Checking with the judge · clock paused</span>';
    clock.classList.add('paused');
    const v = await judgeGuess(q.id, t);
    const paused = Date.now() - pausedAt;
    deadline += paused;
    if (s.p.startedAt !== null) s.p.startedAt += paused;
    persist();
    checking = false;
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
  input.addEventListener('input', syncFilled);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!input.value.trim()) return shake();
    void submit(false);
  });
  const tick = () => {
    if (checking) return; // the clock is paused: don't drain the ring
    const left = Math.max(0, deadline - Date.now());
    const frac = left / (ROUND_SECONDS * 1000);
    arc.style.strokeDashoffset = String(RING * (1 - frac));
    const secs = String(Math.ceil(left / 1000));
    clock.classList.toggle('crit', left <= 5000);
    if (sec.textContent !== secs) sec.textContent = secs;
    if (left <= 0 && !checking) void submit(true);
  };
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
  persist();
  if (s.p.guesses.length >= s.questions.length && s.mode !== 'unlimited') {
    recordResult({ day: s.p.day, score: totalScore(s), grades: s.p.guesses.map((x) => x.grade), live: s.p.live });
  }
  renderReveal(i, true, from);
}

// ---------- reveal ----------

function answerNote(q: Question, g: Guess): string {
  const a: Answer | null = g.idx !== null ? q.answers[g.idx] : (g.extra ?? null);
  if (!a) return '';
  if (g.grade === 'gem') return a.gem_reason || a.note || '';
  return a.note ?? '';
}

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
        : 'No answer in time.'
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
      ${miss ? '<p class="ro-ans miss">Time’s up</p>' : `<p class="ro-ans">“${esc(shown)}”</p>`}
      <p class="ro-tier">${tierName(g.grade)}<span class="ro-pts">+${g.points}</span>${places > 0 ? `<span class="ro-up">${places} place${places === 1 ? '' : 's'} up</span>` : miss ? '<span class="ro-up">rank held</span>' : ''}</p>
      ${why ? `<p class="ro-why">${miss ? why : esc(why)}</p>` : ''}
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
    if (document.activeElement === document.body || document.activeElement === nextBtn) nextBtn.focus({ preventScroll: true });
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
  }
  let leaving = false;
  const next = () => {
    if (leaving) return;
    // first press during the climb just lands it
    if (world.busy) return world.finish();
    leaving = true;
    if (last) renderResults();
    else renderAsk();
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

function fullList(q: Question, g: Guess): string {
  const hitIdx = g.idx;
  const extra = g.extra;
  const groups = GRADE_ORDER.map((gr) => {
    const add = extra && extra.tier === gr ? `<li class="you" title="${esc(extra.note ?? '')}">${esc(extra.answer)}<span class="new">new</span></li>` : '';
    const inTier = q.answers.map((a, idx) => ({ a, idx })).filter(({ a }) => gradeOf(a) === gr);
    const reasoned = gr === 'gem' ? inTier.filter(({ a }) => a.gem_reason || a.note) : [];
    const items =
      add +
      inTier
        .filter((x) => !reasoned.includes(x))
        .map(({ a, idx }) => `<li class="${idx === hitIdx ? 'you' : ''}"${a.note ? ` title="${esc(a.note)}"` : ''}>${esc(a.answer)}</li>`)
        .join('');
    const why = reasoned
      .map(({ a, idx }) => `<p class="why"><b class="${idx === hitIdx ? 'you' : ''}">${esc(a.answer)}</b> ${esc(a.gem_reason || a.note || '')}</p>`)
      .join('');
    if (!items && !why) return '';
    return `<div class="tier"><h4>${tierName(gr)}<span class="pts">${GRADE_INFO[gr].points}</span></h4>${items ? `<ul>${items}</ul>` : ''}${why}</div>`;
  }).join('');
  return `<div class="tiers">${groups}</div>`;
}

/** Rank after each round on the ladder's own scale: #1001 at the bottom, #1 at the top. */
function climbChart(s: Session): string {
  const n = s.questions.length;
  // plot coordinates in percent; the svg stretches, labels are html so they don't
  const x = (k: number) => 4 + (k / n) * 92;
  const y = (score: number) => 4 + (1 - world.ladderPos(score)) * 92;
  // gridlines at a few ranks, and the two summit landmarks by name
  const grid = [
    { label: `#${rankFor(0)}`, yy: y(0) },
    { label: "#100", yy: y(scoreAt(ratingOfRank(100))) },
    { label: 'Pantheon', yy: y(scoreAt(3201)) },
    { label: 'test', yy: y(MAX_SCORE) },
  ];
  let cum = 0;
  let d = `M${x(0)} ${y(0).toFixed(2)}`;
  const pts: string[] = [];
  const cols: string[] = [];
  s.p.guesses.forEach((g, k) => {
    cum += g.points;
    const xx = x(k + 1);
    const yy = y(cum);
    d += ` L${xx.toFixed(2)} ${yy.toFixed(2)}`;
    pts.push(`<i class="c-dot g-${g.grade}" style="left:${xx.toFixed(2)}%;top:${yy.toFixed(2)}%"></i>`);
    cols.push(
      `<a class="c-col" href="#round-${k + 1}" style="left:${xx.toFixed(2)}%" aria-label="Round ${k + 1}: ${esc(GRADE_INFO[g.grade].name)}, ${g.points} points, rank ${rankFor(cum)}. Show answers."><span class="c-x">${k + 1}</span><span class="c-p g-${g.grade}">+${g.points}</span></a>`,
    );
  });
  return `<figure class="chart">
    <div class="chart-plot">
      ${grid.map((g) => `<span class="c-grid" style="top:${g.yy.toFixed(2)}%"><span>${g.label}</span></span>`).join('')}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="c-line" d="${d}" pathLength="1"/></svg>
      <i class="c-dot start" style="left:${x(0)}%;top:${y(0).toFixed(2)}%"></i>
      ${pts.join('')}
    </div>
    <div class="chart-x">${cols.join('')}</div>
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
  world.setMode('results');
  world.setLines(null);
  world.setScore(score);
  world.setAnswer('');
  const rows = s.questions
    .map((q, i) => {
      const g = s.p.guesses[i];
      const a = g.idx !== null ? q.answers[g.idx] : (g.extra ?? null);
      const note = answerNote(q, g);
      const mine = a
        ? esc(a.answer)
        : g.input.trim()
          ? `<s>${esc(g.input.trim())}</s>`
          : '<span class="muted">No answer</span>';
      return `<details class="round" id="round-${i + 1}">
        <summary>
          <div class="rd-main">
            <p class="rd-n">Round ${i + 1}</p>
            <p class="rd-q">${esc(q.prompt)}</p>
            <p class="rd-a"><span class="mine">${mine}</span>${tierName(g.grade)}</p>
            ${note && g.grade !== 'gem' ? `<p class="rd-note">${esc(note)}</p>` : ''}
          </div>
          <span class="rd-pts g-${g.grade}">+${g.points}</span>
          <span class="rd-more" aria-hidden="true">All answers</span>
        </summary>
        ${q.blurb ? `<p class="blurb">${esc(q.blurb)}</p>` : ''}
        ${fullList(q, g)}
        <p class="count">${q.answers.length} accepted answers</p>
      </details>`;
    })
    .join('');
  const when = s.mode === 'unlimited' ? 'Unlimited' : `#${s.p.day} · ${fmtDate(dateForDay(s.p.day))}`;
  const rank = rankFor(score);
  app.innerHTML = `<main class="screen results enter">
    <header class="topbar">
      <button class="brand" data-act="home" aria-label="Battallion home">Battallion</button>
      <button class="icon-btn" data-act="menu" aria-label="Menu">${ICON_MENU}</button>
    </header>
    <section class="summary">
      <p class="eyebrow"><span>${esc(when)}</span><span>Complete</span></p>
      <div class="big-row">
        <p class="big-score" aria-label="${score} of ${MAX_SCORE} points"><span class="num">${score}</span><span class="of">/ ${MAX_SCORE}</span></p>
        <p class="big-rank${rank === 1 ? ' top' : ''}"><span class="num">#${rank}</span><span class="of">${rank === 1 ? 'Top of the ladder' : `↑ ${rankFor(0) - rank} places`}</span></p>
      </div>
      <p class="sub">Final rating ${ratingFor(score)} on the simulated ladder · started at ${ratingFor(0)} (#${rankFor(0)})</p>
      <div class="band"><p><b>${esc(band.title)}</b> <span class="range">${bandRange(band)} pts</span></p><p class="band-line">${esc(band.line)}</p></div>
      <div class="share-row">
        <button class="btn primary share">Copy result</button>
        ${s.mode === 'unlimited' ? '<button class="btn" data-act="unlimited">Play again</button>' : '<button class="btn" data-act="unlimited">Unlimited</button>'}
      </div>
      <pre class="share-preview" hidden>${esc(text)}</pre>
    </section>
    <section class="block">
      <h2 class="sect">The climb</h2>
      ${climbChart(s)}
    </section>
    <section class="block">
      <h2 class="sect">Every answer</h2>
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
    pool = data.questions;
    byId = new Map(pool.map((q) => [q.id, q]));
    frozenDays = data.days ?? {};
    world.setTeams(await teams);
  } catch (e) {
    app.innerHTML = `<main class="screen home"><section class="hero"><h1 class="wordmark">Battallion</h1><p class="err">Couldn't load today's prompts (${esc(String(e))}). Check your connection and refresh.</p></section></main>`;
    return;
  }
  // a refresh mid-game drops you straight back in (the clock kept running)
  const t = todayNumber();
  const prog = loadProgress(t);
  if (prog && prog.guesses.length < prog.ids.length && (prog.guesses.length > 0 || prog.startedAt !== null)) {
    startDay(t, 'daily');
    return;
  }
  goHome();
  if (!seenHelp()) openHelp();
}

boot();
