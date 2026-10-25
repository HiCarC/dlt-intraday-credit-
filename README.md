# PermissionedRWA Credit

One fixed borrower deposits permissioned Mock RWA into a Stellar Soroban vault and borrows **Mock USD - testnet debt asset** paid directly to an approved supplier. Liquidation requires independent protocol approval and current issuer authorization. Explicit admin transactions record frozen custody or missing collateral without erasing debt.

> **PermissionedRWA Credit is a testnet demonstration. It uses mock assets and a mock NAV oracle. It does not integrate BENJI, USTBL, Franklin Templeton, Spiko, or any real issuer. It does not claim issuer approval, real liquidity, production-grade liquidation, or regulatory compliance.**

The authoritative specification is [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md), with the documented SDK wire amendment in section 16 and [ADR 001](docs/adr/001-final2-wire.md). [Work packages](docs/work-packages.md) distinguish implementation from acceptance. The clean-product network extension is recorded in section 17; contract economics and storage remain unchanged.

Current local acceptance: all four scenarios passed twice from fresh pairs; installed Freighter signed the current-build deposit and supplier payment; independent review, local checks, archival snapshot restoration, signed maintenance and browser regressions passed. See the [verification report](docs/evidence/README.md) and [backup recording](docs/evidence/browser-1792955494911/backup-demo.webm). Clean-product transport/UI validation is reported separately from the original contract acceptance.

## Clean product release

The submission uses one standalone protocol. Open `/` for the credit app and `/submission.html` for architecture, walkthrough, linked evidence and the backup recording. The testnet trustline helper is included in the production frontend build at `/freighter-test.html`.

The separate Blend/Xero experiment is removed from this branch and preserved in Git history. Pre-final-2 deployments live under `docs/archive/`; they are not active fixtures. See [scope and architecture](docs/clean-product.md) and [testnet/mainnet deployment instructions](docs/deployment.md).

Testnet is the default and has executed acceptance evidence. Explicitly configured mainnet mock-asset demonstrations are supported by the deployment and wallet plumbing, but no mainnet deployment or production readiness is claimed. The release still uses a mock oracle and permanent impairment.

## Architecture and permissions

Each fixture has four instances: built-in collateral/debt SACs, a custom mock oracle, and a custom credit contract. `contracts/common` supplies shared types. No lender deposits, shares, interest, maturity, redemption, or liquidity withdrawal rights exist. The demonstrator funds vault debt liquidity directly.

The collateral issuer enables AUTH_REQUIRED, AUTH_REVOCABLE and AUTH_CLAWBACK_ENABLED before trustlines/balances. It signs authorization, revocation and clawback transactions. The distinct debt issuer sets only AUTH_IMMUTABLE, preventing later authorization/clawback restrictions. Original issuers are supplied explicitly after setup derives the SAC addresses from code, issuer and network passphrase; current SAC admin is not original-issuer evidence.

The protocol admin approves suppliers/liquidators, accepts valid published NAV, pauses credit, marks impairment and reconciles deficits. The fixed borrower signs deposit, withdrawal, supplier-payment and repayment calls. The liquidator signs liquidation and its nested cash debit; borrower authorization is not required. Browser role selection never impersonates a signer.

## Setup and tooling

Pinned dependencies: Soroban SDK 29.0.1, Stellar JS SDK 17.3.0 and pnpm 10.34.3. Existing verified tool baseline: Rust 1.96.1, Stellar CLI 27.0.0, Node >=22.12. Actual run versions and network protocol belong in each evidence manifest; recheck after testnet upgrades.

```sh
corepack enable
rustup target add wasm32v1-none
pnpm install --frozen-lockfile
bash scripts/check-brief-sync.sh
cargo test --workspace --locked
pnpm contracts:build
pnpm bindings
pnpm build

# Idempotent staged setup; each stage ensures earlier prerequisites.
bash scripts/setup.sh 00-accounts
bash scripts/setup.sh 10-assets
bash scripts/setup.sh 20-deploy
bash scripts/setup.sh 30-authorize
pnpm dev
```

Standalone final-2 keys are generated under ignored `.demo-secrets/final2-keys.json` (700 directory / 600 file). These are faucet-funded testnet identities. Never expose or reuse secrets in a browser bundle, repository, issue, or mainnet account. Mainnet operator identities, when explicitly provisioned, use a separate `.operator-secrets/` namespace.

The default final-2 deployment is `deployments/interactive-final2.json`; the public browser configuration is `frontend/public/deployment.json`. Staged setup rejects identity/configuration mismatches. New acceptance scenarios always deploy fresh oracle/credit pairs. Existing historical deployments are not upgraded or migrated.

## Demonstration and evidence

```sh
bash scripts/demo.sh --scenario payments
bash scripts/demo.sh --scenario freeze
bash scripts/demo.sh --scenario clawback
bash scripts/demo.sh --scenario oracle
bash scripts/demo.sh --scenario all
# Run all a second time for the twice-passing acceptance requirement.
node scripts/demo.mjs refresh
node scripts/demo.mjs status

# Signed WP0 probes, after building bindings:
node scripts/demo.mjs setup final2-probe
node scripts/wp0.mjs
```

Public run evidence is written under `docs/evidence/<run-id>/`, including fixtures, exact assertions and confirmed transaction hashes. Simulation rejections have no transaction hash; submitted failures and unknown confirmations are distinct. Historical `docs/archive/deployments/verification.json` and recovery receipts describe the previous ABI, not final-2 acceptance. Consult the current work-package status and findings rather than assuming all gates passed.

Payments: deposit 1,000, pay supplier 800 at NAV 1.00, reject withdrawal/replay/healthy liquidation, accept NAV 0.85, prove both liquidation gates, revoke only the borrower, reject minimum payout 60.0000001, then repay 50 for 60 collateral. Remaining debt is 750 and collateral 940; the position is still liquidatable.

Freeze: borrow 400, revoke vault authorization, prove failed draw does not record impairment, explicitly mark impairment, pause credit and oracle, repay 50, then show reauthorization/unpause cannot clear impairment.

Clawback: borrow 400, remove 100 from vault custody, reject a draw, reconcile loss 100 without changing debt, reject a second reconciliation without writes, repay 50. Recorded/actual collateral is 900; debt is 350; cumulative loss is 100.

Oracle: prove stale/deviant/future/nonpositive/paused failures, the valid-but-unaccepted 1.01 case, matching invalid acceptance rejection, and successful reuse of references after failed draws. Every intended-valid publication uses the latest closed ledger timestamp read from RPC.

## Financial rules and NAV

Tokens and NAV use seven decimals. Use integer raw units and exact decimal parsing; never JavaScript Number for token arithmetic.

```text
value = floor(collateral * NAV / 10^7)
max_debt = floor(value * 8000 / 10000)
available_credit = max(0, max_debt - debt)
health_bps = floor(value * 9000 / debt)       # N/A without debt
liquidatable = debt > 0 AND value * 9000 <= debt * 10000
collateral_out = floor(repayment * 10^7 * 10200 / (NAV * 10000))
```

The interface may cap displayed usable credit by actual liquidity and current eligibility; the contract capacity view reports arithmetic headroom. Checked i128 intermediates return Overflow even if the final mathematical quotient would fit.

Liquidation requires a positive repayment no greater than debt, positive `min_collateral_out`, enough collateral, and payout at least that minimum. Both transfers and accounting revert together on failure. Payouts are never silently capped. Borrower revocation does not revoke the vault; vault revocation blocks collateral transfer.

The custom mock oracle is not SEP-40 and deliberately accepts invalid publications for tests. The credit contract separately validates pause, decimals, positive price/nonzero sequence, future time, age <=3,600 seconds, regression, equivocation, and deviation <=20% from both previous accepted price and immutable 1.00 anchor. A new valid publication needs explicit acceptance. Invalid latest data never silently reuses an older accepted valuation. Pause does not publish a new sequence or refresh timestamps. The anchor can block liquidation outside 0.80–1.20 and is not evidence of a truthful or executable market price.

## Impairment, loss, and durability

> Impairment recording and collateral-loss reconciliation require explicit admin transactions. This MVP does not subscribe to issuer events or automatically persist impairment when another transaction fails. Synchronous authorization and balance checks block unsafe operations. Production recovery, loss allocation, and issuer coordination remain unresolved dependencies.

`mark_impaired` records reason/time without changing debt or collateral. `reconcile_collateral` reads actual balance independently of NAV and authorization, reduces recorded collateral by the deficit, adds that deficit to cumulative loss, records impairment, and preserves debt. No deficit returns NoCollateralShortfall without writes. Additional deficits can record additional loss; unsolicited surplus never creates borrower collateral.

**Impairment is permanent.** Deposits, draws, withdrawals and liquidation remain blocked. Repayment remains available. Reauthorization, repayment, collateral return or unpause cannot reset impairment. There is no collateral recovery/release API. Use fresh fixtures for independent demonstrations.

Config/pause/accepted NAV use instance storage; initialized position, approvals and consumed invoice references use persistent storage. Missing position is StateUnavailable, never an empty default. Target TTL is 1,555,200 ledgers, threshold 518,400, clamped to the supported network maximum with a one-third threshold. Real submitted maintenance is required; simulation does not persist extensions. Signed CLI calls restore archived footprints before retrying; browser reads/signing report restoration requirements without treating unavailable records as unused. Use `node scripts/maintenance.mjs deployments/interactive-final2.json --restore [invoice-hex ...]` for identified instance/code/position/approval/consumed-invoice keys and SAC vault-balance footprints discovered through simulation. Additional approval records created later can be included with `--liquidator=PUBLIC_G_ADDRESS`; uncreated records must not be requested for restoration. Only confirmed consumed invoice references belong in `invoiceRefs`; failed-attempt references are separate and can also be recovered from public transaction inputs. See WP0 findings. Testnet resets require fresh fixtures.

## Browser and acceptance

Operator actions use `node scripts/credit-call.mjs interactive ROLE KIND METHOD JSON-args`; amounts are exact raw integer strings, and SAC arguments are JSON arrays. Example: `node scripts/credit-call.mjs interactive admin credit mark_impaired '{"reason":{"tag":"AdminDecision"}}'`. External wallet roles cannot be impersonated by local keys.

Connect Freighter on testnet with the fixed borrower to sign a supplier payment. The page displays custody, debt, cumulative loss, NAV, credit, health, protocol pause and stored impairment. Read-only result panels independently re-read the payment/liquidation, freeze and clawback fixture positions from RPC; they are clearly separated from the connected borrower’s vault. Publish their public references with `node scripts/publish-results.mjs` after scenarios. Diagnostic failures remain unavailable; transactions distinguish simulation rejection, submitted failure, pending/unknown, and confirmed success. Refresh current RPC state after settlement.

```sh
# Existing external wallet: create both trustlines through /freighter-test.html first.
node scripts/prepare-freighter.mjs YOUR_PUBLIC_G_ADDRESS
# Open /?fixture=freighter-final2; default fixture is unchanged.
# Wallet owner signs supplier payment; no external wallet secret is read.

# Separate adapter-based end-to-end evidence:
node scripts/demo.mjs setup browser
node scripts/browser-test.mjs
```

A local wallet-protocol adapter is not an installed Freighter verification. Current-build real-wallet proof, independent review, restoration acceptance, twice-passing scenarios and a backup recording are separate completion gates. Hosted CI, reviewer access, pushes and publication must be reported separately.

Run Rust formatting, tests, clippy, WASM builds, ABI consistency, UI tests, frontend build, secret scan and dev-server protection tests. Preserve regression checks for the separate Blend workspace members. Invoice approval/reference uniqueness does not prove invoice authenticity or prevent collusion. No issuer agreement, guaranteed liquidation demand, audit, legal eligibility or production recovery is established.
