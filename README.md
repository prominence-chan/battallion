# Battallion

A daily battlecode trivia game: name an answer to each prompt, and the rarer it is among competitive battlecode players, the higher you climb the ladder. Play at https://battallion.pantheonofducks.com.

- `src/`: the site (Vite + TypeScript)
- `public/data/questions.json`: prompts, answers, tiers and sources
- `api/`: the judge front door and player accounts (AWS Lambda: session tokens, rate limits, verdict cache; Discord/Google sign-in, nicknames, the daily player ladder, server-side re-grading of submitted days)
- `judge/`: the judge worker that maps unlisted spellings onto listed answers
- `research/`, `scripts/`: how the question set was researched, merged and validated

```
npm install
npm run dev
npm test
```

MIT licensed.
