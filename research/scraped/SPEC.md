# Scrape / research output spec (shared by all scrapers and research passes)

## Scraped prompts (rule-based)
- Scraper: `scripts/scrape/<name>.py` (Python 3.13 stdlib only; may `import common` from scripts/scrape/common.py).
  CLI: `python3 scripts/scrape/<name>.py` writes every qid it owns; `--only <qid>` optional. Must be reproducible:
  fetch from public URLs / shallow git clones into a temp dir (common.tempdir + common.shallow_clone), delete after.
  Pin what you read in `sources` (repo@sha or URL). No hand-typed answer lists inside scrapers, except tiny
  stoplists/filters and the list of repos/URLs to read.
- Output: `research/scraped/<qid>.json` via `common.write(qid, scraper, sources, answers)`:
  answers = [{"answer": canonical name as it appears in the source, "aliases": [...only forms normalize() can't derive...],
              "note": "short provenance, e.g. 'BC2016 RobotType'", "signals": {rule-based counts, years, files}}]
  normalize() (src/lib/core.ts; common.norm) lowercases, drops non-alphanumerics, a leading "the", and a trailing plural
  "s" on the last word, so CamelCase/snake_case/spaced variants match already. Useful aliases are things like
  the SCREAMING_ENUM name vs the human name ("ENLIGHTENMENT_CENTER" / "Enlightenment Center"), with/without year, etc.
- Tiers: `research/scraped/tiers/<qid>.json` = your judgement (not rule-based), for answers in the scraped file that
  are NOT already in the live list (public/data/questions.json; compare with common.norm over answer+aliases):
  {"qid": "...", "tiers": {"<answer exactly as in scraped file>": "plankton|schooler|rare|deepcut|tooclever", ...},
   "gems": {"<answer>": "gem_reason"}   # optional; ONLY if the live question has < 2 gems, at most (2 - current) gems,
                                        # and only for a genuinely great champion pick (gem tier must be rare/deepcut)
   "drop": ["<answer>", ...]}           # optional: scraped names that should not be accepted (junk / wrong for prompt)
  Tier scheme: research/BRIEF.md + src/lib/core.ts (plankton 10 = everyone says it; schooler 30 = solid common-ish;
  rare 60 = genuinely uncommon; deepcut 85 = true obscurity; tooclever 15 = loophole answer, rare). Use rule signals
  (how many years/teams/sources contain it) as input but judge per answer: a famous concept found in one repo can
  still be schooler. New answers are usually rare/deepcut since the obvious ones are already listed.
- Never edit existing answers/tiers/gems/notes in questions.json or research/*.json.

## Researched prompts (not rule-based)
- Write `research/additions_<area>.json`: {"add": [{"qid": "...", "answer": "...", "aliases": [...], "tier": "schooler|rare|deepcut",
  "note": "short fact, competition/year", "source": "url"}]}. Only verified, real answers missing from the live list
  (check with common.norm against answer+aliases, and that they don't near-duplicate an existing answer).
  Cite a source per addition. No private info (DMs, personal details beyond public handles/team names).

## Hygiene
- Shared Mac: at most one clone / heavy process at a time per worker, shallow clones only, temp dirs deleted afterwards.
- Do NOT touch public/data/questions.json, scripts/merge_research.py, src/, test/ (the coordinator merges).
- Do not read or mention local directories outside this repo; use public sources (GitHub via `gh` with
  GH_CONFIG_DIR=~/.config/gh-prominence, web).
