> Historical standalone design. Superseded for the active product by [Blend specification](docs/blend-product-spec.md). The standalone files it names are on the `clean-product` branch.

# Implementer brief: PermissionedRWA Credit

Derived from [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md), final-2.
Source SHA-256: `1dd5716d0557c05f77084522833d76106b423605a785a74495234871f0700a59`.

## 1. Start here

The final plan supplies all functional requirements.
This brief supplies reading routes and work-package gates.
If the documents conflict, the final plan controls.
The archived plans and gap map are background references.
Their instructions do not extend the final plan.

1. Read applicable repository instructions and your assigned work package.
2. Read final plan sections 1-3 and 13-14.
3. Load the additional sections in the table below.
4. Inspect existing findings, bindings, code, and the agreed coordination location.
5. Verify the source hash before work starts.

Run `bash scripts/check-brief-sync.sh` from the project root.
The check detects a changed source revision; it does not prove semantic agreement.
If the hash differs, reconcile affected requirements before refreshing it.

The current folder contains a planning package.
Contract code, deployment scripts, and testnet evidence remain implementation deliverables.
The plan does not grant permission for external actions.
Use current user authorization and repository rules.

## 2. Assignment routes

| Assignment | Additional final plan sections | Required input |
|---|---|---|
| WP0: harness and facts | 4; 5 interfaces/errors; 6 units; 9 storage; 10 fixtures | Exact repository identity; authorized testnet access |
| WP1: both custom contracts | All of 4-11 | Passing F1-F7 findings; pinned tools |
| WP2: acceptance scripts | 4-10; 11 rejection and rollback cases | Frozen bindings; reviewed contracts; setup harness |
| WP3: borrower interface | 5 interfaces; 6 NAV/units; 10 evidence; 12 | Frozen generated clients; public fixture configuration |
| WP4: README and pitch | 2 claims; 3 setup; 8 impairment; 9 maintenance; 10 evidence; 15 sources | Confirmed outcomes from WP2/WP3 |
| Independent contract reviewer | All of 4-11 and the implementation diff | Pinned tools; test results; WP0 transcripts |

For API or behavior questions, consult the final plan directly.
The brief deliberately omits a second copy of the contract specification.

## 3. Ownership and gates

| WP | Owned output | Completion gate |
|---|---|---|
| WP0 | Setup/probe scripts, findings, public manifest format | F1-F7 have passing evidence; fresh setup works |
| WP1 | Both Rust crates, generated bindings, domain notes, short ADRs | Compiled interface freeze; required checks pass; independent review resolved |
| WP2 | Demo entry point, scenario helpers, public evidence | Payments, freeze, clawback, and oracle scenarios pass twice from fresh pairs |
| WP3 | Borrower interface and read-only result panels | Borrower signs a supplier payment; current results match chain state |
| WP4 | Product README, pitch, backup recording | Required setup, evidence, limitations, and reproduction instructions are complete |

One owner implements both custom contracts.
WP0 and WP2 can share an owner after script boundaries are agreed.
WP1 produces bindings; WP3 consumes the frozen output.
WP3 can start after interface freeze.
Final acceptance requires the reviewed contracts and the integrated results.

Use one agreed coordination location for ownership, blockers, and interface changes.
Respect assigned directories and existing work.
On handoff, record completed work, remaining work, the next command, and blockers.
For interface changes, update the plan, dependent bindings/tests, brief hash, and affected handoffs together.

## 4. Review boundaries

Before accepting a contract change, review these areas:

- Fixed borrower and role exclusions.
- Real nested authorization and both liquidation permission gates.
- Exact units, rounding, checked arithmetic, and absolute debt limits.
- Latest-versus-accepted NAV, freshness, deviation, and regression.
- Atomic token transfers, invoice durability, and failed-call rollback.
- Custody checks, explicit impairment, and incremental loss reconciliation.
- Storage TTL, restoration, and unavailable-state behavior.

Use final plan section 11 for the complete required test matrix.
Do not restore the archived interest, term, pooled-accounting, or recovery requirements.

## 5. Completion and scope control

Use final plan section 13 for the cut order.
Dedicated admin/liquidator screens and visual additions are optional.
The minimum borrower payment interface, all core scenarios, and financial/authorization checks remain required.

Use final plan section 14 for the definition of done.
Report a failed or blocked required gate explicitly.
Keep local completion and pending repository delivery separate.
Use executed transactions and actual state to support demonstration claims.
Preserve secrets outside git, browser bundles, and public evidence.
