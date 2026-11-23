# Live demo (Vercel)

**Live:** https://dlt-intraday-credit.vercel.app

A sandbox where anyone can run the full mechanism on Stellar testnet in about two minutes, with no wallet extension and no sign-up.

## Use case: intraday liquidity from the central bank

**Situation.** Bank A, a Eurosystem counterparty, must settle a **EUR 5 million payment in T2** this morning. Its incoming payments only arrive in the afternoon.

**What it does.** It pledges a bond from its liquidity buffer to its national central bank through **ECMS** and gets **intraday credit in central bank money**. That credit:
- is limited to the bond's market value × (1 − ECMS haircut);
- is free of charge;
- becomes overnight borrowing at the marginal lending rate if it is not repaid by the end of the day.

This is how banks fund payment timing gaps every day. The bond is a real tokenised one: the ESM's digitally native 3.375% 2030 note. Bank A buys it **delivery versus payment**, and every payment needs **four-eyes** release.

## Workflow

| Step | Action | On-chain |
|---|---|---|
| Open account | **Open sandbox account** | The browser creates two keys for Bank A: the **liquidity desk** (initiator) and the **Head of Treasury** (authoriser), and funds them with testnet XLM. Bank A opens its ESM2030 (securities) and EUR (central bank money) holdings, and the Head of Treasury deploys Bank A's own controller (the unchanged hackathon contract). The registrar admits Bank A as a holder and its T2 balance is set to EUR 10,000,000. The Head of Treasury activates the credit line for 30 days. |
| 1. Buy collateral (DvP) | **Execute purchase** | The settlement instruction shows both legs. One transaction delivers ESM2030 from the dealer and pays EUR to the dealer: both settle or neither. |
| 2. Pledge to central bank | **Pledge to central bank** | `controller.supply` moves the note into the pool that stands in for the central bank's credit facility. Intraday credit line = nominal × dirty price × (1 − haircut). |
| 3. Outgoing payment | **Submit for approval** → **Authorise as Head of Treasury** → **Execute payment** | The liquidity desk enters a EUR 5 m payment to Bank B. The Head of Treasury signs `approve_payment` over the exact terms. The desk releases it with `pay`, which draws intraday credit and pays Bank B atomically. Bank A's own balance is untouched. |
| 4. End of day | **Receive incoming payments** → **Repay intraday credit** → **Release collateral** | The simulated incoming payments arrive. Then `repay` closes the credit, and `withdraw` releases the note (optionally sold DvP). |

The page shows two things side by side. On the left are the four steps, each one sentence and one button. On the right is a **sequence diagram** with lanes for the dealer, Bank A, the central bank and Bank B. Each settled transaction adds a row with animated arrows (bond, central bank money, credit line) and a link to the transaction on the explorer; steps still to do appear as faint planned rows. Valuation, the ECMS haircut calculation and the settlement chain are in a collapsed "For specialists" section.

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
- Denominated in EUR: ESM2030 = dirty price ÷ 100 (× (1 − markdown) if applicable); EUR = 1.00; USDC (the second debt reserve the controller requires) = 1 / the ECB EUR/USD reference rate.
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
- **On-chain enforcement:** the Blend collateral factor is exactly 1 − H = **0.975**, so pool health equals ECMS coverage. The Head of Treasury's authorisation check applies the same limit off-chain.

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

| Function | Production (Bank A, a Eurosystem counterparty) | Sandbox (Stellar testnet) |
|---|---|---|
| Issuance and register | Clearstream D7. The CSD is CBF; the note can also be held in ordinary CBF accounts. | ESM2030 Stellar asset from the demo registrar; authorisation required, clawback enabled. |
| Issuing and paying agent | Deutsche Bundesbank. | Not simulated. Coupons accrue in the price only. |
| Buying the note | From a dealer (primary syndicate or secondary OTC/exchange), for the liquidity buffer. | The dealer quotes the last exchange price + accrued interest. |
| Settlement | DvP in central bank money, through CBF on T2S or, for DLT settlement, through Pontes with the cash leg final in T2. T+2, and T+1 in the EU from 11 Oct 2027. | DvP in one atomic Stellar transaction, final at ledger close (about 5 s). |
| Cash leg | Central bank money in Bank A's T2 main cash account. Pontes cash tokens on DLT are funded from T2 and defunded at the end of the day. | EUR token issued by a simulated national central bank, standing in for the T2 balance. |
| Pledging to the central bank | The collateral pool at the national central bank in ECMS: daily valuation incl. accrued interest, haircut, margin calls beyond 0.5%. | `supply` into the pool. The oracle publishes the dirty price, and collateral factor = 1 − H. |
| Intraday credit | Free of charge, up to the collateral value after haircut. If not repaid at the end of the day, it becomes overnight marginal lending; the rate is read live from the ECB (2.90% since 16 Sep 2026). | A Blend V2 pool funded by the simulated central bank (EUR 1 bn) at Blend's minimum rate of 0.01%. The overnight conversion is not simulated. |
| The payment | A T2 credit transfer to Bank B, final on settlement, after four-eyes release in the payment system. | The contract draws credit and pays Bank B atomically, after the Head of Treasury has authorised the exact payment. |
| End of day | Incoming payments repay the credit, and the collateral stays in the pool or is withdrawn. | Incoming payments are simulated by the central bank account; then repay and withdraw. |

### Why central bank money for the cash leg

- **Central bank money** (T2; via Pontes for DLT assets since 21 Sep 2026). This is used here: it is what a bank borrows from the Eurosystem, and it is the standard for wholesale DvP. This note settled in it at issue.
- **Bank-issued tokens** (tokenised deposits, or MiCA e-money tokens such as SG-FORGE's EURCV, available on Stellar) are commercial bank money on public networks. They suit a bank's clients paying on-chain, not borrowing from the central bank.
- **Circle EURC** is an e-money institution's token, used mostly in digital-asset markets.

Only banks can borrow from the Eurosystem; a company would borrow from its bank.

## Architecture

```
Browser (frontend/src/live)
  ├─ participant keys (localStorage), signs Soroban calls directly to Stellar RPC   lib/live/visitor.mjs
  └─ Vercel Functions                                                              api/*.mjs → lib/live/server.mjs
       POST /api/fund       Friendbot funding for new participant accounts
       POST /api/activate   verifies the controller (WASM hash + config), allowlists the holder, admits the bank and sets its T2 balance to EUR 10,000,000
       POST /api/trade      DvP quote at the oracle price, pre-signed by the dealer, co-signed in the browser
       POST /api/inflow     simulated incoming T2 payments (end of day), from the simulated central bank
       GET  /api/prices     publishes ESM2030 (exchange price + accrued), EUR, USDC (ECB FX) to the EUR oracle
       GET  /api/valuation  ECMS valuation report, ECB key rates, ECB eligibility cross-check (cached 30 min)
```

The server holds three **testnet** keys:
- `LIVE_RWA_ISSUER_SECRET`: the ESM2030 registrar, which also acts as the demo dealer.
- `LIVE_USD_ISSUER_SECRET`: the simulated national central bank; issues EUR (central bank money) and USDC.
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

The instrument is pinned in `scripts/live-setup.mjs` (`INSTRUMENT`, `REFERENCE_CLOSE`). To change it, edit those, clear the `*:esm` and `*:cbm` entries from `_setup` in `deployments/live-testnet.json`, and rerun.

## Limits

- **Testnet only.** All tokens are demo tokens with no value. ESM2030 mirrors a real note but confers no claim. The central bank, its money (EUR token) and its credit facility (a Blend pool) are simulated.
- **Market data:** prices come from a public web page, not a licensed feed. The oracle is a trusted testnet publisher, not a signed price feed.
- **Not in the click-through:** liquidation, issuer freeze/clawback and guardian suspension. The original scripts and evidence cover them (`docs/judge-walkthrough.md`).
- **Classic console:** the original Freighter console remains available locally at `/classic.html` with `pnpm treasury:api`.
