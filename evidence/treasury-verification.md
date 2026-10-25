# Treasury integration evidence

Verified 2026-10-25T18:50:16.962Z. **Engineering checks pass; production remains disabled. Native Freighter payment completion is pending exclusive access to the shared wallet window.**

- Local verification: **39 Rust tests** (24 preserved standalone tests + 15 controller tests), **12 backend/treasury tests**, **5 existing UI logic tests**; contract builds, generated bindings, frontend build, secret-pattern check and development-server HEAD protection checks pass. See [actual command results](../deployments/local-checks.json).
- **49 successful testnet receipts**, **1 intentionally reverted execution**, and **5 deployed code identities** verified directly against RPC. See the [curated manifest](treasury-verification.json).
- Both synthetic debt assets: [CLI supply → approved direct payment → accrued repayment → withdrawal](treasury-testnet-latest.json).
- Browser: [two debt flows, wallet cancellation, read failures, external refresh and pending recheck](treasury-browser.json). Signing uses a **test wallet adapter**, not the native extension. [Rendered view](treasury-readonly.png) and [read-only exact withdrawal simulation](treasury-readonly.json) cover the latest quote display.
- [Actual ledger rollback](treasury-rollback.json): a valid simulation was followed by removal of a dedicated recipient’s empty trustline. The submitted payment trapped at the final supplier transfer; Blend position, pool cash and invoice consumption were unchanged. After confirmed failure and restored trustline, the same approval succeeded. This is distinct from a preflight rejection.
- [External Blend auction](treasury-auction.json): executes while the app is paused; a liquidator can acquire pool positions while issuer-revoked, but underlying withdrawal fails until authorization is restored. This is a team-funded early fill, **not commercial liquidation demand**.
- [Native installed Freighter](treasury-native-freighter.json): confirmed synthetic trustline creation and collateral supply. Native supplier payments, repayment, withdrawal and approver signing remain pending; the [prepared approvals](treasury-native-approvals.json) were CLI-signed and have expired; regenerate them after wallet access is available. They do not prove native signing.
- [Mainnet route matrix](../docs/treasury-route-matrix.md) and [raw read-only discovery](treasury-mainnet-discovery.json): USDC and USDT0 production routes are explicitly blocked. No formal Fed eligibility, issuer/custody agreement or executable funded route is claimed.

## What a reviewer can reproduce

Read [implementation/setup and limitations](../docs/treasury-implementation.md), [three-minute walkthrough](../docs/treasury-judge-walkthrough.md), and [pitch/submission draft](../docs/treasury-pitch.md). Use the exact public manifests [CLI fixture](../deployments/treasury-testnet.json) and [native-wallet fixture](../deployments/treasury-wallet-testnet.json). Pool WASM provenance is [pinned here](../vendor/blend/provenance.json).

The original standalone contracts and historical [recovery verification](../deployments/verification.json) remain regression fixtures. The Blend integration was isolated from concurrent edits in the original checkout; those unrelated edits were not included.

## External completion items

Authorized Xero account access and live provider testing; legal instrument/custody/pledge evidence; active compatible funded real-asset pools and permitted liquidation exit; production security/operations; private reviewer access, recording and customer feedback. None is fabricated. The local API/SQLite service is not publicly hosted. GitHub CI status is recorded separately because account billing can prevent jobs from starting.

GitHub CI for implementation commit `c59d609` did not start because of the account billing/spending-limit block. The [provider response](treasury-ci.json) is recorded separately from the passing local checks.
