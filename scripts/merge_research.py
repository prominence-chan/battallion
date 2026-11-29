"""Merge research/*.json + luna_*.json fixes into public/data/questions.json."""
import json, re, unicodedata, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
R = root / "research"
DROP = {"mit-bc25-finalists", "mit-bc26-finalists"}  # covered by mit-finalist-2023-2026
KEEP_DESPITE_LUNA = {("mit-resource-any-year", "Bytecodes"), ("cross-tournament-stage", "Postmortem")}  # intentional loophole answer
def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", s)
qs, seen = [], set()
for f in ["mit_history", "algorithms_meta", "cambc_lore", "cross_comp", "other_comps", "discord_lore"]:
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
for f in ["bot_module_v2"]:
    for nq in json.load(open(R / f"{f}.json"))["questions"]:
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
out = root / "public" / "data" / "questions.json"
# keep the frozen sets for days that already went out (run scripts/freeze_days.mjs first)
days = json.load(open(out)).get("days", {}) if out.exists() else {}
json.dump({"questions": qs, "days": days}, open(out, "w"), indent=1, ensure_ascii=False)
print(len(qs), "prompts,", sum(len(q["answers"]) for q in qs), "answers ->", out)
