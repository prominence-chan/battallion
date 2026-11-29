// Tier insignia: rank chevrons in the spirit of a ladder, drawn in currentColor.
// (The share text keeps the emoji so results paste anywhere.)
import type { Grade } from './lib/core.ts';

const S = 'fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"';

const chevrons = (n: number) => {
  let d = '';
  const top = 12 - (n - 1) * 3;
  for (let k = 0; k < n; k++) {
    const y = top + k * 6;
    d += `M5 ${y + 4}L12 ${y - 2}L19 ${y + 4}`;
  }
  return `<path d="${d}" ${S}/>`;
};

const PATHS: Record<Grade, string> = {
  // the same thing, over and over
  plankton: `<path d="M6 8h12M6 12h12M6 16h12" ${S} stroke-width="2.2" opacity=".9"/>`,
  // around the wall, not through it
  tooclever: `<path d="M12 4v16" ${S} stroke-width="2"/><path d="M5 16c0-7 14-9 14-2" ${S}/><path d="M16 11.5l3 2.5 1.5-3.6" ${S} stroke-width="2.2"/>`,
  schooler: chevrons(1),
  rare: chevrons(2),
  deepcut: chevrons(3),
  gem: `<path d="M4 18h16M5 15l-1-8 5 4 3-6 3 6 5-4-1 8z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>`,
  miss: `<rect x="5" y="5" width="14" height="14" rx="3" ${S} stroke-width="2.2"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5" ${S} stroke-width="2.2"/>`,
};

export function tierIcon(g: Grade, cls = 'ti'): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[g]}</svg>`;
}
