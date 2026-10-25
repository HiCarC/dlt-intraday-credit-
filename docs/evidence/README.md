# Standalone final-2 verification

Implementation follows IMPLEMENTATION_PLAN.md, including the documented SDK wire-format amendment in section 16. Impairment is permanent; recovery APIs are removed. The clean-product branch removes the separate Blend application; original integration checks below are retained as historical acceptance evidence.

- [Current machine-readable verification](final2-verification.json)
- [Local checks](final2-local-checks.json): formatting, clippy, workspace tests, WASM builds, ABI consistency, 3 ABI tests, archived/restored Wasm snapshot test, 5 UI logic tests, 10 backend regressions, frontend build and secret/dev-server checks passed. Credit has 38 native tests plus its separately executed Wasm archival test.
- All four acceptance scenarios passed twice: [first run](2026-10-25T18-25-56.548Z/manifest.json), [second run](2026-10-25T18-45-09.941Z/manifest.json). Each uses fresh oracle/credit pairs. Simulation rejections have no transaction hash.
- [Installed Freighter proof](final2-freighter.json): native extension confirmed deposit 1,000 and direct supplier payment 100; source, contract, raw amounts, deployed WASM and exact balances were checked. Borrower cash did not increase during the draw.
- [Browser regression](browser-1792955494911/manifest.json): 10 confirmed UI transactions and 3 external fixture transactions independently verified on-chain; 0 browser errors. Covers cancellation, unavailable reads, unknown/pending status and recheck, both liquidation gates, permanent impairment and continued repayment.
- [Desktop](browser-1792955494911/treasury.png) shows liquidation/freeze before final repayment; [mobile](browser-1792955494911/mobile.png) shows zero debt with permanent impairment after restored permissions.
- [Backup video](browser-1792955494911/backup-demo.webm): 231.84 seconds, validated by ffprobe and a complete ffmpeg decode. Uses the local wallet-protocol adapter with real testnet settlement; installed-extension proof is separate above.
- [WP0 facts](../findings/wp0.md), [repository access](../findings/repository.json), and [resolved independent contract review](../findings/contract-review.md). The summary links repeated setup and signed maintenance receipts, including consumed invoice, approval and SAC-balance footprints.

Historical recovery receipts and previous ABI reports under docs/archive/deployments/ are retained as historical evidence. They are not promoted to current-build acceptance. Natural-age testnet eviction is not claimed: archival behavior was tested with actual compiled Wasm against expired/restored snapshots, plus signed restore/maintenance submissions.

The verification checkpoint predates repository delivery. The user subsequently authorized committing and pushing this implementation; Git history records that delivery. No public hosting or reviewer-access changes were performed. Keys remain outside Git and browser bundles. The local verification UI runs at http://127.0.0.1:5175/; the existing-wallet fixture is /?fixture=freighter-final2.

Delivery integration on top of the newer Blend commits was separately validated, including all 12 current backend regressions; see [delivery validation](delivery-validation.json).

Clean-product validation is recorded in `clean-product-local-checks.json` and `clean-product-browser.json`. Contract source behavior is unchanged; network configuration, public submission assets, standalone build and browser flows are rechecked separately.

## Clean-product release verification

The contract source and WASM hashes are unchanged. [Fresh browser execution](clean-product-browser.json) confirms 10 UI transactions and 13 independently verified testnet receipts with zero page errors. It uses a local wallet-protocol adapter; the original installed Freighter proof remains separate. The submission build bundles this new recording.

[Submission checks](clean-product-submission-checks.json) verify the built static pages, evidence links, responsive layout and network boundaries using mocked RPC responses. They do not claim mainnet execution. [Local checks](clean-product-local-checks.json) cover the standalone workspace, ABI, archival behavior, UI/network tests, frontend build and secret/dev-server protections.

[Clean-product release summary](clean-product-release.json) links the completed checks and configured-deployment proof. Testnet remains the submission target.
