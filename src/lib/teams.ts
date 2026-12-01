// Rival names for the ladder: real team names from public/data/teams.json, about
// half from teams that never cracked a top 50 (the deep ladder), the rest from
// top teams, dealt out deterministically per seed with no repeats. Self-contained
// so Node can test it.

export interface Team {
  name: string;
  comp: 'mit' | 'cambc' | 'unsw' | 'fcl' | 'bytefight' | 'aic' | string;
  year?: number | null;
  top50: boolean;
  place?: string | null;
}

export interface Dealt {
  name: string;
  tag: string;
  top50: boolean;
}

/** Only used if the real list is missing or runs out: in the style of a real ladder. */
export const FILLER: string[] = [
  'bytecode bandits', 'segfault enjoyers', 'null island', 'rush b', 'please dont scrim us', 'my bot moves randomly',
  'git push --force', 'we love bugnav', 'pathfinding is hard', 'lost in BFS', '500 bytecode left', 'one more submission',
  'trust the heuristic', 'TLE gang', 'ratio diff', 'hardcoded lol', 'off by one', 'sprint 1 copium', 'divide by zero',
  'sigma micro', 'spawn camp enjoyers', 'kiting is a lifestyle', 'oops all soldiers', 'ctrl c ctrl v', 'no comms no problem',
  'symmetry guessers', 'random walk club', 'the water is lava', 'ladder anxiety', 'elo goes up', 'bfs before breakfast',
  'unit tests are optional', 'turn 2000', 'tiebreak merchants', 'we read the specs', 'idk what a heap is', 'robot.java',
  'Player.java', 'yet another bot', 'mid ladder malaise', 'lost to examplefuncs', 'flood fill fanatics',
  'bit packing wizards', 'trust me bro', 'reverse engineered', 'final_final_v3', 'exception enjoyers', 'nerf soldiers pls',
  'the bytecode is a lie', 'dijkstra did nothing wrong', 'anti-symmetry', 'we have bugnav at home', 'ponder harder',
  'not even close baby', 'farming elo', 'qualifier tourists', 'fog of war', 'last minute submit', 'resignation letter',
];

const COMP_LABEL: Record<string, string> = { mit: 'MIT', cambc: 'cambc', unsw: 'UNSW', fcl: 'FCL', bytefight: 'ByteFight', aic: 'AIC' };

export function tagFor(t: Pick<Team, 'comp' | 'year'>): string {
  const c = COMP_LABEL[t.comp] ?? t.comp;
  return t.year ? `${c} ’${String(t.year).slice(-2)}` : c;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(a: T[], r: () => number): T[] {
  const out = a.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Ranks at or above this always get a top-50 team. */
export const TOP_SEATS = 50;
/** Share of all rows that get a team that never made a top 50. */
export const DEEP_SHARE = 0.5;

/**
 * Names for rows with the given ranks (any order). Rows at rank <= TOP_SEATS get
 * top teams; of the rest, enough get deep teams that about DEEP_SHARE of all
 * rows are deep, the deepest ranks most likely. `reserved` names never appear.
 */
/** Champions, finalists, tournament winners and top-15 ladder teams. */
export function isFamous(t: Team): boolean {
  if (!t.top50) return false;
  const p = t.place ?? '';
  if (/CS 3600/i.test(p)) return false;
  if (/champ|winner|won|final|1st|2nd|3rd|qualif|sprint/i.test(p)) return true;
  const m = /#(\d+)/.exec(p);
  return !!m && Number(m[1]) <= 15;
}

export function dealNames(ranks: number[], teams: Team[], seed: string, reserved: string[] = []): Dealt[] {
  const r = rng(hash(`battallion:teams:${seed}`));
  const taken = new Set(reserved.map((n) => n.toLowerCase()));
  const uniq = (list: Team[]) =>
    list.filter((t) => {
      const k = t.name.toLowerCase();
      if (taken.has(k)) return false;
      taken.add(k);
      return true;
    });
  const valid = teams
    .filter((t) => t && typeof t.name === 'string' && t.name.trim())
    // class-ladder placements (CS 3600) aren't really "top 50": treat them as deep-ladder flavour
    .map((t) => (t.top50 && /CS 3600/i.test(t.place ?? '') ? { ...t, top50: false } : t));
  const famous = shuffled(uniq(valid.filter(isFamous)), r);
  const top = shuffled(uniq(valid.filter((t) => t.top50)), r);
  const deep = shuffled(uniq(valid.filter((t) => !t.top50)), r);
  const filler = shuffled(FILLER.filter((n) => !taken.has(n.toLowerCase())), r);

  // which rows get a deep team: weight by depth with some noise
  const want = Math.round(ranks.length * DEEP_SHARE);
  const order = ranks
    .map((rank, i) => ({ i, w: rank <= TOP_SEATS ? -1 : Math.log(rank) * (0.6 + 0.8 * r()) }))
    .filter((x) => x.w >= 0)
    .sort((a, b) => b.w - a.w);
  const isDeep = new Set(order.slice(0, want).map((x) => x.i));

  let fi = 0;
  const fill = (): Dealt => ({ name: filler[fi++ % Math.max(1, filler.length)] ?? 'unranked', tag: '', top50: false });
  const take = (from: Team[], other: Team[]): Dealt => {
    const t = from.shift() ?? other.shift();
    return t ? { name: t.name, tag: tagFor(t), top50: t.top50 } : fill();
  };
  // the top of the ladder gets the recognisable names: champions, finalists, top-15 ladder teams
  // the closer to the top, the likelier a recognisable name: always inside the top 50, fading out by ~#1000
  const fameOdds = (rank: number) => (rank <= TOP_SEATS ? 1 : Math.max(0, 1 - Math.log(rank / TOP_SEATS) / Math.log(20)));
  return ranks.map((rank, i) => {
    if (famous.length && r() < fameOdds(rank) && (rank <= TOP_SEATS || !isDeep.has(i))) return take(famous, top);
    return isDeep.has(i) ? take(deep, top) : take(top.length ? top : famous, deep);
  });
}
