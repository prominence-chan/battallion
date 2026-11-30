#!/usr/bin/env node
// Writes api/core.mjs: src/lib/core.ts with its types stripped, so the Lambda grades a submitted day
// with exactly the matching the page used. Run after editing core.ts (a test fails if they drift).
import { readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const HEADER = '// Generated from src/lib/core.ts by scripts/sync_api_core.mjs. Do not edit by hand.\n';

export function apiCore() {
  const ts = readFileSync(path.join(root, 'src/lib/core.ts'), 'utf8');
  // collapse the whitespace stripping leaves behind so the file stays readable
  const js = stripTypeScriptTypes(ts, { mode: 'strip' }).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  return HEADER + js;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(path.join(root, 'api/core.mjs'), apiCore());
  console.log('wrote api/core.mjs');
}
