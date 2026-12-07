# token-radar-01-v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/partpartong/token-radar-01-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/partpartong/token-radar-01-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: every pre-token protocol ranked by launch readiness, with an implied fully-diluted valuation for each. Readiness R = 0.40 × velocity (7d TVL change) + 0.25 × maturity (age) + 0.20 × scale (log TVL) + 0.15 × category heat, calibrated on the DefiLlama set as of 2026-11-14 (median mcap/TVL 0.2460 over 119 live-token comparables). The board is the 40-protocol watchlist plus the clean early set (pre-token, TVL ≥ $10M, no CEX / bridges / liquid staking / exchange-prefixed / version-suffixed / wrapped-staked names) — 268 rows in the 2026-11-14 snapshot.

## Run it

```sh
node main.ts --fetch --out ./dashboard
```

This pulls DefiLlama's protocol list, pins it to `data/protocols-<date>.json`, builds `dashboard/board.json` and `dossier.json`. To rebuild from a pinned snapshot (byte-identical output):

```sh
node main.ts --snapshot data/protocols-2026-11-14.json --out ./dashboard
```

Then serve the dashboard directory (for example `npx serve dashboard` or `python3 -m http.server --directory dashboard`) and open `index.html`. `lib/model.ts` holds the calibrated model; `main.ts` holds the fetch, board build and dossier steps; `vendor/makefun-board.ts` is make.fun's dossier library, copied unchanged.

## License

MIT. See [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?ref=z9rvw19w&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
