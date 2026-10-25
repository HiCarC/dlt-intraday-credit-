# Independent standalone contract review

Reviewer: independent contract-review agent, read-only review required by IMPLEMENTATION_PLAN.md section 11. Scope: common types, oracle, credit and tests, including section 16 ABI amendment. Separate Blend work excluded.

Reviewed arithmetic, authorization, borrower exclusions, oracle acceptance/validation, custody diagnostics, reconciliation, events, and state/TTL behavior. No unresolved required core-contract correction was found on recheck.

Resolved findings:

- Deposit/withdraw positive-amount checks masked pause/custody failures. Moved after the shared guard and added combined-failure tests.
- Fresh-oracle test reused an address whose storage survived testutils registration. Changed to a distinct oracle/config pointer.
- Event tests assumed a cumulative buffer. Corrected to assert no committed vault events after a rejected invocation and exact successful payload from the latest invocation.
- Archival test initially inherited ledger sequence zero. Set sequence 1,000 and explicitly expire position/invoice lifetimes before restoration.

Added coverage: independently unreadable token balance/authorization; successful full liquidation and remaining collateral; zero-sequence/equivocation/sequence regression; exact deviation boundary; generated try variants; floor/min-output and NAV-change slippage; position unavailable; permanent impairment; invoice consumption after repayment; and real-WASM archival snapshot restoration.

Review is not a production audit and does not replace the separate testnet, installed-wallet, and delivery acceptance gates. See work-packages.md and current evidence for executed outcomes.
