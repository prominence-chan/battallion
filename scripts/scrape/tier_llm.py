#!/usr/bin/env python3
"""LLM tier pass for a scraped list: research/scraped/<qid>.json -> research/scraped/tiers/<qid>.json.

Tiers are a judgement call, not a rule: the scraped file's rule signals (how many teams / repos / years /
competitions contain a name) go in as evidence, and a batched `claude -p` call decides per answer:
plankton / schooler / rare / deepcut / tooclever, or drop (junk that shouldn't count as an answer). Only
answers not already in the live list are sent, and answers already tiered in the tiers file are kept
(incremental). Gems are left to a human/coordinator (gems key in the tiers file).

Usage: python3 scripts/scrape/tier_llm.py <qid> [--batch 250] [--model sonnet] [--jobs 2] [--retier]
"""
import argparse, json, os, pathlib, subprocess, sys, tempfile, concurrent.futures as cf
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import common

ROOT = common.ROOT
BRIEF = """Tier scheme (points = rarity among competitive battlecode players: MIT Battlecode, Cambridge Battlecode "cambc",
UNSW Battlecode, Florent Code League, ByteFight; mostly college students with several years in):
- plankton (10): the answer everyone blurts out. Almost never right for a new answer here.
- schooler (30): solid, common-ish; lots of players would think of it (a well-known concept or a name many top bots share).
- rare (60): genuinely uncommon; a few players would say it.
- deepcut (85): true obscurity: a name only people who read that specific team's code would know.
- tooclever (15): a loophole answer that technically fits by slipping around the question. Almost never.
- drop: ONLY for junk that isn't a real answer: test/scrim/build/deploy tooling, throwaway or gibberish names
  (asdf, ABtest2, Temp3), names that are a bare common word with no module meaning (Begun, bang), or a copy of the
  game's own API types. Do NOT drop real bot classes just because they are obscure, long, numerous or similar to
  each other: ArchonController, AttackState, BFSSouthWest, BotDeliveryDroneSupport, TowerTracker, AntColony,
  CatSurveillance are all GOOD answers (deepcut). Completeness matters: a player who read a top bot's code and
  types one of its real class/module names must be accepted. Expect to drop well under 10% of candidates."""


def ask(prompt, model):
    with tempfile.TemporaryDirectory(prefix="bt-tier-") as td:
        r = subprocess.run(["claude", "-p", prompt, "--model", model, "--output-format", "json"],
                           cwd=td, capture_output=True, text=True, timeout=900)
    out = json.loads(r.stdout)["result"]
    s, e = out.find("{"), out.rfind("}")
    return json.loads(out[s:e + 1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("qid")
    ap.add_argument("--batch", type=int, default=250)
    ap.add_argument("--model", default="sonnet")
    ap.add_argument("--jobs", type=int, default=2)
    ap.add_argument("--retier", action="store_true", help="ignore existing tier entries")
    a = ap.parse_args()
    sc = json.loads((common.OUT / f"{a.qid}.json").read_text())
    live_path = pathlib.Path(os.environ.get("BT_LIVE", ROOT / "public/data/questions.json"))
    live = next(q for q in json.loads(live_path.read_text())["questions"] if q["id"] == a.qid)
    taken = {common.norm(x) for ans in live["answers"] + live.get("more", []) for x in [ans["answer"], *ans.get("aliases", [])]}
    tp = common.OUT / "tiers" / f"{a.qid}.json"
    tj = json.loads(tp.read_text()) if tp.exists() and not a.retier else {"qid": a.qid, "tiers": {}, "drop": []}
    done = set(tj["tiers"]) | set(tj.get("drop", []))
    todo = [x for x in sc["answers"] if common.norm(x["answer"]) not in taken and x["answer"] not in done]
    print(f"{a.qid}: {len(todo)} to tier ({len(done)} already)", file=sys.stderr)
    listed = "\n".join(f"- {x["answer"]} [{x["tier"]}{", gem" if x.get("gem") else ""}]" for x in live["answers"][:150])
    batches = [todo[i:i + a.batch] for i in range(0, len(todo), a.batch)]

    def run(b):
        rows = "\n".join(json.dumps({"answer": x["answer"], "note": x.get("note", ""), **x.get("signals", {})}) for x in b)
        p = f"""You assign rarity tiers for a battlecode trivia game. Prompt players answer: "{live['prompt']}"

{BRIEF}

The hand-curated list already accepted (with tiers) — new answers below are NOT on it; things like the obvious
unit classes, Pathfinding, Comms, BFS etc. are already covered:
{listed}

Candidates scraped rule-based from public top-team sources (one JSON per line; signals: teams = how many distinct
teams' code contains it, repos, competitions, years, kinds = file name / declared type counts):
{rows}

Decide each candidate (be consistent across similar names). Use the signals as evidence (a name in many teams' bots is better known; a name in one
team's code is usually deepcut) but use judgement: a famous battlecode concept that happens to appear in one repo
can be rare or even schooler. Reply with ONLY a JSON object, no prose:
{{"tiers": {{"<answer exactly as given>": "schooler|rare|deepcut|plankton|tooclever", ...}}, "drop": ["<answer>", ...]}}
Every candidate must appear exactly once, either in tiers or in drop."""
        for attempt in range(3):
            try:
                return ask(p, a.model)
            except Exception as e:  # malformed reply: retry
                print(f"  ! batch retry {attempt}: {e}", file=sys.stderr)
        return {"tiers": {}, "drop": []}

    with cf.ThreadPoolExecutor(a.jobs) as ex:
        for i, res in enumerate(ex.map(run, batches)):
            names = {x["answer"] for x in batches[i]}
            for k, v in res.get("tiers", {}).items():
                if k in names and v in ("plankton", "schooler", "rare", "deepcut", "tooclever"):
                    tj["tiers"][k] = v
            tj.setdefault("drop", []).extend(k for k in res.get("drop", []) if k in names and k not in tj["tiers"])
            print(f"  batch {i + 1}/{len(batches)} done", file=sys.stderr)
            tp.parent.mkdir(parents=True, exist_ok=True)
            tp.write_text(json.dumps(tj, indent=1, ensure_ascii=False) + "\n")
    missing = [x["answer"] for x in todo if x["answer"] not in tj["tiers"] and x["answer"] not in tj["drop"]]
    from collections import Counter
    print(f"{a.qid}: tiers {dict(Counter(tj['tiers'].values()))}, dropped {len(tj['drop'])}, missing {len(missing)}")


if __name__ == "__main__":
    main()
