# Live demo (Vercel)

**Live:** https://instantrepo-three.vercel.app

A sandbox where anyone can run the full mechanism on Stellar testnet in about two minutes, with no wallet extension and no sign-up. The collateral mirrors a **real US Treasury bill**, valued daily from **official US Treasury quotes**. Its haircut follows the **Eurosystem (ECMS) haircut schedule and calibration method**.

## Workflow

| Step | Action | On-chain |
|---|---|---|
| Open account | **Open sandbox account** | The browser creates two participant keys: a Treasurer (business) and a CFO (approver). Both are funded with testnet XLM. The Treasurer opens TBILL and USDC trustlines, and the CFO deploys the visitor's own treasury controller (the unchanged hackathon contract). The issuer allowlists the Treasurer for TBILL and credits USD 10,000. The CFO approves the credit line for 30 days. |
| 1. Acquire collateral | **Execute purchase** | A delivery-versus-payment swap at the oracle price: USDC goes to the issuer and TBILL comes to the Treasurer, in one transaction. |
| 2. Pledge | **Pledge collateral** | `controller.supply` puts the bills into the Blend V2 pool. Credit line = market value × (1 − haircut). |
| 3. Supplier payment | **Submit for approval** → **Approve as CFO** → **Execute payment** | The CFO first sees pre-approval checks, including that the amount is within the collateral value after haircut. The CFO then signs `approve_payment` over the exact terms. The Treasurer signs `pay`, which borrows from Blend and pays the supplier atomically. |
| 4. Repay and release | **Repay in full**, **Release collateral**, optionally **Sell** | `repay` and `withdraw`, then an optional DvP sale back to USDC. |

The console shows these panels:
- **Collateral statement**: CV, H, CVAH, credit, coverage and margin-call status.
- **Haircut determination**: the binding schedule lookup plus a calibration check computed from real data.
- **Positions**.
- **Rate shock**: a parallel yield shift and its margin-call threshold.
- **Market data**: the bill's price path and the official bill curve.
- **Transaction ledger**: every on-chain step with its signer and explorer link.

## Collateral and valuation

- **Instrument**: the most recently auctioned 52-week US Treasury bill when the demo was provisioned. Today that is CUSIP **912797WJ2**, issued 2026-10-01 and maturing 2027-09-30 (from Treasury Fiscal Data, auctions). One TBILL = USD 1.00 face value.
- **Price**: U.S. Treasury *Daily Treasury Bill Rates*, the official closing quotes for the on-the-run bills. The bank-discount rate is linearly interpolated to the bill's days to maturity, and the price is P = 1 − d × days/360. This is the latest available close (the previous business day), applied on the valuation date.
- **On-chain**: `/api/prices` publishes this price to the demo oracle that the Blend pool reads. It does so at most hourly, and always before Blend's 24h staleness limit. It is also triggered on page load and by a daily Vercel cron. USDC/USDT use RedStone mainnet reference prices.

## Haircut (ECMS)

**Binding haircut: the Eurosystem schedule.** It comes from Guideline (EU) 2016/65 (ECB/2015/35), Annex Table 2, consolidated 6 May 2024. From **30 Nov 2026** the schedule is replaced by the one in **ECB/2026/27**, and the engine picks the schedule by valuation date.
- **Category**: central government debt is haircut category I (Art. 2(a)).
- **Credit quality step**: ECAF mapping, AAA to AA- = CQS 1. The ratings used are S&P AA+, Moody's Aa1 and Fitch AA+.
  - Until 30 Nov 2026 the first-best rating applies.
  - From 30 Nov 2026 the second-best rating applies to non-euro-area public sector assets (ECB/2026/26). For the US this is still AA+, so still CQS 1.
- **Lookup**: residual maturity bucket [0,1), zero coupon, which gives **0.50%** in both schedules.
- **Markdowns**: none. The collateral and the credit are both in USD, so there is no FX valuation markdown. The bill has an official market price, so there is no theoretical-valuation markdown.
- **Valuation formula**: CVAH = CV × (1 − H). A margin call applies when CVAH falls short of credit by more than the 0.5% leeway.
- **On-chain enforcement**: the Blend pool's collateral factor for TBILL is set to exactly 1 − H = **0.995**. The pool's health factor is therefore the ECMS coverage ratio, and liquidation starts below 1.00. The CFO pre-approval check applies the same limit off-chain before signing.

**Calibration check: ECB Occasional Paper 312, sections 3.3–3.5, run on observed data.**
1. Weekly constant-maturity log-price returns of the bill come from the Federal Reserve H.15 secondary-market rates (FRED DTB1YR / DTB6 / DTB3, chosen by the bill's maturity), 2008 to date: r = ln P(d_t, τ) − ln P(d_{t−1}, τ).
2. σ is scaled to the time to liquidation: σ̃ = σ√T2L.
3. The one-year PD for CQS 1–2 (0.10%) is rescaled: p̃ = 1 − (1 − PD)^(T2L/52).
4. Loss at default is ℓ = ln(1 − LGD).
5. Returns are modelled as the mixture (1 − p̃)·N(0, σ̃²) + p̃·δ(ℓ), and the expected shortfall at α = 1% is taken in closed form (three cases). H = 1 − exp(−ES).
6. An empirical ES99 is also reported as a multi-model cross-check.

The ECB does not publish two inputs per bucket, so they are explicit, labelled assumptions:
- **T2L = 1 week**: for marketable assets the ECB says the liquidation horizon is "at most a few weeks".
- **LGD = 40%**: the lower end of the ECB's 40–70% range.

Current result: σ_weekly ≈ 0.068%, ES99 market ≈ 0.18%, jump-to-default ≈ 0.10%, **model ES99 ≈ 0.28%**, which is below the **0.50% published haircut**.

Caveat: US Treasury bills are not euro-denominated and are not Eurosystem-eligible collateral. The ECMS methodology is applied *as if* the bill were category I collateral.

Code: `lib/live/ecms.mjs` holds the schedules, ECAF mapping, ES mixture and valuation formula. `lib/live/treasury.mjs` holds the Treasury, FRED and Fiscal Data sources, pricing and the report. `api/valuation.mjs` exposes the report.

## Architecture

```
Browser (frontend/src/live)
  ├─ participant keys (localStorage), signs Soroban calls directly to Stellar RPC   lib/live/visitor.mjs
  └─ Vercel Functions                                                              api/*.mjs → lib/live/server.mjs
       POST /api/fund       Friendbot funding for new participant accounts
       POST /api/activate   verifies the controller (WASM hash + config), allowlists the holder, credits USD 10,000
       POST /api/trade      DvP quote at the oracle price, pre-signed by the issuer, co-signed in the browser
       GET  /api/prices     publishes the bill price (US Treasury) + USDC/USDT (RedStone) to the oracle
       GET  /api/valuation  ECMS valuation report (cached 30 min at the edge)
```

The server holds only three **testnet** keys: the TBILL issuer, the USD issuer and the oracle publisher.

## Run locally

```sh
pnpm install --frozen-lockfile
pnpm live:api          # local stand-in for the Vercel Functions (port 8789)
pnpm dev               # http://127.0.0.1:5174
pnpm live:e2e          # full journey on testnet from the command line
```

## Re-provision

```sh
pnpm live:setup        # resumable; pins the latest 52-week bill and sets the pool collateral factor to 1 − ECMS haircut
pnpm live:env          # prints the Vercel env vars (testnet secrets)
```

After the pinned bill matures (2027-09-30), re-provision with a fresh 52-week bill. To do that, remove the `instrument`, `risk` and `*:ecms` entries from `_setup` in `deployments/live-testnet.json`. Changing a live Blend reserve's collateral factor goes through Blend's `queue_set_reserve` timelock.

## Limits

- Testnet only. All tokens are demo tokens with no value. TBILL mirrors a real bill but confers no claim. USDC/USDT are not Circle/Tether tokens.
- The oracle is a trusted testnet publisher of official quotes, not a signed price feed.
- Liquidation, issuer freeze/clawback and guardian suspension are covered by the original scripts and evidence (`docs/judge-walkthrough.md`), not by the click-through.
- The original Freighter console remains available locally at `/classic.html` with `pnpm treasury:api`.
