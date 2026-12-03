"""Merge research/*.json + luna_*.json fixes into public/data/questions.json."""
import json, re, unicodedata, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
R = root / "research"
DROP = {
    "mit-bc25-finalists", "mit-bc26-finalists",  # covered by mit-finalist-2023-2026
    "bytefight-2026-paint-mechanic", "bytefight-2025-snake-mechanic",
    "bytefight-2025-snake-playerboard-method", "bytefight-map",
}
KEEP_DESPITE_LUNA = {("mit-resource-any-year", "Bytecodes"), ("cross-tournament-stage", "Postmortem")}  # intentional loophole answer
def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", s)
qs, seen = [], set()
for f in ["mit_history", "algorithms_meta", "cambc_lore", "cross_comp", "other_comps", "discord_lore", "aic"]:
    d = json.load(open(R / f"{f}.json"))
    fix = json.load(open(R / f"luna_{f}.json")) if (R / f"luna_{f}.json").exists() else {}
    byid = {q["id"]: q for q in d["questions"]}
    for r in fix.get("remove", []):
        q = byid.get(r["qid"])
        if q and (r["qid"], r["answer"]) not in KEEP_DESPITE_LUNA:
            q["answers"] = [a for a in q["answers"] if norm(a["answer"]) != norm(r["answer"]) or a.get("gem")]
    for a in fix.get("add", []):
        q = byid.get(a["qid"])
        if not q: continue
        names = {norm(x) for ans in q["answers"] for x in [ans["answer"], *ans.get("aliases", [])]}
        if norm(a["answer"]) in names: continue
        q["answers"].append({"answer": a["answer"], "aliases": [x for x in a.get("aliases", []) if norm(x) not in names],
                             "tier": a.get("tier", "rare"), "gem": False, "note": a.get("note", "")})
    for rt in fix.get("retier", []):
        q = byid.get(rt["qid"])
        for ans in (q["answers"] if q else []):
            if norm(ans["answer"]) == norm(rt["answer"]) and rt["to"] in ("plankton","tooclever","schooler","rare","deepcut"):
                ans["tier"] = rt["to"]
    for al in fix.get("aliases", []):
        q = byid.get(al["qid"])
        if not q: continue
        taken = {norm(x) for ans in q["answers"] for x in [ans["answer"], *ans.get("aliases", [])]}
        for ans in q["answers"]:
            if norm(ans["answer"]) == norm(al["answer"]):
                for x in al["add"]:
                    if norm(x) not in taken: ans.setdefault("aliases", []).append(x); taken.add(norm(x))
    for q in d["questions"]:
        if q["id"] in DROP or q["id"] in seen: continue
        seen.add(q["id"]); qs.append(q)
# hand-redone prompts that replace the original research outright
LOCAL_LABELS = {"/Users/yufan/Downloads/Hades (local Hades with voronoi_core)": "Pantheon Hades source (voronoi_core)",
                "/Users/yufan/Desktop/Development/FlorentCodeLeague/postmortem.pdf": "Florent Code League postmortem",
                "/Users/yufan/Desktop/Development/cambc-olympus-oss": "cambc-olympus-oss",
                "/Users/yufan/Desktop/Development/FlorentCodeLeague/bots": "Florent Code League finalist bots"}
for f in ["bot_module_v2"]:
    for nq in json.load(open(R / f"{f}.json"))["questions"]:
        nq["sources"] = [LOCAL_LABELS.get(x, x) for x in nq.get("sources", [])]
        qs = [nq if q["id"] == nq["id"] else q for q in qs]
def fixups(q):
    A = q["answers"]
    if q["id"] == "game-action-exception-type":
        a1 = [a for a in A if a["answer"] == "NOT_ENOUGH_RESOURCE"]; a2 = [a for a in A if a["answer"] == "NOT_ENOUGH_RESOURCES"]
        if a1 and a2:
            a1[0]["note"] = (a1[0].get("note", "") + " / NOT_ENOUGH_RESOURCES in other years").strip(" /")
            A.remove(a2[0])
    if q["id"] == "bc-data-structure":
        for a in A:
            if a["answer"].startswith("Circular linked list"):
                a["aliases"] = [x for x in a.get("aliases", []) if norm(x) != "linkedlist"]
    if q["id"] == "unsw-2026-helper-method":
        for base in ("get_tile", "make_move"):
            one = [a for a in A if a["answer"] == base]; many = [a for a in A if a["answer"] == base + "s"]
            if one and many:
                one[0]["note"] = (one[0].get("note", "") + f" / {base}s also exists").strip(" /")
                A.remove(many[0])
    # names with nothing typeable (emoji/hieroglyphs/CJK only) and no aliases can't be matched: drop them
    A[:] = [a for a in A if norm(a["answer"]) or any(norm(x) for x in a.get("aliases", []))]
    # RoboCraft shouldn't sit alone in the test (tooclever) tier
    for a in A:
        if a["answer"] == "RoboCraft" and a["tier"] == "tooclever":
            a["tier"] = "deepcut" if q["id"] == "mit-game-title" else "rare"
    for a in A:
        if not norm(a["answer"]):
            al = [x for x in a.get("aliases", []) if norm(x)]
            if a["answer"] == "剑桥夜爬者": a["answer"] = "Cambridge Night Climbers (剑桥夜爬者)"
            elif al: a["answer"] = f"{al[0]} ({a['answer']})"
for q in qs: fixups(q)

# ---- additions: researched (research/additions_*.json) and rule-based scraped lists (research/scraped/*.json) ----
# Both only ADD answers; hand-curated answers, tiers, gems and notes above stay as they are.
import sys; sys.path.insert(0, str(root / "scripts" / "scrape"))
from common import norm as cnorm  # the matcher's normalize() (plural-aware), so nothing added can collide
TIER_OK = ("plankton", "tooclever", "schooler", "rare", "deepcut")
INLINE_MAX = 300  # past this many answers, scraped extras go to q["more"]: matched locally, not sent to the judge
byid = {q["id"]: q for q in qs}
def taken_keys(q):
    return {cnorm(x) for ans in q["answers"] + q.get("more", []) for x in [ans["answer"], *ans.get("aliases", [])]}
# later additions files go last so answers already out keep their indices (the judge and verdict cache use them)
ADD_LAST = ["additions_aic.json", "additions_winners.json"]
for f in sorted(R.glob("additions_*.json"), key=lambda f: (ADD_LAST.index(f.name) if f.name in ADD_LAST else -1, f.name)):
    for a in json.load(open(f)).get("add", []):
        q = byid.get(a.get("qid"))
        if not q or a.get("tier") not in TIER_OK: continue
        taken = taken_keys(q)
        if not cnorm(a["answer"]) or cnorm(a["answer"]) in taken: continue
        al = []
        for x in a.get("aliases", []):
            if cnorm(x) and cnorm(x) not in taken and cnorm(x) != cnorm(a["answer"]) and cnorm(x) not in map(norm, al): al.append(x)
        q["answers"].append({"answer": a["answer"], "aliases": al, "tier": a["tier"], "gem": False, "note": a.get("note", "")})
        if a.get("source") and a["source"] not in q.setdefault("sources", []): q["sources"].append(a["source"])
for f in sorted((R / "scraped").glob("*.json")):
    sc = json.load(open(f))
    q = byid.get(sc.get("qid"))
    if not q: print("  ! scraped file for unknown qid", f.name); continue
    tf = R / "scraped" / "tiers" / f.name
    tj = json.load(open(tf)) if tf.exists() else {}
    tiers, gems, drop = tj.get("tiers", {}), tj.get("gems", {}), {cnorm(x) for x in tj.get("drop", [])}
    gem_room = 2 - sum(1 for a in q["answers"] if a.get("gem"))
    taken = taken_keys(q)
    new, untiered = [], 0
    for a in sc["answers"]:
        k = cnorm(a["answer"])
        if not k or k in taken or k in drop: continue
        tier = tiers.get(a["answer"])
        if tier not in TIER_OK:
            untiered += 1
            tier = "deepcut" if a.get("signals", {}).get("teams", 1) <= 1 else "rare"
        al = []
        for x in a.get("aliases", []):
            kx = cnorm(x)
            if kx and kx not in taken and kx != k: al.append(x); taken.add(kx)
        taken.add(k)
        e = {"answer": a["answer"], "aliases": al, "tier": tier, "note": a.get("note", "")}
        if a["answer"] in gems and gem_room > 0 and tier in ("rare", "deepcut"):
            e["gem"] = True; e["gem_reason"] = gems[a["answer"]]; gem_room -= 1
        if not al: del e["aliases"]
        new.append(e)
    if not new: continue
    src = f"Scraped by {sc.get('scraper', 'scripts/scrape')} ({len(sc.get('sources', []))} sources, see research/scraped/{f.name})"
    q.setdefault("sources", []).append(src)
    if len(q["answers"]) + len(q.get("more", [])) + len(new) <= INLINE_MAX and not q.get("more"):
        for e in new: e.setdefault("gem", False)
        q["answers"].extend(new)
    else:
        q.setdefault("more", []).extend(new)
    print(f"  scraped {q['id']}: +{len(new)}" + (f" ({untiered} untiered, rule default)" if untiered else ""))
out = root / "public" / "data" / "questions.json"
# keep the frozen sets for days that already went out (run scripts/freeze_days.mjs first)
days = json.load(open(out)).get("days", {}) if out.exists() else {}
json.dump({"questions": qs, "days": days}, open(out, "w"), indent=1, ensure_ascii=False)
print(len(qs), "prompts,", sum(len(q["answers"]) for q in qs), "answers +", sum(len(q.get("more", [])) for q in qs), "scraped extras (more) ->", out)
