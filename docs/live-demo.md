# Live demo (Vercel)

**Live:** https://instantrepo-three.vercel.app

A sandbox where anyone can run the full mechanism on Stellar testnet in about two minutes, with no wallet extension and no sign-up. The collateral mirrors a **real, Eurosystem-eligible German government bill**. It is valued daily from **ECB data**, and its haircut follows the **Eurosystem (ECMS) haircut schedule and calibration method**. Credit and payments are in euro.

## Workflow

| Step | Action | On-chain |
|---|---|---|
| Open account | **Open sandbox account** | The browser creates two participant keys: a Treasurer (business) and a CFO (approver). Both are funded with testnet XLM. The Treasurer opens BUBILL and EURC trustlines, and the CFO deploys the visitor's own treasury controller (the unchanged hackathon contract). The issuer allowlists the Treasurer for BUBILL and credits EUR 10,000. The CFO approves the credit line for 30 days. |
| 1. Acquire collateral | **Execute purchase** | A delivery-versus-payment swap at the oracle price: EURC goes to the issuer and BUBILL comes to the Treasurer, in one transaction. |
| 2. Pledge | **Pledge collateral** | `controller.supply` puts the bill into the Blend V2 pool. Credit line = market value × (1 − haircut). |
| 3. Supplier payment | **Submit for approval** → **Approve as CFO** → **Execute payment** | The CFO first sees pre-approval checks. The CFO then signs `approve_payment` over the exact terms. The Treasurer signs `pay`, which borrows EURC from Blend and pays the supplier atomically. |
| 4. Repay and release | **Repay in full**, **Release collateral**, optionally **Sell** | `repay` and `withdraw`, then an optional DvP sale back to EURC. |

## Why a German Bubill, not a US Treasury bill

**US Treasury bills are not Eurosystem-eligible.** Eurosystem marketable collateral must be denominated in euro and issued and settled in the EEA. A USD bill issued in the US meets none of these. Accordingly, CUSIP 912797WJ2 is absent from the ECB's list of eligible marketable assets.

**The German 12-month Bubill DE000BU0E477 is eligible.** The ECB list of 20 Nov 2026 shows:
- haircut category **L1A**, denomination **EUR**;
- issuer *Central government: Federal Republic of Germany*;
- CSD **Clearstream Banking Frankfurt**;
- published haircut **0.5%**.

## Collateral and valuation

- **Instrument:** Federal Treasury discount paper (Bubill) **DE000BU0E477**, auctioned 16.11.2026 and maturing 16.11.2027 (Deutsche Finanzagentur, issuance results).
  - Auction average price 96.99073, average yield 3.077%, EUR 3,500 mn issued.
  - One BUBILL = EUR 1.00 face value.
- **Price** (`lib/live/eurodata.mjs`):
  - The ECB Data Portal publishes the euro area yield curve for **AAA-rated central government bonds** (dataset YC, Svensson model, continuously compounded spot rates, daily) every TARGET day. This curve is interpolated to the bill's residual maturity.
  - The bill's own spread to that curve, fixed at its auction, is added.
  - Price: P = exp(−(r_AAA(t) + s)·t), with t = days/365.
- **Theoretical valuation:** this is a theoretical price. Under Guideline (EU) 2016/65, theoretical-valuation markdowns (Table 4) apply only to haircut categories II–V. A category I bill therefore carries **no markdown**.
- **Oracle:** the Blend pool's oracle is denominated in **EUR**:
  - BUBILL = P;
  - EURC = 1.00;
  - USDC (the second debt reserve the controller requires) = 1 / the ECB EUR/USD reference rate.
- **Publishing:** `/api/prices` publishes at most hourly, and always before Blend's 24h staleness limit. It is also triggered on page load and by a daily Vercel cron.

## Haircut (ECMS)

**Binding haircut: the Eurosystem schedule.**
- **Schedule:** Guideline (EU) 2016/65 (ECB/2015/35), Annex Table 2. From **30 Nov 2026** the schedule in **ECB/2026/27** applies; the engine selects the schedule by valuation date.
- **Category:** central government debt is haircut category I.
- **Credit quality step:** Germany is rated AAA by S&P, Moody's (Aaa), Fitch and Morningstar DBRS, so CQS 1. Euro-area public sector assets keep the first-best rating rule after 30 Nov 2026 (ECB/2026/26).
- **Result:** residual maturity bucket [0,1), zero coupon → **0.50%**.
- **Valuation formula:** CVAH = CV × (1 − H). A margin call applies when CVAH falls short of credit by more than the 0.5% leeway.
- **Cross-check:** every valuation looks the ISIN up in the ECB's daily list of eligible marketable assets. The published haircut (0.5%) **reconciles** with the computed one.
- **On-chain enforcement:** the Blend collateral factor for BUBILL is exactly 1 − H = **0.995**, so pool health equals ECMS coverage. The CFO's pre-approval check applies the same limit off-chain.

**Calibration check: ECB Occasional Paper 312, sections 3.3–3.5, on ECB data.**
1. Weekly constant-maturity log-price returns at the bill's residual maturity come from the ECB AAA curve, 2006 to date: r_w = −Δr(τ)·τ.
2. σ is scaled to the time to liquidation: σ̃ = σ√T2L.
3. The PD is rescaled: p̃ = 1 − (1 − PD)^(T2L/52), with PD = 0.10% for CQS 1–2.
4. Loss at default is ℓ = ln(1 − LGD).
5. Returns are modelled as the mixture (1 − p̃)·N(0, σ̃²) + p̃·δ(ℓ), and the expected shortfall at α = 1% is taken in closed form. H = 1 − exp(−ES).
6. An empirical ES99 is also reported.

The ECB does not publish two inputs per bucket, so they are explicit assumptions: **T2L = 1 week** and **LGD = 40%**.

Current result: σ_weekly ≈ 0.069%, ES99 market ≈ 0.18%, jump-to-default ≈ 0.10%, **model ES99 ≈ 0.28% < 0.50%**.

## Architecture

```
Browser (frontend/src/live)
  ├─ participant keys (localStorage), signs Soroban calls directly to Stellar RPC   lib/live/visitor.mjs
  └─ Vercel Functions                                                              api/*.mjs → lib/live/server.mjs
       POST /api/fund       Friendbot funding for new participant accounts
       POST /api/activate   verifies the controller (WASM hash + config), allowlists the holder, credits EUR 10,000
       POST /api/trade      DvP quote at the oracle price, pre-signed by the issuer, co-signed in the browser
       GET  /api/prices     publishes BUBILL (ECB curve), EURC, USDC (ECB FX) to the EUR oracle
       GET  /api/valuation  ECMS valuation report + ECB eligibility cross-check (cached 30 min)
```

The server holds three **testnet** keys:
- `LIVE_RWA_ISSUER_SECRET`: the BUBILL issuer.
- `LIVE_USD_ISSUER_SECRET`: issues the EURC and USDC demo stablecoins.
- `LIVE_ORACLE_SECRET`: the oracle publisher.

## Run locally

```sh
pnpm install --frozen-lockfile
pnpm live:api          # local stand-in for the Vercel Functions (port 8789)
pnpm dev               # http://127.0.0.1:5174
pnpm live:e2e          # full journey on testnet from the command line
```

## Re-provision

```sh
pnpm live:setup        # resumable
pnpm live:env          # prints the Vercel env vars (testnet secrets)
```

The instrument is pinned in `scripts/live-setup.mjs` (`INSTRUMENT`). Once DE000BU0E477 matures (16.11.2027), update it with a newer Bubill from the Finanzagentur issuance results. Then clear the `*:eur` entries from `_setup` in `deployments/live-testnet.json` and rerun.

## Limits

- Testnet only. All tokens are demo tokens with no value. BUBILL mirrors a real bill but confers no claim. EURC/USDC are not Circle tokens.
- The price is a theoretical (curve-based) valuation, not a traded quote. The oracle is a trusted testnet publisher, not a signed price feed.
- Liquidation, issuer freeze/clawback and guardian suspension are covered by the original scripts and evidence (`docs/judge-walkthrough.md`), not by the click-through.
- The original Freighter console remains available locally at `/classic.html` with `pnpm treasury:api`.
