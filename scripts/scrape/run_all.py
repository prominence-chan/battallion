#!/usr/bin/env python3
"""Run every rule-based scraper, then (optionally) the LLM tier pass and the merge.

  python3 scripts/scrape/run_all.py                 # scrape only: refresh research/scraped/*.json
  python3 scripts/scrape/run_all.py --tier          # + tier any new untiered names (claude -p, batched)
  python3 scripts/scrape/run_all.py --tier --merge  # + scripts/merge_research.py and npm run validate
  python3 scripts/scrape/run_all.py --only bot_modules mit_engine

Scrapers run one at a time (shallow clones into temp dirs, deleted afterwards). See research/SCRAPE.md.
"""
import argparse, json, pathlib, subprocess, sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
NOT_SCRAPERS = {"common", "tier_llm", "run_all", "pypi_wheel"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--tier", action="store_true")
    ap.add_argument("--merge", action="store_true")
    a = ap.parse_args()
    scrapers = sorted(p for p in HERE.glob("*.py") if p.stem not in NOT_SCRAPERS)
    if a.only:
        scrapers = [p for p in scrapers if p.stem in a.only]
    failed = []
    for p in scrapers:
        print(f"== {p.name}", flush=True)
        if subprocess.run([sys.executable, str(p)], cwd=ROOT).returncode != 0:
            failed.append(p.name)
    if a.tier:
        for f in sorted((ROOT / "research" / "scraped").glob("*.json")):
            qid = json.loads(f.read_text())["qid"]
            subprocess.run([sys.executable, str(HERE / "tier_llm.py"), qid], cwd=ROOT)
    if a.merge:
        subprocess.run([sys.executable, str(ROOT / "scripts" / "merge_research.py")], cwd=ROOT, check=True)
        subprocess.run(["npm", "run", "validate"], cwd=ROOT, check=True)
    if failed:
        print("failed:", ", ".join(failed))
        sys.exit(1)


if __name__ == "__main__":
    main()
