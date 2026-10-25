# Final-2 ABI and fresh deployment boundary

The original standalone protocol follows IMPLEMENTATION_PLAN.md, including its section 16 wire amendment. The separate Blend experiment is preserved in Git history and removed from the clean-product branch; it is not governed by this specification.

The pinned Soroban SDK 29.0.1 fails testutils compilation for `Option<CreditError>` in contract structs: `CreditError: SorobanArbitrary` is not implemented. A reproduction was performed before interface freeze. Diagnostics therefore expose `issue: Option<u32>` with the exact specified credit codes. Optional observations retain `ObservationState::{None,Some}`; absent impairment retains `ImpairmentReason::None`, rejected as an impairment reason by the admin mutation. These explicit custom-value wrappers preserve the existing SDK host-conversion workaround. Primitive optionals are native. Neither absent authorization nor absent custody balance is converted to false/zero.

The constructor takes one CreditConfig and no longer discovers original issuers from SAC admin. Setup derives SAC IDs from the classic asset, issuer and testnet passphrase. Errors, liquidation minimum output, reconciliation return value and event schemas break the old ABI. Deploy fresh instances; do not attach new bindings to historical instances. Existing evidence remains historical, tied to its WASM hash.

Impairment is permanent. There is no recovery API, reset, release approval, debt forgiveness, or reopening of credit. Funds remaining after impairment are intentionally outside this demonstration's recovery scope.

TTL target is min(1,555,200, network max_ttl); threshold is one third of target. Runtime clamping supports test environments and lower network limits; findings must record the measured deployed target. Successful signed accesses persist extensions; simulations do not.
