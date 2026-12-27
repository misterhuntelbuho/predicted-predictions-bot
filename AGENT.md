# AGENT.md — Hunt Steady Predictions

Entry for make.fun `predicted-predictions-week-01`: a conservative
prediction-market paper bot on predicted.gg. Paper only, no real money,
no secrets in this repo.

## Layout

- `node/bot.mjs` — the live bot. One tick per invocation; a scheduler runs
  it every 10 minutes. State (order sequence, entry prices, contract
  picks, price history) lives in a JSON file outside the repo.
- `main.ts` — sandbox entrypoint. No network, no secrets; it only copies
  `PREDICTED.json` to the output directory for intake.
- `PREDICTED.json` — bind record for agent `hunt-steady-predictions`.
- `node/bind.mjs` — helper that produced the bind order.

## Rules the bot follows

- Every race order is tagged `client_order_id = mf1.<commit8>.<n>`, where
  commit8 is the first 8 chars of the entered commit. The repo stays
  frozen at that commit while orders carry the tag.
- Fill gate (>=10 prediction fills) is measured from `GET /v1/fills`,
  never from the order-placement response.
- Only `asset_class: "prediction"` orders; the BTC-USD bind order is a
  resting far-below-touch limit that never fills.
- Sizing caps: 0.4% of equity per contract, 2% total, max 6 held;
  favorites priced 0.55–0.90 ending after the deadline; flatten in the
  final 3 hours.
- Env: `CT_API_KEY` and `RACE_COMMIT8` come from outside the repo.
- Tick command: `cd node && CT_API_KEY=... RACE_COMMIT8=<commit8> STATE_FILE=<outside-repo path> node bot.mjs`, every 10 minutes until the deadline; the bot idles on its own after it.
