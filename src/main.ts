import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import './style.css';
import {
  GRADE_INFO,
  MAX_SCORE,
  ROUNDS,
  ROUND_SECONDS,
  TIERS,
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
let pool: Question[] = [];
let byId = new Map<string, Question>();
/** sets for days that already went out, frozen so growing the pool doesn't reshuffle them */
let frozenDays: Record<string, string[]> = {};
let session: Session | null = null;
let timer: number | null = null;
let keyHandler: ((e: KeyboardEvent) => void) | null = null;

// ---------- helpers ----------

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const GRADE_ORDER: Grade[] = ['gem', 'deepcut', 'rare', 'schooler', 'tooclever', 'plankton'];

function badge(g: Grade, extra = ''): string {
  const i = GRADE_INFO[g];
  return `<span class="badge g-${g} ${extra}"><span class="emo">${i.emoji}</span>${esc(i.name)}</span>`;
}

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

/** Count a number up in place (the user asked for it; reduced motion shows the final value at once). */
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

/** A burst of square "sparks" from the tier stamp: champion and finalist reveals only. */
function sparks(host: HTMLElement, n: number) {
  if (reducedMotion()) return;
  for (let k = 0; k < n; k++) {
    const sp = document.createElement('i');
    sp.className = 'spark';
    sp.setAttribute('aria-hidden', 'true');
    const ang = (k / n) * Math.PI * 2 + Math.random() * 0.4;
    const dist = 90 + Math.random() * 90;
    sp.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    sp.style.setProperty('--dy', `${Math.sin(ang) * dist * 0.7}px`);
    sp.style.setProperty('--r', `${Math.round(Math.random() * 360)}deg`);
    sp.style.animationDelay = `${0.3 + Math.random() * 0.08}s`;
    host.appendChild(sp);
  }
}

function toast(msg: string) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('out'), 1600);
  setTimeout(() => t.remove(), 2100);
}

// The mark: a bot head whose eyes are the two teams, red and blue.
function mark(cls: string): string {
  return `<svg class="${cls}" viewBox="0 0 120 120" aria-hidden="true">
    <path d="M60 32V15" stroke="var(--paper)" stroke-width="6" stroke-linecap="round"/>
    <circle cx="60" cy="12" r="7" fill="var(--gold)"/>
    <rect x="6" y="52" width="12" height="24" rx="5" fill="var(--paper-edge)"/>
    <rect x="102" y="52" width="12" height="24" rx="5" fill="var(--paper-edge)"/>
    <rect x="16" y="30" width="88" height="68" rx="22" fill="var(--paper)"/>
    <rect x="26" y="44" width="68" height="30" rx="15" fill="var(--ink)"/>
    <g class="eyes"><rect x="38" y="52" width="14" height="14" rx="4" fill="var(--red)"/><rect x="68" y="52" width="14" height="14" rx="4" fill="var(--blue)"/></g>
    <rect x="44" y="82" width="8" height="6" rx="2" fill="var(--paper-edge)"/><rect x="56" y="82" width="8" height="6" rx="2" fill="var(--paper-edge)"/><rect x="68" y="82" width="8" height="6" rx="2" fill="var(--paper-edge)"/>
  </svg>`;
}

function header(sub = ''): string {
  return `<header class="top">
    <button class="brand" data-act="home" aria-label="Battallion home">
      ${mark('logo')}
      <span class="wm">BATTALLION</span>
    </button>
    <span class="sub">${sub}</span>
    <nav>
      <button class="icon" data-act="help" aria-label="How to play" title="How to play">?</button>
      <button class="icon" data-act="archive" aria-label="Archive" title="Archive">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M3 10h18M8 2.5v4M16 2.5v4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      </button>
      <button class="icon" data-act="stats" aria-label="Stats" title="Stats">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V12M12 20V4M19 20v-5" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>
      </button>
    </nav>
  </header>`;
}

function wireCommon(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-act]').forEach((el) => {
    el.addEventListener('click', () => {
      const act = el.dataset.act!;
      if (act === 'home') goHome();
      else if (act === 'help') openHelp();
      else if (act === 'stats') openStats();
      else if (act === 'archive') openArchive();
      else if (act === 'unlimited') startUnlimited();
      else if (act === 'daily') startDay(todayNumber(), 'daily');
    });
  });
}

// ---------- modals ----------

function openModal(title: string, body: string, onClose?: () => void) {
  modalRoot.innerHTML = `<div class="modal-back" data-close>
    <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon" data-close aria-label="Close">✕</button></div>
      <div class="modal-body">${body}</div>
    </div></div>`;
  const close = () => {
    modalRoot.innerHTML = '';
    document.removeEventListener('keydown', esc_);
    onClose?.();
  };
  const esc_ = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', esc_);
  modalRoot.querySelectorAll<HTMLElement>('[data-close]').forEach((el) =>
    el.addEventListener('click', (e) => {
      if (e.target === el) close();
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
  return close;
}

const ALL_GRADES: Grade[] = ['gem', 'deepcut', 'rare', 'schooler', 'tooclever', 'plankton', 'miss'];

function openHelp() {
  const rows = ALL_GRADES.map(
    (g) => `<li class="g-${g}">${badge(g)}<span class="pts">${GRADE_INFO[g].points}</span><span class="d">${esc(GRADE_INFO[g].desc)}</span></li>`,
  ).join('');
  openModal(
    'How to play',
    `<ol class="rules">
      <li><span><b>${ROUNDS} prompts a day,</b> each about the world of Battlecode. Type one answer.</span></li>
      <li><span><b>${ROUND_SECONDS} seconds each.</b> Not on the list? Keep trying until one lands or the clock runs out. Close spellings get autocorrected: hit Enter again to lock it in.</span></li>
      <li><span><b>Rarer scores more.</b> The obvious answer is worth little. Go for the deep cut.</span></li>
    </ol>
    <h3>Tiers</h3>
    <ul class="tiers">${rows}</ul>
    <p class="small">Max score ${MAX_SCORE}. A new set unlocks at midnight New York time.</p>
    <h3>FAQ</h3>
    <dl class="faq">
      <dt>Do I need exact spelling?</dt>
      <dd>No. Case, punctuation, spaces, accents, a leading "the" and plurals are ignored, and small typos are forgiven on longer names. If we read your answer as something else, the result says so.</dd>
      <dt>What's a Loophole?</dt>
      <dd>A clever answer that technically gets around the question: correct on a technicality. It scores a little, and most prompts don't have one.</dd>
      <dt>My answer is right but not on the list?</dt>
      <dd>Guesses that don't match get sent to an AI judge. Very occasionally, if it's sure the answer is correct, it accepts it as <b>new</b> and grades how obscure it is.</dd>
      <dt>Who decides the tiers?</dt>
      <dd>Tiers are hand-graded guesses at how many Battlecode players would think of each answer. Champion picks are chosen for being satisfying to land.</dd>
      <dt>Can I replay?</dt>
      <dd>The daily set is locked once you start: refreshing won't reroll it. Use <b>Archive</b> for past days or <b>Unlimited</b> for random practice rounds.</dd>
      <dt>Is my data sent anywhere?</dt>
      <dd>Progress and stats live in your browser's local storage. Guesses that aren't close to a listed answer are sent to the judge to check.</dd>
    </dl>
    <button class="btn primary big wide" data-modal-close>Got it</button>`,
    markHelpSeen,
  );
}

function openStats() {
  const s = computeStats(todayNumber());
  const max = Math.max(1, ...Object.values(s.gradeCounts));
  const dist = ALL_GRADES.map((g) => {
    const n = s.gradeCounts[g] ?? 0;
    return `<div class="dist-row g-${g}"><span class="emo">${GRADE_INFO[g].emoji}</span><span class="dist-name">${esc(GRADE_INFO[g].name)}</span><span class="dist-bar"><i style="width:${(n / max) * 100}%"></i></span><span class="dist-n">${n}</span></div>`;
  }).join('');
  const recent = s.recent.length
    ? s.recent
        .map(
          (e) =>
            `<li><span>#${e.day}</span><span class="emos">${e.grades.map((g) => GRADE_INFO[g].emoji).join('')}</span><b>${e.score}</b></li>`,
        )
        .join('')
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
    <h3>Answers by tier</h3><div class="dist">${dist}</div>
    <h3>Recent</h3><ul class="recent">${recent}</ul>
    <p class="small">Streaks count daily sets finished from the Play button. Archive and Unlimited games don't count toward streaks.</p>`,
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
      ? `<span class="emos">${e.grades.map((g) => GRADE_INFO[g].emoji).join('')}</span><b>${e.score}</b>`
      : prog && prog.guesses.length
        ? `<span class="muted">${prog.guesses.length}/${ROUNDS} played</span>`
        : `<span class="muted">${d === today ? 'Today' : 'Unplayed'}</span>`;
    items += `<li class="${d === today ? 'today' : ''}"><button data-day="${d}"><span class="dnum">#${d}</span><span class="ddate">${fmtDate(dateForDay(d))}</span>${status}</button></li>`;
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
  const label = done ? 'See today’s results' : prog && (prog.guesses.length || prog.startedAt) ? `Resume (${prog.guesses.length}/${ROUNDS})` : `Play #${Math.max(today, 1)}`;
  const s = computeStats(today);
  const ladder = (['plankton', 'schooler', 'rare', 'deepcut', 'gem'] as Grade[])
    .map((g) => {
      const pts = GRADE_INFO[g].points;
      return `<li class="g-${g}" style="--h:${34 + pts * 0.66}%" title="${esc(GRADE_INFO[g].name)}"><span class="emo">${GRADE_INFO[g].emoji}</span><b>${pts}</b></li>`;
    })
    .join('');
  app.innerHTML = `${header()}
  <main class="home enter">
    <section class="hero">
      ${mark('robot')}
      <h1>BATTALLION</h1>
      <p class="tag">Name the Battlecode answer <em>nobody else</em> would.</p>
    </section>
    <p class="day"><b>#${today}</b><i></i><span>${fmtDate(dateForDay(today))}</span>${s.streak ? `<i></i><span class="streak">🔥 ${s.streak} day streak</span>` : ''}</p>
    <div class="actions">
      <button class="btn primary big" data-act="daily">${label}</button>
      <button class="btn" data-act="unlimited">Unlimited</button>
      <button class="btn" data-act="archive">Archive</button>
    </div>
    <figure class="ladder">
      <ol aria-label="Points by tier">${ladder}</ol>
      <p>Rarer answer, more points.<button class="link" data-act="help">How to play</button></p>
    </figure>
  </main>`;
  wireCommon(app);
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
  resume();
}

function startUnlimited() {
  const qs = randomQuestions(pool);
  session = makeSession('unlimited', qs, { day: 0, ids: qs.map((q) => q.id), guesses: [], startedAt: null, live: false });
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

/** Round counter, category, score and the seven round pips. `landed` marks a pip that just got its tier. */
function roundBar(s: Session, current: number, round: number, opts: { cat?: string; score?: number; landed?: number } = {}): string {
  let pips = '';
  for (let i = 0; i < s.questions.length; i++) {
    const g = s.p.guesses[i];
    pips += g
      ? `<span class="pip g-${g.grade} ${i === opts.landed ? 'land' : ''}" title="${esc(GRADE_INFO[g.grade].name)}"></span>`
      : `<span class="pip ${i === current ? 'cur' : ''}"></span>`;
  }
  return `<div class="roundbar">
    <div class="rb-row"><span>Round ${round}/${s.questions.length}</span>${opts.cat ? `<span class="cat">${esc(opts.cat)}</span>` : ''}<span class="score"><span class="pts-n">${opts.score ?? totalScore(s)}</span> pts</span></div>
    <div class="pips" role="img" aria-label="${s.p.guesses.length} of ${s.questions.length} rounds played">${pips}</div>
  </div>`;
}

function totalScore(s: Session) {
  return s.p.guesses.reduce((t, g) => t + g.points, 0);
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

function renderAsk() {
  const s = session!;
  const i = s.p.guesses.length;
  const q = s.questions[i];
  if (s.p.startedAt === null) {
    s.p.startedAt = Date.now();
    persist();
  }
  let deadline = s.p.startedAt + ROUND_SECONDS * 1000;
  app.innerHTML = `${header(sessionLabel(s))}
  <main class="play ask enter">
    ${roundBar(s, i, i + 1, { cat: q.category })}
    <h2 class="prompt${q.prompt.length > 64 ? ' long' : ''}">${esc(q.prompt)}</h2>
    <div class="clock" aria-hidden="true">
      <div class="clock-top"><span class="clock-label">BYTECODE</span><span class="bc">25000</span></div>
      <div class="clock-row"><div class="bar"><i></i></div><span class="sec">${ROUND_SECONDS}</span></div>
    </div>
    <p class="fix" aria-live="polite"></p>
    <form class="answer" autocomplete="off">
      <input name="a" type="text" maxlength="80" placeholder="Type an answer" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send" aria-label="Your answer" />
      <button class="btn primary" type="submit">Lock in</button>
    </form>
    <p class="tried" aria-live="polite"></p>
  </main>`;
  wireCommon(app);
  setKeys(null);
  const input = app.querySelector<HTMLInputElement>('input')!;
  const bar = app.querySelector<HTMLElement>('.bar i')!;
  const bc = app.querySelector<HTMLElement>('.bc')!;
  const sec = app.querySelector<HTMLElement>('.sec')!;
  const clock = app.querySelector<HTMLElement>('.clock')!;
  input.focus();
  const tried = app.querySelector<HTMLElement>('.tried')!;
  const fix = app.querySelector<HTMLElement>('.fix')!;
  const btn = app.querySelector<HTMLButtonElement>('form button')!;
  const form = app.querySelector<HTMLFormElement>('form')!;
  const clockLabel = app.querySelector<HTMLElement>('.clock-label')!;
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
    const tag = pendingNew ? '<span class="new-tag">new</span>' : '';
    fix.innerHTML = `<span class="fix-pill"><span class="from">${esc(typed)}</span><span class="arrow">→</span><b>${esc(to)}</b>${tag}<span class="kbd" aria-hidden="true">↵</span></span>`;
    input.value = to;
    input.focus();
    input.select();
  };
  const miss = (t: string, note = '') => {
    if (!misses.some((x) => x.toLowerCase() === t.toLowerCase())) misses.push(t);
    const newest = misses.findIndex((x) => x.toLowerCase() === t.toLowerCase());
    tried.innerHTML = `<span class="tl">Not on the list</span>${misses.map((x, k) => `<s class="${k === newest ? 'new' : ''}">${esc(x)}</s>`).join('')}${note ? `<span class="note">(${esc(note)})</span>` : ''}`;
    fix.textContent = '';
    input.value = '';
    shake();
    input.focus();
  };
  const lock = (text: string, timedOut: boolean) => {
    submitted = true;
    stopTimer();
    const extra = pendingNew && normalize(text) === normalize(pendingNew.a.answer) ? pendingNew : null;
    grade(text, timedOut, extra ?? undefined);
  };
  const submit = async (timedOut: boolean) => {
    if (submitted || checking) return;
    const t = input.value.trim();
    if (timedOut) return lock(!t && misses.length ? misses[misses.length - 1] : input.value, true);
    const m = matchAnswer(s.indexes[i], t);
    if (m && !m.fuzzy) return lock(input.value, false);
    if (pendingNew && normalize(t) === normalize(pendingNew.a.answer)) return lock(input.value, false);
    if (m) return autocorrect(t, m.idx);
    // nothing close by spelling: ask the judge whether it's one of the listed answers said differently.
    // the clock pauses while it thinks
    checking = true;
    const pausedAt = Date.now();
    input.disabled = btn.disabled = true;
    btn.textContent = 'Checking…';
    fix.textContent = '';
    clock.classList.add('paused');
    clockLabel.textContent = 'PAUSED · JUDGE CHECKING';
    const v = await judgeGuess(q.id, t);
    const paused = Date.now() - pausedAt;
    deadline += paused;
    if (s.p.startedAt !== null) s.p.startedAt += paused;
    persist();
    checking = false;
    input.disabled = btn.disabled = false;
    btn.textContent = 'Lock in';
    clock.classList.remove('paused');
    clockLabel.textContent = 'BYTECODE';
    if (v.idx !== null) autocorrect(t, v.idx);
    else if (v.extra) autocorrect(t, v.extra);
    else miss(t, v.note);
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!input.value.trim()) return shake();
    void submit(false);
  });
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    const frac = left / (ROUND_SECONDS * 1000);
    bar.style.transform = `scaleX(${frac})`;
    bc.textContent = String(Math.round(frac * 25000)).padStart(5, '0');
    const secs = String(Math.ceil(left / 1000));
    clock.classList.toggle('warn', frac < 0.4);
    clock.classList.toggle('crit', frac < 0.2);
    if (sec.textContent !== secs) {
      sec.textContent = secs;
      sec.classList.remove('tick');
      void sec.offsetWidth;
      sec.classList.add('tick');
    }
    if (left <= 0 && !checking) void submit(true);
  };
  stopTimer();
  tick();
  if (!submitted) timer = window.setInterval(tick, 100);
}

function grade(input: string, timedOut: boolean, extra?: { typed: string; a: Answer }) {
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
  renderReveal(i);
}

// ---------- reveal ----------

function samplesByTier(q: Question, exclude: number | null, per = 3): string {
  const rows: string[] = [];
  for (const t of [...TIERS].reverse()) {
    const list = q.answers
      .map((a, idx) => ({ a, idx }))
      .filter(({ a, idx }) => !a.gem && a.tier === t && idx !== exclude);
    if (!list.length) continue;
    const shown = list.slice(0, per).map(({ a }) => esc(a.answer));
    const more = list.length > per ? `<span class="more">+${list.length - per}</span>` : '';
    rows.push(`<li>${badge(t, 'sm')}<span class="names">${shown.join(' · ')}${more}</span></li>`);
  }
  return `<ul class="samples">${rows.join('')}</ul>`;
}

function gemCards(q: Question, hitIdx: number | null): string {
  return q.answers
    .map((a, idx) => ({ a, idx }))
    .filter(({ a }) => a.gem)
    .map(
      ({ a, idx }) => `<div class="gem-card ${idx === hitIdx ? 'hit' : ''}">
        <div class="gem-name"><span class="emo">${GRADE_INFO.gem.emoji}</span>${esc(a.answer)}${idx === hitIdx ? '<span class="you">you!</span>' : ''}</div>
        ${a.gem_reason ? `<p>${esc(a.gem_reason)}</p>` : a.note ? `<p>${esc(a.note)}</p>` : ''}
      </div>`,
    )
    .join('');
}

function renderReveal(i: number) {
  const s = session!;
  const q = s.questions[i];
  const g = s.p.guesses[i];
  const a: Answer | null = g.idx !== null ? q.answers[g.idx] : (g.extra ?? null);
  const info = GRADE_INFO[g.grade];
  const last = i >= s.questions.length - 1;
  let detail = '';
  if (!a) detail = g.input.trim() ? 'Not on the list.' : g.timedOut ? 'Time ran out.' : 'No answer.';
  // a champion's reason already sits on its champion card below
  else if (g.grade !== 'gem' && a.note) detail = esc(a.note);
  const total = totalScore(s);
  const gems = q.answers.filter((x) => x.gem).length;
  app.innerHTML = `${header(sessionLabel(s))}
  <main class="play reveal">
    ${roundBar(s, i + 1, i + 1, { score: total - g.points, landed: i })}
    <h2 class="prompt sm">${esc(q.prompt)}</h2>
    <section class="result g-${g.grade}" aria-live="polite">
      <div class="result-ans">${g.input.trim() ? `“${esc(g.input.trim())}”` : '<span class="muted">No answer</span>'}${g.timedOut && g.input.trim() ? '<span class="auto">auto-submitted</span>' : ''}</div>
      ${a && g.fuzzy ? `<div class="read-as">read as <b>${esc(a.answer)}</b></div>` : ''}
      <div class="stamp"><span class="result-emo emo">${info.emoji}</span><span class="result-tier">${esc(info.name)}</span></div>
      <div class="result-pts">+<span class="n">${g.points}</span></div>
      ${detail ? `<p class="detail">${detail}</p>` : ''}
    </section>
    ${q.blurb ? `<p class="blurb">${esc(q.blurb)}</p>` : ''}
    <h3 class="sect">Champion pick${gems > 1 ? 's' : ''}</h3>
    ${gemCards(q, g.grade === 'gem' ? g.idx : null)}
    <h3 class="sect">Some other answers</h3>
    ${samplesByTier(q, g.idx)}
    <div class="next-bar"><button class="btn primary big wide next">${last ? 'See results' : 'Next prompt'}<span class="kbd" aria-hidden="true">↵</span></button></div>
  </main>`;
  const card = app.querySelector<HTMLElement>('.result')!;
  if (g.grade === 'gem') sparks(card, 18);
  else if (g.grade === 'deepcut') sparks(card, 10);
  countUp(card.querySelector<HTMLElement>('.result-pts .n')!, 0, g.points, 520, 400);
  countUp(app.querySelector<HTMLElement>('.rb-row .pts-n')!, total - g.points, total, 600, 750);
  wireCommon(app);
  const next = () => (last ? renderResults() : renderAsk());
  app.querySelector('.next')!.addEventListener('click', next);
  const shownAt = Date.now();
  setKeys((e) => {
    if (e.key === 'Enter' && Date.now() - shownAt > 400 && !modalRoot.innerHTML) {
      e.preventDefault();
      next();
    }
  });
  window.scrollTo(0, 0);
}

// ---------- results ----------

function fullList(q: Question, hitIdx: number | null, n: number, extra?: Answer): string {
  const groups = GRADE_ORDER.map((gr) => {
    const add = extra && extra.tier === gr ? `<li class="hit" title="${esc(extra.note ?? '')}">${esc(extra.answer)} <span class="new-tag">new</span></li>` : '';
    const items = add + q.answers
      .map((a, idx) => ({ a, idx }))
      .filter(({ a }) => gradeOf(a) === gr)
      .map(({ a, idx }) => `<li class="${idx === hitIdx ? 'hit' : ''}" ${a.note ? `title="${esc(a.note)}"` : ''}>${esc(a.answer)}</li>`)
      .join('');
    return items ? `<div class="group"><div class="ghead">${badge(gr, 'sm')}<span class="pts">${GRADE_INFO[gr].points}</span></div><ul>${items}</ul></div>` : '';
  }).join('');
  return `<div class="full"><p class="small">${n} accepted answers</p>${groups}</div>`;
}

function renderResults() {
  stopTimer();
  const s = session!;
  const score = totalScore(s);
  const band = bandFor(score);
  const grades = s.p.guesses.map((g) => g.grade);
  const text = shareText(sessionLabel(s), score, grades);
  const rows = s.questions
    .map((q, i) => {
      const g = s.p.guesses[i];
      const a = g.idx !== null ? q.answers[g.idx] : (g.extra ?? null);
      return `<details class="round g-${g.grade}">
        <summary>
          <span class="emo">${GRADE_INFO[g.grade].emoji}</span>
          <span class="rq"><span class="rp">${esc(q.prompt)}</span><span class="ra">${a ? esc(a.answer) : g.input.trim() ? `<s>${esc(g.input.trim())}</s>` : '<span class="muted">no answer</span>'}</span></span>
          <b>${g.points}</b>
        </summary>
        ${fullList(q, g.idx, q.answers.length, g.extra)}
      </details>`;
    })
    .join('');
  const tiles = s.p.guesses
    .map((g, k) => `<span class="tile g-${g.grade}" style="--i:${k}" title="${esc(GRADE_INFO[g.grade].name)}"><span class="emo">${GRADE_INFO[g.grade].emoji}</span><b>${g.points}</b></span>`)
    .join('');
  const when = s.mode === 'unlimited' ? 'Unlimited' : `#${s.p.day} · ${fmtDate(dateForDay(s.p.day))}`;
  app.innerHTML = `${header(sessionLabel(s))}
  <main class="results enter">
    <section class="final">
      <div class="final-label">${mark('logo')}Battallion ${esc(when)}</div>
      <div class="final-score" aria-label="${score} of ${MAX_SCORE}"><span class="num">${score}</span><span class="of">/ ${MAX_SCORE}</span></div>
      <div class="band">${esc(band.title)}</div>
      <p class="band-line">${esc(band.line)}</p>
      <div class="tiles" role="img" aria-label="${esc(grades.map((g) => GRADE_INFO[g].name).join(', '))}">${tiles}</div>
      <button class="btn primary big share">Copy result</button>
      <pre class="share-preview" hidden>${esc(text)}</pre>
    </section>
    <h3 class="sect">Every answer</h3>
    <div class="rounds">${rows}</div>
    <div class="actions">
      ${s.mode === 'unlimited' ? '<button class="btn primary" data-act="unlimited">Another round</button>' : '<button class="btn" data-act="unlimited">Unlimited</button>'}
      <button class="btn" data-act="archive">Archive</button>
      <button class="btn" data-act="stats">Stats</button>
    </div>
    ${s.mode !== 'unlimited' ? '<p class="foot">Next set at midnight New York time.</p>' : ''}
  </main>`;
  wireCommon(app);
  setKeys(null);
  countUp(app.querySelector<HTMLElement>('.final-score .num')!, 0, score, 1000, 200);
  app.querySelector('.share')!.addEventListener('click', () => copy(text));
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
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/questions.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { questions: Question[]; days?: Record<string, string[]> };
    pool = data.questions;
    byId = new Map(pool.map((q) => [q.id, q]));
    frozenDays = data.days ?? {};
  } catch (e) {
    app.innerHTML = `<main class="home"><section class="hero">${mark('robot')}<h1>BATTALLION</h1></section><p class="err">Couldn't load today's prompts (${esc(String(e))}). Check your connection and refresh.</p></main>`;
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
