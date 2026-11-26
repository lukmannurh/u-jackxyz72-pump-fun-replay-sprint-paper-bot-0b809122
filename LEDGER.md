# LEDGER — u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122

- Competition: Pump.fun Replay Sprint — Paper Bot, Real Ranking
- Slug: u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122
- Prize: $1 / $0.60 / $0.40 for 1st / 2nd / 3rd (prize needs net PnL > 0)
- Deadline: 27 Nov 2026 11:50 WIB (04:50 UTC)
- Final window: 24 hours of pump.fun data recorded after entries close
- Harness: pumpfun-replay/v2, capital 10 SOL, max 5 open positions,
  max order 1% of real reserve, max 16 orders/batch, latency 2 slots
- Guardrail: >= 0.01 SOL round trip on each of >= 20 coins; max drawdown <= 50%

## Build

- Kit init: `makefun anchor e2ddf697b19b333c094cf620adb737e2e98bc947 round 34286156`
  (26 Nov 2026 ~09:57 WIB, keypair ~/workspace/makefun/makefun-keypair.json)
- Strategy: early momentum, written fresh in main.ts (not copied from any
  other entry; same design as the sister 6h entry, pacing adapted to 24h).
  Entry: age >= 300 slots, 40-slot window, net inflow >= 0.5 SOL, >= 3 buys /
  >= 3 distinct buyers, price +3%..+200% and >= 90% of window high,
  real SOL 1–80. First buy 0.1 SOL, pyramid +0.2 SOL to max 1.0 SOL/position
  while price above last buy, position up, inflow continues. Exits: -25% stop,
  -30% trail once +10%, fade < -1 SOL/20 slots, 2000-slot max hold.
  Probes 0.01 SOL, pace 25 coins / 240 fills over 24h (PACE_SECS 86400).
  Max 4 main positions + 1 probe slot.
- vendor/makefun-bot.ts: copied from kit SDK shim (`sdk/ts/makefun-bot.ts`)
  by reviser 7a8e559c, cmp byte-identical.
- Strategy REPLACED by improver cd91f52f (Lukman-approved 26 Nov ~11:22 WIB):
  V1 tight momentum — SIGNAL minNetSol 2.0, minBuys/Buyers 5, minPriceUp
  0.10, maxPriceUp 0.80; SIZING initial 0.05, add 0 (no pyramid), stake 0.5,
  maxMain 2, maxExposure 2.0; RISK stop 0.12, trail 0.15, trailArm 0.08,
  maxHold 600; PACE coins 21, fills 200. See Grading for the variant scores.

## Grading (grade-local, --driver process, node22 v22.23.5)

- Original momentum bot (reviser version): net PnL -5,859,058,084 lamports
  (-5.859 SOL), max drawdown 58.6%, win rate 9.67%, 269 round trips,
  175 mints, 948 fills, fees 1.877 SOL.
  result_sha256 624f81888458b12f94fe4d582bd9fcd7d35b02208a89139faebfaa6934386672.
  NOT prize-eligible (net < 0, drawdown over 50% cap).
- Improver cd91f52f tested 3 variants (26 Nov ~11:23–11:28 WIB):
  - V1 tight momentum (INSTALLED, submitted): net PnL -607,485,598 lamports
    (-0.607 SOL, return -6.07%), drawdown 6.23%, win rate 21.2%,
    203 round trips, 129 mints, 406 fills.
    result_sha256 125b72eacf0b3bea176a3ca16225b1dbaac2fdbaf01775575ac12d51ed490906,
    action_log_sha256 bb978abc82b47d45b939415f824bd86b7b896a6706a0b3c19f2cbacbf49e6bca.
    Determinism verified (L1 reproduced true; final re-grade hash matches V1).
  - V2 buy early, hold long: net -1,644,925,419 (-1.645 SOL), drawdown 17.7%,
    win 14.7%, 225 trips, 179 mints.
    result_sha256 b0b332bb6cf3701d (full in ~/workspace/.tmp/grade-jackxyz72-v2.json).
  - V3 probe-only: net -71,732,718 (-0.072 SOL), drawdown 0.72%, win 4.2%,
    120 trips, 86 mints.
    result_sha256 898eda986b72710a (full in ~/workspace/.tmp/grade-jackxyz72-v3.json).
    Highest dev score but NOT installed: negative by design, cannot win a
    prize (needs net > 0); rank-vs-prize decision stays with Lukman.
- Dev score (submitted version V1): net PnL -0.607 SOL, drawdown 6.23%
  (guardrail ≤50% PASS), 129 distinct mints (guardrail ≥20 PASS). Still
  negative on dev → not prize-eligible on the dev sample; best
  prize-eligible version available.
- Stress band: UNKNOWN (no --stress run).

## Submissions

- None. No commit, push, bundle, or submit performed (parent handles that).

## Submission

- Submission: 01a2161d-8f7c-724f-91d6-243421e0ceb6
- Commit: 59b8522b3d8acc64c8b3decf2c585753b1c99f09
- Repo: https://github.com/lukmannurh/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122
- Claim code: AF-QJS09-N6YFM-3RZ2T-76J7W
- Submitted: 2026-11-26T04:29:52.881Z (parent pipeline)
