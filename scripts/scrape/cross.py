"""Rule-based scrapers for the cross-competition prompts.

Only cross-bot-language is cleanly rule-based: the languages a competition officially accepts are listed in
structured public sources (starter-kit directories, the Google AI Challenge compile table, CodinGame's language API).
The other cross-* prompts were judged not scrapeable (see research/SCRAPE.md) and are researched by hand instead.

  python3 scripts/scrape/cross.py [--only cross-bot-language]
"""
import json, re, sys, urllib.request, pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import common  # noqa: E402

SCRAPER = "scripts/scrape/cross.py"
GH = "https://api.github.com"

# Starter-kit / SDK directories: (competition label, owner/repo, path, how to read the language from an entry name)
KIT_DIRS = [
    ("Halite I", "HaliteChallenge/Halite", "airesources", None),
    ("Halite II", "HaliteChallenge/Halite-II", "airesources", None),
    ("Halite III", "HaliteChallenge/Halite-III", "starter_kits", None),
    ("Lux AI S1", "Lux-AI-Challenge/Lux-Design-S1", "kits", None),
    ("Lux AI S2", "Lux-AI-Challenge/Lux-Design-S2", "kits", None),
    ("Lux AI S3", "Lux-AI-Challenge/Lux-Design-S3", "kits", None),
    ("Robocode Tank Royale", "robocode-dev/tank-royale", "bot-api", None),
    ("MIT 2018", "battlecode/battlecode-2018", "", r"^examplefuncsplayer-([a-z]+)$"),
]
# Google AI Challenge: the worker's compile table is the list of languages the servers actually accepted.
AIC_COMPILER = ("aichallenge/aichallenge", "worker/compiler.py")
# Battlesnake: the official starter snakes (one repo per language).
BATTLESNAKE_ORG = "BattlesnakeOfficial"
# CodinGame: public language list used by its bot contests.
CODINGAME_API = "https://www.codingame.com/services/ProgrammingLanguage/findAllIds"

# Tiny normalisation table: directory/enum spellings -> the language's usual name. Anything not listed is kept
# as written (title-cased dirs like "Haskell" are already canonical).
CANON = {
    "c++": "C++", "cpp": "C++", "c++11": "C++", "c": "C", "csharp": "C#", "c#": "C#", "dotnet": "C#",
    "fsharp": "F#", "f#": "F#", "javascript": "JavaScript", "js": "JavaScript", "ts": "TypeScript",
    "typescript": "TypeScript", "python": "Python", "python3": "Python", "java": "Java", "go": "Go",
    "golang": "Go", "rust": "Rust", "kotlin": "Kotlin", "ruby": "Ruby", "scala": "Scala", "swift": "Swift",
    "ocaml": "OCaml", "php": "PHP", "julia": "Julia", "clojure": "Clojure", "dart": "Dart", "elixir": "Elixir",
    "haskell": "Haskell", "d": "D", "perl": "Perl", "lua": "Lua", "pascal": "Pascal", "groovy": "Groovy",
    "common-lisp": "Common Lisp", "common_lisp": "Common Lisp", "lisp": "Common Lisp", "cython3": "Cython",
    "racket": "Racket", "scheme": "Scheme", "tcl": "Tcl", "ada": "Ada", "erlang": "Erlang",
    "coffeescript": "CoffeeScript", "octave": "Octave", "vb": "VB.NET", "vb.net": "VB.NET",
    "objectivec": "Objective-C", "bash": "Bash",
}
# Not languages (helper dirs, ML kits, tests) or runtimes rather than languages.
STOP = {"sockets", "ml-starterbot-python", "starterkitdocs", "readme.md", "benchmark", "ml", "rl",
        "tests", "makefile", ".gitignore", "pypy"}
EXTRA_ALIASES = {"VB.NET": ["Visual Basic", "VB"], "Objective-C": ["objc"], "Bash": ["shell"],
                 "Octave": ["gnu octave"], "Tcl": ["tcl/tk"]}


def gh_json(path: str):
    req = urllib.request.Request(GH + path, headers={**common.UA, "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def head_sha(repo: str) -> str:
    return gh_json(f"/repos/{repo}/commits/HEAD")["sha"]


def canon(raw: str):
    k = raw.strip().lower()
    k = re.sub(r"-old$", "", k)
    k = re.sub(r"-\d{4}$", "", k)  # starter-snake-ruby-2018
    if not k or k in STOP:
        return None
    return CANON.get(k, raw.strip())


def cross_bot_language():
    hits: dict[str, dict] = {}
    sources = []

    def add(lang, comp, raw):
        if not lang:
            return
        h = hits.setdefault(lang, {"competitions": [], "raw": []})
        if comp not in h["competitions"]:
            h["competitions"].append(comp)
        if raw not in h["raw"]:
            h["raw"].append(raw)

    for comp, repo, path, pat in KIT_DIRS:
        sha = head_sha(repo)
        entries = gh_json(f"/repos/{repo}/contents/{path}?ref={sha}")
        sources.append(f"https://github.com/{repo}/tree/{sha}/{path}")
        for e in entries:
            if e["type"] != "dir":
                continue
            name = e["name"]
            if pat:
                m = re.match(pat, name)
                if not m:
                    continue
                name = m.group(1)
            add(canon(name), comp, e["name"])

    repo, path = AIC_COMPILER
    sha = head_sha(repo)
    src = common.fetch(f"https://raw.githubusercontent.com/{repo}/{sha}/{path}")
    sources.append(f"https://github.com/{repo}/blob/{sha}/{path}")
    for name in re.findall(r'^\s*Language\("([^"]+)"', src, flags=re.M):
        add(canon(name), "Google AI Challenge (compile table)", name)

    repos = gh_json(f"/orgs/{BATTLESNAKE_ORG}/repos?per_page=100")
    for r in repos:
        m = re.match(r"^starter-snake-(.+)$", r["name"])
        if m:
            add(canon(m.group(1)), "Battlesnake starter snakes", r["name"])
    sources.append(f"https://github.com/{BATTLESNAKE_ORG} (starter-snake-* repos)")

    req = urllib.request.Request(CODINGAME_API, data=b"[]", method="POST",
                                 headers={**common.UA, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        cg = json.load(r)
    sources.append(CODINGAME_API + " (POST [])")
    for name in cg:
        add(canon(name), "CodinGame", name)

    answers = []
    for lang, h in hits.items():
        raw_alias = [x for x in h["raw"] if common.norm(x) != common.norm(lang)
                     and not re.match(r"^(examplefuncsplayer|starter-snake)-", x)]
        answers.append({
            "answer": lang,
            "aliases": common.aliases_for(lang, [*EXTRA_ALIASES.get(lang, []), *raw_alias])[:6],
            "note": "; ".join(h["competitions"]),
            "signals": {"n_competitions": len(h["competitions"]), "competitions": h["competitions"]},
        })
    return common.write("cross-bot-language", SCRAPER, sources, answers)


SCRAPERS = {"cross-bot-language": cross_bot_language}

if __name__ == "__main__":
    only = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else None
    for qid, fn in SCRAPERS.items():
        if only is None or qid == only:
            fn()
