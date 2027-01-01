# DLT Intraday Credit: central bank credit against a tokenised bond, on Stellar testnet

> **Try it live:** https://dlt-intraday-credit.vercel.app. No wallet needed; about 2 minutes.
> Bank A pledges a real Eurosystem-eligible tokenised bond (ESM 3.375% 2030 digitally native note EU000A2SCA15, issued on Clearstream D7, ECB-listed, ECMS haircut 2.5%), bought delivery-versus-payment, to its central bank for intraday credit in central bank money → settles a EUR 5 m payment with four-eyes release → repays when the afternoon inflows arrive.
> Real smart contracts on Stellar testnet. See [docs/live-demo.md](docs/live-demo.md) for how it works and how to run or redeploy it.

<img width="958" height="544" alt="image" src="https://github.com/user-attachments/assets/07249d6a-210a-40f2-b59c-81bba4ff420f" />

A business supplies synthetic collateral to an official Blend V2 pool. A separate approver authorizes an exact, expiring supplier payment; the business executes the matching borrow and supplier transfer atomically. Blend owns lending, interest, health, custody positions and standard auctions.

**This is a testnet prototype.** SIMRWA, SIMUSDC and SIMUSDT0 have no security backing and are not real USDC/USDT0. The interactive deployment relays RedStone mainnet reference prices; backstop responses and liquidity remain fixtures. No institutional identity verification, regulatory acceptance, real capital route or production readiness is claimed.

The demo UI labels SIMRWA as **SIMTBILL**.
Freighter, trustlines, manifests, and transactions retain the actual asset code, SIMRWA.

The `redstone-mainnet-mirror` pricing mode maps SIMRWA to mainnet USTRY, SIMUSDC to mainnet USDC and SIMUSDT0 to mainnet USDT0. It reads RedStone's published SEP-40 contract `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`, checks the source network and USD base, reads its current decimals, and converts to the demo oracle's seven decimals. Missing, nonpositive, future-dated or older-than-24-hour quotes stop publication; no $1 fallback is used in this mode. The shared timestamp is the oldest source timestamp, never the refresh time. This is a trusted testnet publisher relay of mainnet RPC observations, not cryptographic RedStone verification on testnet and not valuation/backing of provider sandbox tokens. The pool's existing oracle address remains pinned to the testnet relay contract; its lending logic is unchanged. Historical destructive fixtures keep their explicitly synthetic pricing.

Run `node scripts/treasury-demo.mjs refresh` for a confirmed local refresh. The local API invokes existing maintenance every 15 minutes while its process runs, using transaction persistence and overlap protection. `TREASURY_LOCAL_UPKEEP=0` disables the local timer. This does not provide hosted upkeep after the computer or API stops. Stop the local API before a CLI refresh to avoid concurrent use of the publisher account. See `evidence/redstone-price-relay-latest.json` for source observations and transaction receipts. Existing payment recordings predate this pricing change and are historical evidence, not proof of a fresh two-wallet run.

## Architecture 

```mermaid
flowchart LR
  B[Business wallet] --> C[Payment controller]
  A[Separate approver] --> C
  C <--> P[Official Blend V2 pool]
  P --> O[Pool-configured oracle]
  C --> S[Supplier]
  I[Authorized token agent] --> T[Native collateral SAC]
  P <--> T
  G[Suspend-only guardian] --> C
  W[Wallet-authenticated Workers API] --> D[Private D1 records]
```

Each controller pins one business, approver, guardian, collateral, pool/code, oracle and two debt assets. Expiring route admission gates supply, approval and payment onchain. A guardian can suspend, but cannot approve/reactivate a route or move tokens. Existing pool/token/code restrictions still apply to repayment and withdrawal.

The original collateral issuer remains the token's identity. Native administration is explicitly delegated to a separate testnet agent. The agent has full native token-admin powers, not a narrowly scoped regulatory mandate.

Issuer incidents retain transaction receipts and pool/position snapshots. Pooled loss attribution remains undetermined; our application does not replace Blend accounting, forgive debt or repair the pool. Native token restrictions apply to underlying movement, not a custom auction-entry allowlist. App suspension does not stop external Blend auctions or interest.

## Demo scope and to be

The project has two interfaces. Both run their contracts on Stellar testnet.

- **Hosted sandbox:** https://dlt-intraday-credit.vercel.app runs on Vercel and needs no wallet. Its prices refresh when the page loads and through a daily Vercel cron. See [docs/live-demo.md](docs/live-demo.md).
- **Classic Freighter console:** the frontend (`/classic.html`) and API run locally. Public hosting and unattended upkeep of this console are future work.

**To be — native Freighter validation:** complete the business and approver flows using two distinct actual Freighter accounts. This remains unverified future work and is not a completion gate for the current demonstration. Existing CLI and automated wallet-adapter evidence is labelled accordingly; it does not prove native Freighter acceptance. Separate business and approver authorization remains enforced in the implemented workflow.

## Run and verify

Pinned SDKs: Soroban 29.0.1 and Stellar JS 17.3.0. Use the repository pnpm version and a current compatible Rust/Node toolchain.

```sh
pnpm install --frozen-lockfile
cargo test --workspace --locked
pnpm contracts:build
pnpm bindings
pnpm test:treasury
pnpm treasury:demo all
pnpm treasury:api
pnpm dev
```

To record the demo with three Freighter accounts (business, approver, supplier) and a live Blend liquidation, follow [docs/demo-runbook.md](docs/demo-runbook.md).

`treasury:demo all` provisions funded testnet roles, native SACs, fresh pool/controller and agent delegation, then executes both debt routes. It reads only ignored `.demo-secrets/blend-product-keys.json`. Testnet keys must never be reused for real assets.

The canonical testnet deployment manifest is `deployments/blend-product-testnet.json`; the native-wallet preparation script writes a separate manifest. The local API uses `frontend/public/deployment.json` by default, so its controller and wallets match the frontend. `TREASURY_MANIFEST` overrides this default. Restart the API after you change the frontend manifest. Actors are fixed at deployment. A connected arbitrary wallet cannot impersonate the business or approver.

The optional future hosting application is under `hosting/`, using the Sites Workers/D1 wrapper. Install/build with the Sites skill helpers. D1 migrations are tracked under `hosting/drizzle/`. No business, approver, issuer or agent private key belongs on the host. Only dedicated testnet guardian/oracle-publisher secrets are permitted. Public source exports must come from committed files, excluding all local keys and databases.

## Evidence and release gates

- `evidence/treasury-testnet-latest.json`: actual CLI-signed testnet payment/repayment flows for both synthetic debt assets.
- `evidence/blend-product-incidents.json`: issuer-agent and guardian scenarios, with confirmed receipts and no invented borrower loss allocation.
- Additional auction, rollback, browser and hosted/native evidence is recorded separately as completed.
- CLI and wallet-protocol adapters are not installed Freighter proof. Validation with two distinct actual Freighter accounts is **to be**, as described above.

See `docs/blend-product-status.md` for technical verification and the broader public-deployment gates. The hosted sandbox is live. Public hosting and unattended upkeep of the classic console, and two-account native Freighter acceptance, remain future work. A created Sites project is not a deployed app. Mainnet is hard-blocked in this release. The standalone implementation and its evidence are preserved in `clean-product` and Git history; those receipts do not establish Blend acceptance.

For a development UI on a different origin, set `TREASURY_ORIGIN` on the local API process to that exact UI origin; origin checks remain enabled. For example, `TREASURY_ORIGIN=http://127.0.0.1:5183 pnpm treasury:api`. The hosted Worker uses its own HTTPS origin.

## Free testnet assets and native funding proof

The prepared Freighter account now holds official Circle test USDC/EURC, Blend faucet test USDC/BLND/wETH/wBTC, and Etherfuse sandbox CETES/TESOURO. See `evidence/free-testnet-assets.json` for issuer identities, balances and confirmed transactions with the wallet signature verified. These are provider-issued **test tokens with no real financial backing**. Circle and Blend test USDC are different assets.

`/free-testnet.html?action=inventory` displays public balances without signing. The isolated funding helper uses the installed Freighter extension, never wallet seeds. `node scripts/prepare-free-testnet-assets.mjs` prepares the fixed official Blend faucet envelope; its generated JSON is ignored. The bond action spends exactly two free testnet XLM in total via public testnet swap routes, with quote tolerances. It does not buy real securities.

These funding receipts establish native wallet asset acquisition only. They do not complete the distinct business/approver lending test, change the active SIM-asset treasury deployment, or admit the new assets as Blend collateral. No verified official Stellar-testnet USDT0 faucet was found. Sandbox USTRY has no observed supply; no public route was observed for sandbox KTB.

`node scripts/inspect-live-blend.mjs` refreshes a separate, read-only mainnet pool/oracle audit in `evidence/blend-live-routes.json`. The sampled legacy RWA pools could not originate loans at inspection time; the active reward-zone pool lacked USTRY and USDT0. This is not an exhaustive pool catalogue or a mainnet admission approval.
