# Blend Treasury Credit — Stellar testnet

A business supplies synthetic collateral to an official Blend V2 pool. A separate approver authorizes an exact, expiring supplier payment; the business executes the matching borrow and supplier transfer atomically. Blend owns lending, interest, health, custody positions and standard auctions.

**This is a testnet prototype.** SIMRWA, SIMUSDC and SIMUSDT0 have no security backing and are not real USDC/USDT0. Prices, backstop responses and liquidity are fixtures. No institutional identity verification, regulatory acceptance, real capital route or production readiness is claimed.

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

`treasury:demo all` provisions funded testnet roles, native SACs, fresh pool/controller and agent delegation, then executes both debt routes. It reads only ignored `.demo-secrets/blend-product-keys.json`. Testnet keys must never be reused for real assets.

The canonical public deployment is `deployments/blend-product-testnet.json`; the native-wallet preparation script writes a separate manifest. Actors are fixed at deployment. A connected arbitrary wallet cannot impersonate the business or approver.

The hosted application is under `hosting/`, using the Sites Workers/D1 wrapper. Install/build with the Sites skill helpers. D1 migrations are tracked under `hosting/drizzle/`. No business, approver, issuer or agent private key belongs on the host. Only dedicated testnet guardian/oracle-publisher secrets are permitted. Public source exports must come from committed files, excluding all local keys and databases.

## Evidence and release gates

- `evidence/treasury-testnet-latest.json`: actual CLI-signed testnet payment/repayment flows for both synthetic debt assets.
- `evidence/blend-product-incidents.json`: issuer-agent and guardian scenarios, with confirmed receipts and no invented borrower loss allocation.
- Additional auction, rollback, browser and hosted/native evidence is recorded separately as completed.
- CLI and wallet-protocol adapters are not installed Freighter proof. Full native acceptance requires distinct business and approver wallets.

See `docs/blend-product-status.md` for current completion gates. A created Sites project is not a deployed app. Mainnet is hard-blocked in this release. The standalone implementation and its evidence are preserved in `clean-product` and Git history; those receipts do not establish Blend acceptance.

For a development UI on a different origin, set `TREASURY_ORIGIN` on the local API process to that exact UI origin; origin checks remain enabled. For example, `TREASURY_ORIGIN=http://127.0.0.1:5183 pnpm treasury:api`. The hosted Worker uses its own HTTPS origin.
