# Live demo (Vercel)

**Live:** https://instantrepo-three.vercel.app

A sandbox where anyone can run the full mechanism on Stellar testnet in about two minutes, with no wallet extension and no sign-up. The collateral mirrors a **real, Eurosystem-eligible tokenised bond in euro**: the ESM's digitally native 3.375% 2030 note. It is valued daily at its **exchange price plus accrued interest**, and its haircut follows the **Eurosystem (ECMS) haircut schedule and calibration method**. The purchase settles **delivery versus payment (DvP)**. Credit and payments are in euro.

## Workflow

| Step | Action | On-chain |
|---|---|---|
| Open account | **Open sandbox account** | The browser creates two participant keys: a Treasurer (business) and a CFO (approver). Both are funded with testnet XLM. The Treasurer opens ESM2030 and TEUR trustlines, and the CFO deploys the visitor's own treasury controller (the unchanged hackathon contract). The registrar allowlists the Treasurer for ESM2030 and credits EUR 10,000 in TEUR. The CFO approves the credit line for 30 days. |
| 1. Acquire collateral (DvP) | **Execute purchase** | The settlement instruction shows both legs. One Stellar transaction carries a delivery leg (ESM2030 from the dealer to the Treasurer) and a payment leg (TEUR from the Treasurer to the dealer). The dealer pre-signs, and the Treasurer checks both legs against the quote and co-signs. Both legs settle, or neither does. |
| 2. Pledge | **Pledge collateral** | `controller.supply` puts the note into the Blend V2 pool. Credit line = nominal × dirty price × (1 − haircut). |
| 3. Supplier payment | **Submit for approval** → **Approve as CFO** → **Execute payment** | The CFO first sees pre-approval checks. The CFO then signs `approve_payment` over the exact terms. The Treasurer signs `pay`, which borrows TEUR from Blend and pays the supplier atomically. |
| 4. Repay and release | **Repay in full**, **Release collateral**, optionally **Sell** | `repay` and `withdraw`, then an optional DvP sale back to TEUR. |

The **Contract calls and transaction ledger** section under each step is open by default. It explains the calls behind that step and lists every transaction of the session, with links to the explorer.

## The collateral: ESM 3.375% 2030 digitally native note

**Terms**
- ISIN **EU000A2SCA15** (WKN A2SCA1); issuer: the European Stability Mechanism; rated AAA (S&P) and Aaa (Moody's).
- EUR 1 bn, priced 26 Oct 2026 (order book about EUR 2.2 bn), settled 2 Nov 2026.
- Coupon 3.375%, annual, ACT/ACT (ICMA); the short first coupon is paid on 8 Apr 2027. Matures 8 Apr 2030.
- Joint lead managers: DZ BANK, HSBC, Santander and Société Générale.

**Issuance and settlement**
- Issued on **Clearstream D7**, a DLT issuance platform. The CSD is Clearstream Banking AG, Frankfurt (CBF).
- Settled DvP in central bank money through the Eurosystem's **Pontes** (live since 21 Sep 2026); the cash leg is final in T2.
- The Deutsche Bundesbank is issuing and paying agent. The note is listed in Luxembourg.

**Eurosystem eligibility**
- From 30 Mar 2026 the Eurosystem accepts marketable assets issued through CSDs that use DLT-based services, provided they settle in eligible securities settlement systems.
- The ECB list of eligible marketable assets of 20 Nov 2026 shows the note: EUR, CSD CLDE01, haircut **2.5%**.
- Haircut category **II**: Guideline (EU) 2016/65, Art. 2(b)(iii) puts debt of international organisations other than the EU there.

**Why it replaced the Bubill.** The previous German Bubill was eligible but not tokenised. Earlier still, a US Treasury bill was not Eurosystem-eligible at all.

## Valuation (`lib/live/eurodata.mjs`)

**Price**
- The engine takes the most recent exchange price (clean, per 100) from the public onvista page for the ISIN, which aggregates German venues (gettex, Tradegate, Stuttgart, DZ BANK and others).
- Accrued interest (ACT/ACT ICMA, since 2 Nov 2026) is added, because the ECMS values collateral including accrued interest.
- One ESM2030 token = EUR 1.00 nominal. The oracle price is the dirty price ÷ 100.

**Fallback if no market price can be read**
- The note is valued theoretically: its cash flows are discounted on the ECB euro area AAA government curve (dataset YC, continuously compounded spot rates) plus the note's spread to that curve, which was observed on a market close and pinned at setup.
- Because category II assets are theoretically valued in this case, the **valuation markdown** of Guideline (EU) 2016/65, Art. 3(a) and Table 4 applies: **3.0%** for residual maturity [3,5).
- The oracle then publishes the marked-down price, so on-chain coverage stays ECMS-exact.

**Oracle and refresh**
- Denominated in EUR: ESM2030 = dirty price ÷ 100 (× (1 − markdown) if applicable); TEUR = 1.00; USDC (the second debt reserve the controller requires) = 1 / the ECB EUR/USD reference rate.
- `/api/prices` publishes at most hourly, and always before Blend's 24h staleness limit. It is triggered on page load and by a daily Vercel cron.

**Also reported**
- ICMA yield and modified duration.
- The spread to the AAA curve.
- Every venue's last, bid and ask.
- The remaining cash flows.

## Haircut (ECMS)

**Binding haircut: the Eurosystem schedule.**
- **Schedule:** Guideline (EU) 2016/65 Annex Table 2. From **30 Nov 2026** the schedule in **ECB/2026/27** applies, and the engine selects it by valuation date. This bucket is 2.5% in both.
- **Category:** II.
- **Credit quality step:** AAA / Aaa, so CQS 1 under either the first-best or the second-best rating rule.
- **Bucket:** residual maturity [3,5), fixed coupon. Result: **2.50%**.
- **Formula:** CVAH = CV × (1 − markdown) × (1 − H), where CV = nominal × (clean + accrued) / 100. A margin call applies when CVAH falls short of credit by more than the 0.5% leeway.
- **Cross-check:** every valuation looks the ISIN up in the ECB's daily eligible-assets file. The published haircut (2.5%) **reconciles** with the computed one.
- **On-chain enforcement:** the Blend collateral factor is exactly 1 − H = **0.975**, so pool health equals ECMS coverage. The CFO's pre-approval check applies the same limit off-chain.

**Calibration check: ECB Occasional Paper 312, sections 3.3–3.5, on ECB data.**
1. The note's remaining cash flows are repriced every week since 2006 on the ECB AAA curve, at fixed times to payment (constant maturity). This gives weekly log-price returns.
2. σ is scaled to the time to liquidation: σ̃ = σ√T2L.
3. The PD is rescaled: p̃ = 1 − (1 − PD)^(T2L/52), with PD = 0.10% for CQS 1–2.
4. Loss at default is ℓ = ln(1 − LGD).
5. Returns are modelled as the mixture (1 − p̃)·N(0, σ̃²) + p̃·δ(ℓ), and the expected shortfall at α = 1% is taken in closed form. H = 1 − exp(−ES).
6. An empirical ES99 is also reported.

The ECB does not publish two inputs per bucket, so they are explicit assumptions: **T2L = 1 week** and **LGD = 40%**.

Current result (20 Nov 2026 data): σ_weekly ≈ 0.31%, ES99 market ≈ 0.81%, jump-to-default ≈ 0.10%, **model ES99 ≈ 0.91% < 2.50%**.

## Settlement chain: production vs sandbox

| Function | Production (the ESM note today) | Sandbox (Stellar testnet) |
|---|---|---|
| Issuance and register | Clearstream D7. The CSD is CBF; investors can also hold the note in ordinary CBF accounts. | ESM2030 Stellar asset from the demo registrar; authorisation required (allowlist) and clawback enabled. |
| Issuing and paying agent | Deutsche Bundesbank: primary settlement, coupons and redemption. | Not simulated. Coupons accrue in the price only. |
| Trading | The syndicate for the primary issue, then OTC and exchanges. | Quote at the oracle price. |
| Settlement | DvP in central bank money: the securities leg on D7, the cash leg in T2 via Pontes. Standard cycle T+2, and T+1 in the EU from 11 Oct 2027. | DvP in one atomic Stellar transaction, final at ledger close (about 5 s). |
| Cash leg | Central bank money (banks). Corporates settle through their bank. | TEUR, a demo tokenised euro. |
| Custody | Custodian account at CBF. | The Treasurer's own Stellar account. |
| Collateral mobilisation | Pledge to the national central bank via ECMS, with daily valuation, haircut and margin calls. | `supply` into the Blend pool, with daily oracle valuation and collateral factor = 1 − H. |
| Credit | Eurosystem credit is for banks only. Corporates use bank loans or (tri-party) repo. | Blend V2 pool, which applies the ECMS haircut as its collateral policy. |
| Supplier payment | SEPA or instant payment from the bank account. | The contract borrows and pays TEUR after CFO co-signature. |

### Which euro cash leg is realistic?

- **Central bank money** (T2; via Pontes for DLT assets since 21 Sep 2026) is the standard for wholesale DvP between banks, and it is how this note settled at issue. It is not available to non-banks.
- **Bank-issued tokens** (tokenised deposits, or MiCA e-money tokens from banks such as SG-FORGE's EURCV, which is available on Stellar) are commercial bank money on public networks. They are the closest fit for on-chain corporate payments.
- **Circle EURC** is a MiCA e-money token from an e-money institution. It is the most liquid euro token on public chains, but it is used mostly in digital-asset markets rather than as an institutional settlement asset.

TEUR in the sandbox stands in for the cash leg and is none of these.

## Architecture

```
Browser (frontend/src/live)
  ├─ participant keys (localStorage), signs Soroban calls directly to Stellar RPC   lib/live/visitor.mjs
  └─ Vercel Functions                                                              api/*.mjs → lib/live/server.mjs
       POST /api/fund       Friendbot funding for new participant accounts
       POST /api/activate   verifies the controller (WASM hash + config), allowlists the holder, credits EUR 10,000 TEUR
       POST /api/trade      DvP quote at the oracle price, pre-signed by the dealer, co-signed in the browser
       GET  /api/prices     publishes ESM2030 (exchange price + accrued), TEUR, USDC (ECB FX) to the EUR oracle
       GET  /api/valuation  ECMS valuation report + ECB eligibility cross-check (cached 30 min)
```

The server holds three **testnet** keys:
- `LIVE_RWA_ISSUER_SECRET`: the ESM2030 registrar, which also acts as the demo dealer.
- `LIVE_USD_ISSUER_SECRET`: issues TEUR and USDC.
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

The instrument is pinned in `scripts/live-setup.mjs` (`INSTRUMENT`, `REFERENCE_CLOSE`). To change it, edit those, clear the `*:esm` entries from `_setup` in `deployments/live-testnet.json`, and rerun.

## Limits

- **Testnet only.** All tokens are demo tokens with no value. ESM2030 mirrors a real note but confers no claim. TEUR and USDC are demo tokens.
- **Market data:** prices come from a public web page, not a licensed feed. The oracle is a trusted testnet publisher, not a signed price feed.
- **Not in the click-through:** liquidation, issuer freeze/clawback and guardian suspension. The original scripts and evidence cover them (`docs/judge-walkthrough.md`).
- **Classic console:** the original Freighter console remains available locally at `/classic.html` with `pnpm treasury:api`.
