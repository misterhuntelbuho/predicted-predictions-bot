# predicted-predictions-bot

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/misterhuntelbuho/predicted-predictions-bot/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/misterhuntelbuho/predicted-predictions-bot/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Hunt Steady Predictions: a very conservative prediction-market paper bot
on predicted.gg, built for make.fun's predicted-predictions-week-01 race.
Paper only — the account is simulated, no real money moves.

## Strategy

Binary contracts can jump to $0 or $1 on resolution, and the race scores
MPPM(gamma=10), whose variance penalty punishes exactly that. So positions
stay tiny and boring: the most traded open Polymarket contracts listed
on predicted.gg, either side, priced 0.55–0.90 (favorites; the NO side of
a longshot is often the favorite), spread at most 0.03, ending
at least 3 days after the race deadline so nothing held resolves inside
the scoring window. Entry only when the mid price (Polymarket public order
book) has been stable or rising over the last few ticks. Sizing is 0.4% of
equity per contract, 2% total, at most 6 held — a total wipeout costs
about 2% of equity. Exits on a 0.05 drop, a 0.06 gain, price ≥ 0.95,
36h max hold, a market ending within 48h, and a full flatten in the last
3 hours. The fill gate is measured from the platform's own fills record,
with a small $200 rotation guarantee in the last 36 hours if fills run
short. One tick per invocation; a scheduler runs it every 10 minutes.

## Run it

```sh
cd node
CT_API_KEY=... RACE_COMMIT8=<first 8 of entered commit> STATE_FILE=/path/to/bot-state.json node bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
