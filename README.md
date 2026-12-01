<div align="center">

<img src="assets/home.png" alt="Battallion" width="100%">
<h1>Battallion</h1>

<b>a daily battlecode trivia game</b><br>
the rarer your answer, the higher you climb<br><br>
<a href="https://battallion.pantheonofducks.com"><img src="https://img.shields.io/badge/play-battallion.pantheonofducks.com-7aa2ff?style=for-the-badge&labelColor=1f1f1f" alt="play"></a>
<img src="https://img.shields.io/badge/TypeScript-Vite-3178C6?style=for-the-badge&labelColor=1f1f1f&logo=typescript&logoColor=white" alt="TypeScript + Vite">
<img src="https://img.shields.io/badge/AWS-Lambda%20%C2%B7%20EC2-FF9900?style=for-the-badge&labelColor=1f1f1f&logo=amazonwebservices&logoColor=white" alt="AWS">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3a3a3a?style=for-the-badge&labelColor=1f1f1f" alt="MIT"></a>

<p>seven prompts a day about mit battlecode, cambridge battlecode, ai coliseum and the rest of the competitive bot-programming scene. name a unit, a team, an algorithm, a bit of lore. obvious answers barely move you, deep cuts launch you up a live ladder of real teams</p>

<table>
<tr>
<th width="160" align="center">plankton</th>
<th width="160" align="center">schooler</th>
<th width="160" align="center">rare</th>
<th width="160" align="center">deepcut</th>
<th width="160" align="center">gem</th>
</tr>
<tr>
<td align="center">everyone said it<br><sub>a nudge</sub></td>
<td align="center">you went to class<br><sub>a small climb</sub></td>
<td align="center">you were there<br><sub>a real climb</sub></td>
<td align="center">you read the postmortems<br><sub>a big climb</sub></td>
<td align="center">nobody else knew<br><sub>the biggest jump</sub></td>
</tr>
</table>

</div>

## how it plays

<img src="assets/reveal.png" alt="a round reveal" width="100%">

- 7 prompts a day, 255 points each, 700 max. everyone gets the same daily set
- each answer is graded by how rare it is among competitive battlecode players, and your rank animates up a ladder seeded with real teams and the lecture bots
- unlisted spellings and synonyms go to a judge that maps them onto listed answers, so "rat king" and "the king of rats" both count
- unlimited mode, an archive of past days, stats, and a daily player ladder with discord/google sign-in

<img src="assets/results.png" alt="results" width="100%">

## what's inside

| | |
|---|---|
| `src/` | the site (vite + typescript, no framework): the ladder world, round flow, reveal animations |
| `public/data/questions.json` | 74 prompts and about 7.1k graded answers with aliases, tiers and sources |
| `api/` | aws lambda front door: session tokens, rate limits, verdict cache, accounts, nicknames, the daily ladder, server-side re-grading |
| `judge/` | the judge worker on ec2 that decides whether an unlisted guess matches a listed answer |
| `research/`, `scripts/` | how the question set was scraped, researched, merged and validated |

## run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test
npm run build      # validates questions.json, typechecks, builds
```

## license

MIT
