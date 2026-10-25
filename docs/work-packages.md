# Standalone final-2 coordination

Owner: primary implementation agent. Specification: IMPLEMENTATION_PLAN.md (final-2 with section 16 ABI amendment). The separate Blend work is preserved in Git history; this branch contains only the standalone product.

| Package | State | Blocker / next command |
|---|---|---|
| WP0 harness and observed facts | done | Signed F1–F7 probes, repeated staged setup and signed restore/TTL maintenance passed; natural-age archival boundary documented |
| WP1 contracts and bindings | done | Local checks and independent review resolved; current ABI/WASM frozen |
| WP2 acceptance scenarios | done | All four scenarios passed twice from fresh pairs; see docs/evidence/final2-verification.json |
| WP3 borrower UI | done | Current-build installed Freighter payment verified; headless regression and desktop/mobile inspection passed |
| WP4 docs and delivery | done | Current README/pitch, public evidence and validated backup recording complete locally; repository publication is separate |

Original implementation started at 54d3cfd. Clean-product starts from 5d2cabf in a separate worktree, under explicit user authorization to remove unnecessary features. Other worktrees remain untouched. Standalone testnet keys use .demo-secrets/final2-keys.json.

Required remaining gates must remain visible. Passing native tests or historical receipts does not establish a current deployment, real-wallet signing, or backup recording. No push/publication is implied.

## Final handoff

Local implementation and technical acceptance are complete. All four scenarios passed twice from fresh custom pairs; current-build installed Freighter deposit/payment, independent review, archived/restored Wasm snapshots, repeated setup, consumed-invoice/SAC-balance TTL maintenance, browser regression and backup recording are verified. See docs/evidence/final2-verification.json.

Next commands: `DEMO_UI_URL=http://127.0.0.1:5175 pnpm verify:local`, `pnpm verify:final2`, or `bash scripts/demo.sh --scenario all` for fresh network fixtures. Preserve .demo-secrets/final2-keys.json privately. Current local UI is http://127.0.0.1:5175/; the existing-wallet fixture is /?fixture=freighter-final2.

The verification checkpoint predates repository delivery. The user subsequently authorized committing and pushing this implementation; Git history records that delivery. No public hosting or reviewer-access changes were performed. Natural-age testnet archival was not waited out; compiled-Wasm expired snapshots and signed restore/maintenance submissions are the documented acceptance boundary. SDK wire substitutions are recorded in plan section 16 and ADR 001.

## Clean-product handoff

The standalone contracts remain final-2. Blend/Xero and retired recovery entry points are removed. A static submission page links public evidence. Network-specific configuration, code/config verification, operator calls and wallet signing support testnet and explicitly labelled mainnet mock-asset demonstrations. Mainnet funding, assets, deployment and execution have not been supplied or verified; see deployment.md. Clean-product reports distinguish current checks from preserved testnet contract acceptance.
