# PermissionedRWA Credit

A Stellar Soroban **testnet demonstration** of credit backed by issuer-controlled collateral. One approved borrower deposits a permissioned Mock RWA into a vault and draws Mock USD directly to approved suppliers. Liquidation requires independent protocol approval and issuer authorization. Explicit impairment and reconciliation record frozen custody or missing collateral without erasing debt. This demonstrates a mechanism, not a real RWA product.

> **PermissionedRWA Credit is a testnet demonstration. It uses mock assets and a mock NAV oracle. It does not integrate BENJI, USTBL, Franklin Templeton, Spiko, or any real issuer. It does not claim issuer approval, real liquidity, production-grade liquidation, or regulatory compliance.**

## Treasury integration on Blend

The new testnet integration is available at `/treasury.html`; the standalone demo below remains intact as a regression fixture. It uses the official Blend V2 pool WASM for debt, interest, health and external auctions, with a separate business/payment controller and private workflow API. Both debt assets and the pool's price/backstop dependencies are synthetic test fixtures. **Real USDC and USDT0 production routes remain blocked.**

Read [implementation and setup](docs/treasury-implementation.md), [mainnet route matrix](docs/treasury-route-matrix.md), and [treasury evidence index](evidence/treasury-verification.md). No authorized Xero connection, formal Fed eligibility, issuer agreement or live capital route is claimed. The original custom NAV and liquidation implementation is used only by the preserved standalone demo.

## Start here for judging — standalone demo

Read the [three-minute walkthrough](docs/judge-walkthrough.md), [pitch/submission draft](docs/pitch-and-submission.md), and [current verification manifest](deployments/verification.json). Native Stellar restrictions and settlement are real; asset backing, NAV, invoices, and liquidator demand are mocked. The repository is private: reviewer access must be arranged. A demo video and exported deck are not claimed complete.

Recovery is a debt-free exit: reconcile the issuer incident, repay all debt, restore vault and borrower permissions, obtain admin `approve_collateral_release`, then sign `withdraw_recovered_collateral` as the borrower. The entire recorded remainder is returned without NAV dependence. Impairment and recorded losses remain; credit never reopens. Release approval is invalidated by subsequent recorded incidents, and permissions and balances are checked again at withdrawal. Global pause blocks release; repayment stays available.

## Implementation boundaries

| Implemented in the contracts / testnet fixtures | Mocked | Production dependency |
|---|---|---|
| SAC custody and issuer transfer restrictions | MOCKRWA collateral and MOCKUSD debt asset | Actual issuer onboarding and contract authorization |
| Direct supplier payment and invoice-ID replay protection | Manually approved suppliers and fabricated invoice IDs | Invoice validation and commercial/legal controls |
| Protocol + issuer liquidation gates | Prefunded demonstration liquidators | Liquidation demand, exit liquidity, and transfer eligibility |
| Explicit impairment and collateral reconciliation | Admin initiates incident recording | Monitoring, incident response, issuer coordination, and production workouts |
| Freshness, deviation, acceptance checks | One admin-operated NAV feed | Reliable pricing, liquidity haircuts, audit, and compliance review |

**One fixed borrower per vault.** Deposited tokens are held under the vault address. Issuer clawback debits that address, not a borrower's internal position. Multiple borrower pooling would require a separately designed loss-attribution mechanism. This MVP avoids that ambiguity. The credit deployment does not accept a second borrower or change the fixed borrower.

## Architecture

```mermaid
flowchart LR
  I[Mock RWA issuer] -->|Authorize / revoke / claw back| C[Collateral SAC · MOCKRWA]
  B[Approved borrower] -->|Signed deposit| V[Credit vault · one borrower]
  C <-->|Vault custody| V
  O[Admin-operated mock NAV] -->|Explicit accepted observation| V
  V -->|Mock USD directly| S[Approved supplier]
  L[Protocol-approved and issuer-authorized liquidator] -->|Repay Mock USD| V
  V -->|Eligible liquidation collateral| L
  D[Debt SAC · MOCKUSD] <-->|Fund / pay / repay| V
  A[Protocol admin] -->|Approval / pause / impairment / reconcile| V
```

There are **four deployed contract instances per standalone fixture**: two built-in SACs, one custom oracle, and one custom credit vault. `contracts/common` is a shared types library, not a third custom contract. Issuer/admin roles are separate. SAC administrators remain their original issuing accounts in these fixtures; changing SAC admin is outside this demo.

## Setup

Requirements: Rust 1.96.1 or compatible >=1.91, `wasm32v1-none`, Node >=22.12, pnpm 10.34.3, Git, and Freighter for signed browser interaction. Stellar CLI >=25.2.0 is required to build contracts; CLI 27.0.0 was used here. Deployment scripts use the official JS SDK directly. Soroban SDK is pinned to 29.0.1, matching testnet protocol 29 at setup; JS SDK is pinned to 17.3.0. Check compatibility again after testnet upgrades.

```sh
corepack enable
rustup target add wasm32v1-none
pnpm install --frozen-lockfile
pnpm test
pnpm contracts:build
pnpm bindings
pnpm deploy:testnet
pnpm dev
```

Open Vite's displayed localhost URL. `pnpm deploy:testnet` creates a fresh **interactive** fixture and writes public addresses to `frontend/public/deployment.json`. It does not deploy a public website.

The setup script generates local testnet identities in `.demo-secrets/keys.json` (directory mode 700, file mode 600). The file is gitignored and must never be shared, committed, or placed under `frontend/`. Faucet-funded balances have no real value. Do not reuse these keys for mainnet. Keep local secret storage if you need to operate an existing fixture.

To use the browser, import the desired **local testnet role** into Freighter using Freighter's own account-management UI and select Stellar Testnet. Retrieve a specific role's seed only in your own private terminal; do not paste keys into the application or issue tracker. Switch Freighter accounts between borrower, admin, issuer, and liquidator. Selecting a role in the UI never impersonates that signer. The app checks the network passphrase and required signer before submission.

## Contract locations and generated interfaces

- Rust contracts and tests: `contracts/`.
- Compiled WASM: `target/wasm32v1-none/release/`.
- Generated frontend ABI specifications: `frontend/src/generated/`, generated by `pnpm bindings` from the compiled WASM.
- Public deployment records: `deployments/*.json`; these contain public addresses and risk settings only.
- Confirmed transaction evidence and explicit simulation rejections: `deployments/evidence-*.json`.

Deployment records list all four addresses, issuing accounts, role accounts, testnet passphrase, and observed protocol version. A reset may invalidate addresses or balances; rerun setup and regenerate the frontend deployment record. Never treat a simulation as an executed transaction or fabricate a hash for a simulation rejection.

## Demonstration

```sh
# Independent fresh vault + oracle fixtures; SACs and local role accounts may be reused.
pnpm demo payments
pnpm demo freeze
pnpm demo clawback
pnpm demo oracle

# Run every scenario and then prepare a fresh interactive fixture.
pnpm demo all

# Publish and accept a fresh normal observation for the interactive fixture.
pnpm demo refresh
pnpm demo status
```

The payment scenario deposits 1000 RWA at NAV 1.00 and pays the supplier 800 Mock USD. Full withdrawal and invoice reuse fail. Healthy liquidation fails. NAV 0.85 is published and accepted, making the position liquidatable. Protocol-unapproved and issuer-unauthorized liquidators fail separately. An approved liquidator repays 500 Mock USD and receives 600 RWA, leaving debt 300 and collateral 400 with health factor 1.02.

Freeze and clawback use fresh vaults so previous impairment cannot mask oracle or authorization errors. **Freeze the vault** to freeze deposited collateral; freezing only the borrower does not freeze tokens already in vault custody. Clawback burns 100 RWA at the vault. Reconciliation records the 100 RWA loss and leaves debt unchanged. Repayment remains available. Freeze and clawback scenarios now continue through full repayment, restored permissions, admin approval, and borrower release, preserving impairment and any loss history.

## Current interactive testnet deployment

This is a fresh, unimpaired fixture with no outstanding debt. Asset issuers and all role addresses are recorded in [the deployment manifest](deployments/interactive.json). Refresh NAV before using a fixture more than one hour after publication.

| Component | Contract address |
|---|---|
| Mock RWA SAC | `CASW7MU6IMROJISH4CQ4SLWDJ76VWQP2BZJXFSKXIDEG6T5VHY7E4CIP` |
| Mock USD SAC | `CAXLBC4VYVUJ7AUGVMO6EY4QXEYCUYUTIDPTJ3HWKZLFLZTYOGDZ4EWJ` |
| Mock NAV oracle | `CBOKNQLUTWUCJ76L73CQBPDDY5FBABWFQRPVCOZXUVPXRDK3C24QCKWP` |
| Credit line | `CCX2SEIDXEXLNL6IQG62CFEZZUTSDOPOUALJ6X342ORW5HHPP3JNBSDJ` |

Verified locally: **24 passing Rust tests**, successful frontend production build, real testnet payment/liquidation/freeze/clawback/oracle scenarios, direct SAC authorization rejection, and instance TTL maintenance. [Browser evidence](deployments/browser-evidence.json) records confirmed real testnet transactions executed through the UI using a local wallet-protocol test adapter, with no browser errors. Historical installed Freighter 5.49.0 evidence covers deposit, supplier payment, repayment, and withdrawal on the preceding build; see [real-wallet evidence](deployments/freighter-evidence.json). Current-build real-wallet status is recorded separately in the verification manifest.

[Desktop verification screenshot](deployments/browser-treasury.png) · [Mobile verification screenshot](deployments/browser-mobile.png)

## Financial rules

All asset and NAV decimals are 7. Token amounts are base-unit integers. NAV is Mock USD per whole RWA. UI amounts parse to `bigint`; contract math is checked `i128`. Very large inputs that overflow intermediates fail explicitly; full-range multiplication is not promised.

```text
collateral_value = floor(collateral_units × NAV / 10^7)
max_debt = floor(collateral_value × 8000 / 10000)
ltv_headroom = max(0, max_debt − debt)
available_credit = min(ltv_headroom, vault_debt_liquidity), subject to current eligibility
health_factor_bps = floor(collateral_value × 9000 / debt)
liquidatable when collateral_value × 9000 <= debt × 10000
collateral_out = ceil(debt_repaid × 10^7 × 10200 / (NAV × 10000))
```

Debt-free health factor is absent and displayed as N/A. Partial withdrawals are allowed if post-withdraw debt respects LTV. Debt-free withdrawals do not need NAV. Liquidation has a fixed 2% bonus; requested payout above recorded collateral fails without charging the liquidator. There is no automatic collateral cap, debt forgiveness, interest, lender shares, liquidity withdrawal, redemption, or resumption of impaired credit. Debt-free recovery release is implemented.

## NAV policy

The mock oracle publishes arbitrary test observations with an increasing sequence. The credit admin separately accepts a valid observation. User transactions must see the exact current accepted observation, with positive price, fixed decimals, no oracle pause, no future date, age <=3600 seconds, and no accepted timestamp regression. A new valid publication blocks valuation until accepted. Invalid latest publications block operations rather than silently falling back to an older price.

Prices must remain within 20% of both the previous accepted price and the immutable initial 1.00 anchor. The anchor prevents cumulative small accepted moves from bypassing the total demonstration band. It is a circuit breaker, not assurance of truthful pricing; a malicious oracle/admin can still manipulate prices within the allowed band. Large legitimate moves also stop liquidation. No business calendar, market-hours logic, averaging, or independent price consensus exists.

NAV failures block draws, indebted withdrawals, and liquidation. They do not prevent repayment or otherwise valid debt-free withdrawals. Read-only views report unavailable valuation rather than silently presenting cached prices as current.

## Impairment and accounting

> Impairment recording and collateral-loss reconciliation require explicit admin transactions. This MVP does not subscribe to issuer events or automatically persist impairment when another transaction fails. Synchronous authorization and balance checks block unsafe operations. Production recovery, loss allocation, and issuer coordination remain unresolved dependencies.

`mark_impaired` records reason and ledger timestamp without modifying debt or collateral. `reconcile_collateral` compares actual SAC custody with the fixed borrower's recorded collateral, records any deficit as cumulative loss, reduces recorded collateral, and marks impairment. Debt stays outstanding. Repeated reconciliation does not double-count the same deficit. A shortfall alone is not proof of clawback; inspect issuer transaction evidence to establish cause. Unsolicited surplus does not become borrower collateral.

Paused or impaired positions cannot deposit, draw, perform ordinary withdrawal, or liquidate. Repayment remains available if the Mock USD transfer succeeds. A separate debt-free recovery path returns remaining collateral only after restored permissions, no shortfall, admin release approval, and borrower authorization. Pause blocks that release. Impairment remains permanent, and a frozen vault still cannot deliver tokens. Fresh deployments reset demo scenarios.

Soroban rolls back application state and successful events on failed invocations. A rejected draw cannot persist impairment, consume an invoice, update accepted NAV, or emit a durable successful rejection event. UI displays typed errors and diagnostics separately from confirmed events.

## Storage, maintenance, and resets

Bounded global config and accepted NAV use instance storage. Position, invoice replay records, and approval records use persistent storage. Successful relevant mutations extend accessed entries to 100000 ledgers when below the 10000-ledger threshold, within the current network limits. Archived persistent state must be restored, never replaced with an empty position or an unused invoice. RPC simulation/assembly supplies restoration data when supported by the network.

`pnpm demo maintain` submits instance TTL extensions for the interactive deployment and prints hashes for confirmation. This does not extend every invoice/approval entry or all WASM code. For longer-lived operation, inspect and extend instance, code, SAC balances, and persistent replay/approval entries with current Stellar tooling; restore archived entries through SDK simulation/assembly or the CLI restore command before retrying. There is no production keeper. Testnet resets require a fresh setup, not restoring old-network state.

## Security assumptions and limitations

- Issuer can revoke or destroy collateral; protocol approval cannot override it.
- Protocol admin, issuer, and oracle operator are trusted demo roles, with no multisig or timelock.
- Asset contracts must be actual SAC executables; constructor checks executable type and decimals. Scripts derive their IDs from asset code, issuer, and testnet passphrase. This fixture assumes unchanged SAC administrator identity.
- Supplier approval and random invoice IDs do not prove a real invoice or prevent collusion.
- All addresses, amounts, references, and events are public; no PII is stored. Hashing predictable business data does not make it private.
- Liquidation requires available debt funding, a valid NAV, current authorizations, and enough collateral. Insolvency and bad debt recovery are not solved.
- No audit, legal assessment, insurance, compliance guarantee, mainnet safety claim, or issuer agreement is provided.
- Browser signing must use Freighter on testnet. No private key belongs in a browser bundle or public environment variable.

## Verification

`cargo test --workspace` exercises the built-in SAC implementation, authorization trees, custody, liquidation, repayment, impairment, NAV gates, rounding, events, and TTL behavior. `pnpm build` typechecks and builds the frontend. Testnet scenarios assert actual balance and position outcomes and record transaction hashes. See `deployments/` for the results of executed runs; do not infer a completed run merely from the existence of a script.

## Testnet resource fees

During verification, testnet returned WASM upload resource fees above the normal transaction uint32 limit. `lib/assemble.mjs` preserves the simulated resources and uses a protocol-23+ fee-bump envelope when necessary. These are faucet-funded **testnet XLM** costs. The browser may request two signatures in that case: the inner transaction, then its fee-bump envelope. Do not reduce simulated resource fees to work around the limit. Mainnet transactions are outside this project's scope.

## Browser end-to-end verification

```sh
pnpm exec playwright install chromium
pnpm demo setup browser
# Keep pnpm dev running in another terminal.
node scripts/browser-test.mjs
```

The browser test uses a local Freighter message-protocol adapter, with signing keys retained in the Node test process. It exercises the actual UI and real testnet transactions, and remains distinct from the separately verified real Freighter 5.49.0 session documented below. It routes only its own browser test's public deployment configuration to the fresh browser fixture; the ordinary frontend keeps the interactive configuration. Screenshots and public transaction evidence are saved under `deployments/`.

The host test SDK has a conversion limitation for optional custom types nested in contract structs. The ABI therefore represents absent impairment as `ImpairmentReason::None`, and optional NAV observations as `ObservationState::{None,Some}`. `nav_status.error` is an optional stable numeric error code. Generated frontend specifications preserve these wire shapes.

The saved freeze and clawback result snapshots include a successful 1 Mock USD repayment after impairment/reconciliation; the reconciliation itself never reduces debt.

GitHub Actions is configured in `.github/workflows/check.yml`. The initial hosted run was blocked before any steps by GitHub account billing/spending controls; it did not execute tests. Local verification and testnet evidence are recorded separately.

[Verification summary](deployments/verification.json) · [On-chain code verification](deployments/code-verification.json). Run `node scripts/verify-deployment.mjs` after building to compare the interactive contracts with local WASM. Evidence files include a completion flag; incomplete attempts are retained alongside the later successful verification.

## Real Freighter extension verification

The installed Freighter 5.49.0 extension in Brave signed a classic transaction creating the two mock trustlines, followed by four confirmed Soroban transactions: deposit 1000 Mock RWA, pay a supplier 100 Mock USD, repay 100 Mock USD, and withdraw 1000 Mock RWA. The supplier balance increased exactly 100 while the borrower balance stayed unchanged during the draw. The final position has zero debt and zero collateral. Cancel returned a rejection and re-enabled controls; invoice replay was rejected before another signature. Existing wallet secrets were never exported or imported. Public receipts and checked balances are in [freighter-evidence.json](deployments/freighter-evidence.json).

To repeat using an existing testnet Freighter account distinct from the generated demo roles:

1. Keep `pnpm dev` running. Open `http://127.0.0.1:5174/freighter-test.html`, connect Freighter on **Stellar Testnet**, and create the two mock-asset trustlines. This development-only test page is outside the four-screen product navigation and the default production build.
2. Run `node scripts/prepare-freighter.mjs YOUR_PUBLIC_G_ADDRESS`. This creates a separate credit/oracle fixture, authorizes and prefunds mock assets, and temporarily selects its public frontend configuration. It requires the local demo issuer/admin keys; it never reads the existing Freighter wallet's secret.
3. Reload the main app, connect the same wallet, deposit 1000 RWA, pay the approved supplier 100 Mock USD, repay 100, and withdraw 1000. Review each testnet signature in the extension.
4. Restore the default fixture with `cp deployments/interactive.json frontend/public/deployment.json`.

The latest uninterrupted combined rehearsal completed successfully. Its exact receipt counts and evidence file are recorded in [verification.json](deployments/verification.json). Hosted CI remains separate from these local and testnet checks.

## Development-server file protection

The Vite server binds to loopback and explicitly denies `.demo-secrets`, `.stellar`, `.git`, environment files, and CRT/PEM files. The regression test uses HEAD requests only: raw, module-import, and URL-encoded paths to the ignored demo-key file must return 403, while the app, ABI, and shared fee helper remain available. Run `pnpm test:dev-security` with `pnpm dev` running after local demo setup. CI creates a disposable non-secret fixture for this check; it does not receive wallet keys. Results are in [dev-server-security.json](deployments/dev-server-security.json).

## Remaining limits after focused fixes

The fixed oracle anchor and freshness rules can block liquidation during large price shocks or outages; there is no emergency valuation route. Synthetic NAV does not prove an executable exit price. No lender shares, lender capital withdrawals, interest, maturity/default workflow, or bad-debt allocation exist. Borrower SAC revocation alone does not disable credit while the vault remains authorized; supplier payment eligibility is a separate protocol policy. No real-asset yield entitlement or distribution handling is implemented.

Incident recording is admin-triggered, with no background keeper. Failed transactions roll back rather than persisting impairment. Reconciliation records vault revocation and actual shortfalls; repeated reconciliation does not count the same loss twice. Existing surplus is not attributed as borrower collateral. Fully impaired positions with no remaining collateral have no release to perform.

The frontend refreshes every 15 seconds while visible and distinguishes read failures from zero balances. Liquidation quotes are indicative; current simulation and token transfers determine execution. Pending/unknown submissions retain their hash and block new transaction actions until a status recheck establishes a terminal outcome.

Previous real-Freighter receipts remain historical evidence for their recorded build. Consult the current verification manifest for whether the new build and recovery sequence were repeated with the real extension.

For two real Freighter signing roles, pass a separate public admin account as the second argument: `node scripts/prepare-freighter.mjs BORROWER_PUBLIC_ADDRESS ADMIN_PUBLIC_ADDRESS`. The script faucet-funds that testnet admin if needed and never obtains its private key. In the app, connect that admin, approve the configured supplier, publish Normal NAV, and accept it before the borrower draws. The same real admin must reconcile and approve recovery release. Issuer actions still use the local demonstration issuer unless separately exercised through a real issuer wallet.

For a machine-generated local check record, keep the development server running and use `pnpm verify:local`. After completed testnet/browser runs and code verification, `node scripts/verification-manifest.mjs` curates the current evidence. These tools assert completion and build identity rather than treating old receipts as proof of new code.

## Current-build real Freighter verification

The installed extension signed six confirmed transactions on the focused-fix build: deposit 1000, pay the supplier 100, repay 100, ordinary withdrawal 1000, another deposit 1000, and recovered withdrawal 1000. Source account, contract address, method, amounts, balances, and deployed WASM identity are checked by `node scripts/verify-freighter-current.mjs`. Public evidence is in [freighter-recovery-evidence.json](deployments/freighter-recovery-evidence.json).

For this particular real-wallet recovery fixture, debt was repaid before the issuer incident. Issuer revocation, admin reconciliation, reauthorization, and release approval were signed by the local CLI. Repayment during impairment and role separation are independently exercised by the full CLI and browser-adapter suites. Real-extension admin reconciliation and release approval are now verified on a separate admin fixture; see [admin evidence](deployments/freighter-admin-evidence.json). The same installed Freighter account serves as borrower on the borrower fixture and admin on the admin fixture. Each fixture has a distinct configured borrower and admin. This does not claim a two-extension-account live flow within one deployment.

[Recovery UI](deployments/browser-recovery.png) is a read-only screenshot of the browser fixture after settlement. [Refresh check](deployments/ui-refresh-check.json) verifies the timestamp display; screenshots are not substitutes for transaction receipts.

## Real Freighter admin approval

The existing Freighter account signed `reconcile_collateral` and `approve_collateral_release` on a separate 100 MOCKRWA, zero-debt test fixture. Approval while issuer authorization was revoked failed in simulation with `IssuerUnauthorized`; after CLI issuer reauthorization, the extension signed the successful approval. A CLI-signed borrower withdrawal then delivered exactly 100 MOCKRWA, consumed approval, and preserved impairment. Source account, methods, deployed code hash, and resulting balances are verified in [freighter-admin-evidence.json](deployments/freighter-admin-evidence.json). No wallet password or secret was obtained.

This fixture reuses the existing oracle and SACs; only its credit vault is fresh. Its purpose is admin signing and debt-free release, not oracle administration or borrowing. Reproduce with `node scripts/freighter-admin.mjs setup ADMIN_PUBLIC_ADDRESS`, sign reconciliation in the frontend, run `node scripts/freighter-admin.mjs restore`, sign approval in the frontend, then run `node scripts/freighter-admin.mjs verify RECONCILIATION_HASH APPROVAL_HASH`. The final verification consumes approval by submitting the CLI borrower withdrawal, so use a fresh fixture for a repeat. Restore the default public configuration afterward.
