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

function toast(msg: string) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('out'), 1600);
  setTimeout(() => t.remove(), 2100);
}

const ROBOT_SVG = `<svg class="robot" viewBox="0 0 120 120" aria-hidden="true">
  <line x1="60" y1="10" x2="60" y2="26" stroke="var(--accent)" stroke-width="4" stroke-linecap="round"/>
  <circle class="beacon" cx="60" cy="10" r="6" fill="var(--red)"/>
  <rect x="22" y="26" width="76" height="56" rx="12" fill="var(--panel-2)" stroke="var(--accent)" stroke-width="4"/>
  <rect class="eye" x="38" y="44" width="14" height="14" rx="2" fill="var(--accent)"/>
  <rect class="eye" x="68" y="44" width="14" height="14" rx="2" fill="var(--accent)"/>
  <path d="M42 70 h36" stroke="var(--blue)" stroke-width="4" stroke-linecap="round"/>
  <rect x="12" y="44" width="10" height="22" rx="3" fill="var(--blue)"/>
  <rect x="98" y="44" width="10" height="22" rx="3" fill="var(--red)"/>
  <rect x="36" y="86" width="48" height="14" rx="4" fill="var(--panel-2)" stroke="var(--line)" stroke-width="3"/>
  <circle cx="44" cy="108" r="6" fill="var(--line)"/><circle cx="76" cy="108" r="6" fill="var(--line)"/>
</svg>`;

function header(sub = ''): string {
  return `<header class="top">
    <button class="brand" data-act="home" aria-label="Home">
      <svg viewBox="0 0 32 32" class="logo" aria-hidden="true"><rect x="5" y="9" width="22" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="2.5"/><rect x="10" y="14" width="4" height="4" fill="currentColor"/><rect x="18" y="14" width="4" height="4" fill="currentColor"/><path d="M16 3v6" stroke="currentColor" stroke-width="2.5"/></svg>
      <span>BATTALLION</span>
    </button>
    <span class="sub">${sub}</span>
    <nav>
      <button class="icon" data-act="help" aria-label="How to play" title="How to play">?</button>
      <button class="icon" data-act="archive" aria-label="Archive" title="Archive">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 9h18M8 2v4M16 2v4" stroke="currentColor" stroke-width="2"/></svg>
      </button>
      <button class="icon" data-act="stats" aria-label="Stats" title="Stats">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V11M12 20V4M19 20v-6" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>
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

function openHelp() {
  const rows = (['gem', 'deepcut', 'rare', 'schooler', 'tooclever', 'plankton', 'miss'] as Grade[])
    .map((g) => `<tr><td>${badge(g)}</td><td class="pts">${GRADE_INFO[g].points}</td><td>${esc(GRADE_INFO[g].desc)}</td></tr>`)
    .join('');
  openModal(
    'How to play',
    `<p><b>${ROUNDS} prompts a day.</b> Each one asks you to name something from the world of Battlecode. You get <b>${ROUND_SECONDS} seconds</b> per prompt. Guess something not on the list and you can keep trying until one lands or the clock runs out. Close spellings and other names for a listed answer get autocorrected: hit Enter again to lock it in.</p>
    <p>Any correct answer scores, but the <b>rarer</b> your pick, the more it's worth. The obvious answer is worth little. Go for the deep cut.</p>
    <table class="tiers">${rows}</table>
    <p class="small">Max score: ${MAX_SCORE}. A new set unlocks at midnight New York time.</p>
    <h3>FAQ</h3>
    <dl class="faq">
      <dt>Do I need exact spelling?</dt>
      <dd>No. Case, punctuation, spaces, accents, a leading "the" and plurals are ignored, and small typos are forgiven on longer names. If we read your answer as something else, the result says so.</dd>
      <dt>What's a Loophole?</dt>
      <dd>A clever answer that technically gets around the question: correct on a technicality. It scores a little, and most prompts don't have one.</dd>
      <dt>Who decides the tiers?</dt>
      <dd>Tiers are hand-graded guesses at how many Battlecode players would think of each answer. Champion picks are chosen for being satisfying to land.</dd>
      <dt>Can I replay?</dt>
      <dd>The daily set is locked once you start: refreshing won't reroll it. Use <b>Archive</b> for past days or <b>Unlimited</b> for random practice rounds.</dd>
      <dt>Is my data sent anywhere?</dt>
      <dd>No. Progress and stats live in your browser's local storage.</dd>
    </dl>
    <button class="btn primary wide" data-modal-close>Got it</button>`,
    markHelpSeen,
  );
}

function openStats() {
  const s = computeStats(todayNumber());
  const max = Math.max(1, ...Object.values(s.gradeCounts));
  const dist = (['gem', 'deepcut', 'rare', 'schooler', 'tooclever', 'plankton', 'miss'] as Grade[])
    .map((g) => {
      const n = s.gradeCounts[g] ?? 0;
      return `<div class="dist-row"><span class="emo">${GRADE_INFO[g].emoji}</span><span class="dist-name">${esc(GRADE_INFO[g].name)}</span><span class="dist-bar"><i class="g-${g}" style="width:${(n / max) * 100}%"></i></span><span class="dist-n">${n}</span></div>`;
    })
    .join('');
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
        ? `<span class="muted">in progress ${prog.guesses.length}/${ROUNDS}</span>`
        : `<span class="muted">${d === today ? 'today' : 'unplayed'}</span>`;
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
  const label = done ? 'See today’s results' : prog && (prog.guesses.length || prog.startedAt) ? `Resume (${prog.guesses.length}/${ROUNDS})` : `Play #${Math.max(today, 1)}`;
  const s = computeStats(today);
  app.innerHTML = `${header()}
  <main class="home">
    <section class="hero">
      ${ROBOT_SVG}
      <h1>BATTALLION</h1>
      <p class="tag">Daily Battlecode rarity trivia.<br/>Name the answer <em>nobody else</em> would.</p>
      <div class="meta"><span>#${today}</span><span>${fmtDate(dateForDay(today))}</span>${s.streak ? `<span>🔥 ${s.streak}</span>` : ''}</div>
    </section>
    <div class="actions">
      <button class="btn primary big" data-act="daily">${label}</button>
      <button class="btn" data-act="unlimited">Unlimited</button>
      <button class="btn" data-act="archive">Archive</button>
    </div>
    <ol class="mini-tiers">
      ${(['plankton', 'schooler', 'rare', 'deepcut', 'gem'] as Grade[])
        .map((g) => `<li><span class="emo">${GRADE_INFO[g].emoji}</span><span>${GRADE_INFO[g].points}</span></li>`)
        .join('')}
    </ol>
    <p class="foot">${ROUNDS} prompts · ${ROUND_SECONDS}s each · keep guessing till one lands. <button class="link" data-act="help">How to play</button></p>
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
    const chosen = questionsForDay(pool, day);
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

function progressPips(s: Session, current: number): string {
  let out = '';
  for (let i = 0; i < s.questions.length; i++) {
    const g = s.p.guesses[i];
    out += g
      ? `<span class="pip g-${g.grade}" title="${esc(GRADE_INFO[g.grade].name)}">${GRADE_INFO[g.grade].emoji}</span>`
      : `<span class="pip ${i === current ? 'cur' : ''}"></span>`;
  }
  return `<div class="pips">${out}</div>`;
}

function totalScore(s: Session) {
  return s.p.guesses.reduce((t, g) => t + g.points, 0);
}

// ---------- judge ----------

const JUDGE_URL = 'https://q76wo44gmzyvpzvxqzsvgmzdhi0fxual.lambda-url.us-east-1.on.aws/';
const judged = new Map<string, { idx: number | null; note?: string }>();

async function judgeGuess(qid: string, guess: string): Promise<{ idx: number | null; note?: string }> {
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
    const out = { idx: j.kind === 'match' && Number.isInteger(j.idx) ? (j.idx as number) : null };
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
  <main class="play">
    ${progressPips(s, i)}
    <div class="round-meta"><span>ROUND ${i + 1}/${s.questions.length}</span>${q.category ? `<span class="cat">${esc(q.category)}</span>` : ''}<span class="score">${totalScore(s)} pts</span></div>
    <h2 class="prompt">${esc(q.prompt)}</h2>
    <div class="clock" aria-hidden="true">
      <div class="clock-row"><span>BYTECODE</span><span class="bc">25000</span></div>
      <div class="bar"><i></i></div>
    </div>
    <p class="fix" aria-live="polite"></p>
    <form class="answer" autocomplete="off">
      <span class="caret">&gt;</span>
      <input name="a" type="text" maxlength="80" placeholder="type one answer" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send" aria-label="Your answer" />
      <button class="btn primary" type="submit">Lock in</button>
    </form>
    <p class="tried muted" aria-live="polite"></p>
    <p class="secs"><span class="sec">${ROUND_SECONDS}</span>s left</p>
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
  const misses: string[] = [];
  let submitted = false;
  let checking = false;
  const shake = () => {
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');
  };
  // show "typed -> listed name" above the box and put the listed name in it; Enter again locks it in
  const autocorrect = (typed: string, idx: number) => {
    const to = q.answers[idx].answer;
    fix.innerHTML = `${esc(typed)} <span class="arrow">→</span> <b>${esc(to)}</b>`;
    input.value = to;
    input.focus();
    input.select();
  };
  const miss = (t: string, note = '') => {
    if (!misses.some((x) => x.toLowerCase() === t.toLowerCase())) misses.push(t);
    tried.innerHTML = `not on the list: ${misses.map((x) => `<s>${esc(x)}</s>`).join(', ')}${note ? ` <span class="muted">(${esc(note)})</span>` : ''}`;
    fix.textContent = '';
    input.value = '';
    shake();
    input.focus();
  };
  const lock = (text: string, timedOut: boolean) => {
    submitted = true;
    stopTimer();
    grade(text, timedOut);
  };
  const submit = async (timedOut: boolean) => {
    if (submitted || checking) return;
    const t = input.value.trim();
    if (timedOut) return lock(!t && misses.length ? misses[misses.length - 1] : input.value, true);
    const m = matchAnswer(s.indexes[i], t);
    if (m && !m.fuzzy) return lock(input.value, false);
    if (m) return autocorrect(t, m.idx);
    // nothing close by spelling: ask the judge whether it's one of the listed answers said differently.
    // the clock pauses while it thinks
    checking = true;
    const pausedAt = Date.now();
    input.disabled = btn.disabled = true;
    fix.innerHTML = '<span class="muted">checking…</span>';
    const v = await judgeGuess(q.id, t);
    const paused = Date.now() - pausedAt;
    deadline += paused;
    if (s.p.startedAt !== null) s.p.startedAt += paused;
    persist();
    checking = false;
    input.disabled = btn.disabled = false;
    if (v.idx !== null) autocorrect(t, v.idx);
    else miss(t, v.note);
  };
  app.querySelector('form')!.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!input.value.trim()) return shake();
    void submit(false);
  });
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    const frac = left / (ROUND_SECONDS * 1000);
    bar.style.width = `${frac * 100}%`;
    bc.textContent = String(Math.round(frac * 25000)).padStart(5, '0');
    sec.textContent = String(Math.ceil(left / 1000));
    clock.classList.toggle('warn', frac < 0.4);
    clock.classList.toggle('crit', frac < 0.2);
    if (left <= 0 && !checking) void submit(true);
  };
  stopTimer();
  tick();
  if (!submitted) timer = window.setInterval(tick, 100);
}

function grade(input: string, timedOut: boolean) {
  const s = session!;
  const i = s.p.guesses.length;
  const q = s.questions[i];
  const m = input.trim() ? matchAnswer(s.indexes[i], input) : null;
  let g: Guess;
  if (m) {
    const a = q.answers[m.idx];
    const gr = gradeOf(a);
    g = { input, idx: m.idx, grade: gr, points: GRADE_INFO[gr].points, fuzzy: !m.exact, timedOut };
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
  const a: Answer | null = g.idx !== null ? q.answers[g.idx] : null;
  const info = GRADE_INFO[g.grade];
  const last = i >= s.questions.length - 1;
  let detail = '';
  if (!a) detail = g.input.trim() ? 'Not on the list.' : g.timedOut ? 'Time ran out.' : 'No answer.';
  else if (g.grade === 'gem' && a.gem_reason) detail = esc(a.gem_reason);
  else if (a.note) detail = esc(a.note);
  app.innerHTML = `${header(sessionLabel(s))}
  <main class="play reveal">
    ${progressPips(s, i + 1)}
    <div class="round-meta"><span>ROUND ${i + 1}/${s.questions.length}</span><span class="score">${totalScore(s)} pts</span></div>
    <h2 class="prompt sm">${esc(q.prompt)}</h2>
    <section class="result g-${g.grade}">
      <div class="result-emo">${info.emoji}</div>
      <div class="result-body">
        <div class="result-tier">${esc(info.name)} <span class="plus">+${g.points}</span></div>
        <div class="result-ans">${g.input.trim() ? `“${esc(g.input.trim())}”` : '<span class="muted">(blank)</span>'}${g.timedOut && g.input.trim() ? ' <span class="muted">· auto-submitted</span>' : ''}</div>
        ${a && g.fuzzy ? `<div class="read-as">read as <b>${esc(a.answer)}</b></div>` : ''}
        ${detail ? `<div class="detail">${detail}</div>` : ''}
      </div>
    </section>
    ${q.blurb ? `<p class="blurb">${esc(q.blurb)}</p>` : ''}
    <h3 class="sect">Champion pick${q.answers.filter((x) => x.gem).length > 1 ? 's' : ''}</h3>
    ${gemCards(q, g.grade === 'gem' ? g.idx : null)}
    <h3 class="sect">Some other answers</h3>
    ${samplesByTier(q, g.idx)}
    <button class="btn primary big wide next">${last ? 'See results' : 'Next prompt'} <span class="kbd">↵</span></button>
  </main>`;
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

function fullList(q: Question, hitIdx: number | null): string {
  const groups = GRADE_ORDER.map((gr) => {
    const items = q.answers
      .map((a, idx) => ({ a, idx }))
      .filter(({ a }) => gradeOf(a) === gr)
      .map(({ a, idx }) => `<li class="${idx === hitIdx ? 'hit' : ''}" ${a.note ? `title="${esc(a.note)}"` : ''}>${esc(a.answer)}</li>`)
      .join('');
    return items ? `<div class="group"><div class="ghead">${badge(gr, 'sm')}<span class="pts">${GRADE_INFO[gr].points}</span></div><ul>${items}</ul></div>` : '';
  }).join('');
  return `<div class="full">${groups}</div>`;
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
      const a = g.idx !== null ? q.answers[g.idx] : null;
      return `<details class="round">
        <summary>
          <span class="emo">${GRADE_INFO[g.grade].emoji}</span>
          <span class="rq"><span class="rp">${esc(q.prompt)}</span><span class="ra">${a ? esc(a.answer) : g.input.trim() ? `<s>${esc(g.input.trim())}</s>` : '<span class="muted">no answer</span>'}</span></span>
          <b>${g.points}</b>
        </summary>
        <p class="small">${q.answers.length} accepted answers</p>
        ${fullList(q, g.idx)}
      </details>`;
    })
    .join('');
  app.innerHTML = `${header(sessionLabel(s))}
  <main class="results">
    <section class="final">
      <div class="final-label">Battallion ${esc(sessionLabel(s))}</div>
      <div class="final-score"><span class="num">${score}</span><span class="of">/ ${MAX_SCORE}</span></div>
      <div class="band">${esc(band.title)}</div>
      <p class="band-line">${esc(band.line)}</p>
      <div class="emo-row">${grades.map((g) => `<span>${GRADE_INFO[g].emoji}</span>`).join('')}</div>
      <button class="btn primary big share">Copy result</button>
      <pre class="share-preview">${esc(text)}</pre>
    </section>
    <h3 class="sect">Every answer <span class="muted">(tap a prompt)</span></h3>
    <div class="rounds">${rows}</div>
    <div class="actions">
      ${s.mode === 'unlimited' ? '<button class="btn primary" data-act="unlimited">Another round</button>' : '<button class="btn" data-act="unlimited">Play unlimited</button>'}
      <button class="btn" data-act="archive">Archive</button>
      <button class="btn" data-act="stats">Stats</button>
    </div>
    ${s.mode !== 'unlimited' ? '<p class="foot">Next set at midnight New York time.</p>' : ''}
  </main>`;
  wireCommon(app);
  setKeys(null);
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
    toast(ok ? 'Copied to clipboard' : 'Copy failed: select the text below');
  }
}

// ---------- boot ----------

async function boot() {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/questions.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { questions: Question[] };
    pool = data.questions;
    byId = new Map(pool.map((q) => [q.id, q]));
  } catch (e) {
    app.innerHTML = `<main class="home"><h1>BATTALLION</h1><p class="err">Couldn't load today's prompts (${esc(String(e))}). Check your connection and refresh.</p></main>`;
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
