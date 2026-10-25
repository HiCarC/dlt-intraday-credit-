# WP0 findings — standalone final-2

Network: Stellar testnet, passphrase `Test SDF Network ; September 2015`, observed protocol 29. Public evidence: [signed probe manifest](../evidence/wp0-2026-10-25T18-24-44.311Z/manifest.json). Earlier incomplete attempts remain labelled incomplete.

| Finding | Verdict | Executed evidence / limitation |
|---|---|---|
| F1 contract authorization, receipt and transfer | Confirmed | Authorized credit vault; borrower deposited 10 Mock RWA and withdrew 10 through real SAC transfers. |
| F2 unauthorized vs missing trustline | Confirmed | Existing issuer-denied trustline rejects with SAC #11; admin without a collateral trustline rejects with #13. Full raw diagnostics retained. |
| F3 partial/full contract clawback | Confirmed | Minted 100 to probe vault, clawed back 10 then 90; balance 90 then 0, authorization remained true after both. |
| F4 generated recoverable results | Confirmed | Native generated `try_` test asserts `Ok(Ok(value))` and `Err(Ok(error))`; real RPC positions decode successfully. Other recoverable invocation errors map explicitly; fatal host failures are not claimed recoverable. |
| F5 built-in SAC harness | Confirmed | Unit tests use built-in SAC flags/auth/revocation/clawback, restrictive authorization trees, and real transfer rollback; signed probes supplement host tests. |
| F6 pinned tools/protocol/TTL/restoration | Confirmed with acceptance boundary | Built/deployed/invoked standalone WASM, generated ABI consumed on testnet. Protocol29 maximum TTL 3,110,400; requested target 1,555,200 / threshold 518,400 is supported. Compiled-WASM archival snapshot test and signed explicit maintenance/restoration are separate checks; natural-age network archival is not claimed. |
| F7 immutable unrestricted debt issuer | Confirmed | Distinct issuers; exact debt flags verified via Horizon. Submitted SetOptions trying AUTH_REQUIRED failed with `cant_change`; the subsequent debt-token transfer succeeded. Hash/result retained. |

The manifest records exact Rust, Stellar CLI, Node and pnpm versions. Soroban SDK is 29.0.1; JS SDK is 17.3.0. Generated clients extract only their success variant.

Reproduce: `pnpm contracts:build`, `pnpm bindings`, `node scripts/demo.mjs setup final2-probe`, `node scripts/wp0.mjs`. Keys are ignored `.demo-secrets/final2-keys.json`; only public addresses/transactions appear in evidence. SAC identity is derived from classic asset code, original issuer, and network passphrase.

Stages: `bash scripts/setup.sh 00-accounts`, `10-assets`, `20-deploy`, `30-authorize`. Existing staged deployments are reused only after public configuration checks; independent scenarios always create fresh custom pairs. Freeze and clawback remain scenario operations, never safe setup operations.

Restoration: `pnpm test:archive` exercises actual compiled WASM against expired/restored ledger snapshots. `node scripts/maintenance.mjs deployments/interactive-final2.json --restore [invoice-hex ...]` submits explicit restoration then TTL maintenance for identified keys. Invoice identifiers must come from the same fixture; unavailable state is never replaced. Restoration of naturally archived live-network entries requires those entries to have aged out and is not inferred from simulation alone.

Repository access was verified with `gh repo view Ynyesto/hack-meridian-2026 --json nameWithOwner,isPrivate,defaultBranchRef,url`: private repository, canonical owner/name `Ynyesto/hack-meridian-2026`, default branch `feat/permissioned-rwa-credit`. Existing checkout/branch reused; visibility unchanged. See repository.json.

Signed maintenance also succeeded with a consumed browser payment invoice and an approval created after setup, including SAC vault-balance keys derived from simulation. It extended real identified entries without changing position/debt or refreshing NAV. Completed manifests are linked from final2-verification.json.
