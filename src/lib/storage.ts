import type { Answer, Grade } from './core.ts';

const PREFIX = 'battallion:v1:';

export interface Guess {
  input: string;
  idx: number | null; // answer index in the question, null = miss
  grade: Grade;
  points: number;
  fuzzy: boolean; // typed text was read as a different spelling
  timedOut: boolean;
  /** an answer the judge accepted that isn't on the list (idx stays null) */
  extra?: Answer;
}

export interface DayProgress {
  day: number;
  ids: string[];
  guesses: Guess[];
  /** epoch ms when the current (guesses.length-th) prompt was shown; null between prompts */
  startedAt: number | null;
  /** wrong guesses in a row on the current prompt (drives the clock penalty); reset between prompts */
  fails?: number;
  live: boolean; // started from the "today" button on its own day
}

export interface HistoryEntry {
  day: number;
  score: number;
  grades: Grade[];
  live: boolean;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* storage full / disabled: play continues without persistence */
  }
}

export const loadProgress = (day: number) => read<DayProgress>(`day:${day}`);
export const saveProgress = (p: DayProgress) => write(`day:${p.day}`, p);

export function loadHistory(): Record<number, HistoryEntry> {
  return read<Record<number, HistoryEntry>>('history') ?? {};
}

export function recordResult(e: HistoryEntry): void {
  const h = loadHistory();
  if (!h[e.day]) {
    h[e.day] = e;
    write('history', h);
  }
}

export const seenHelp = () => read<boolean>('seenHelp') === true;
export const markHelpSeen = () => write('seenHelp', true);

export interface Stats {
  played: number;
  best: number;
  avg: number;
  streak: number;
  maxStreak: number;
  gradeCounts: Record<string, number>;
  recent: HistoryEntry[];
}

export function computeStats(today: number): Stats {
  const h = loadHistory();
  const entries = Object.values(h).sort((a, b) => b.day - a.day);
  const liveDays = new Set(entries.filter((e) => e.live).map((e) => e.day));
  let streak = 0;
  for (let d = liveDays.has(today) ? today : today - 1; liveDays.has(d); d--) streak++;
  let maxStreak = 0;
  let run = 0;
  const sorted = [...liveDays].sort((a, b) => a - b);
  sorted.forEach((d, i) => {
    run = i > 0 && sorted[i - 1] === d - 1 ? run + 1 : 1;
    maxStreak = Math.max(maxStreak, run);
  });
  const gradeCounts: Record<string, number> = {};
  for (const e of entries) for (const g of e.grades) gradeCounts[g] = (gradeCounts[g] ?? 0) + 1;
  const total = entries.reduce((s, e) => s + e.score, 0);
  return {
    played: entries.length,
    best: entries.reduce((m, e) => Math.max(m, e.score), 0),
    avg: entries.length ? Math.round(total / entries.length) : 0,
    streak,
    maxStreak,
    gradeCounts,
    recent: entries.slice(0, 14),
  };
}
