# Treasury on Blend: three-minute walkthrough

This is an engineering release, not a live lending product. Use the evidence manifest and exact deployed addresses. Do not claim a production USDC/USDT0 route, formal Federal Reserve eligibility, an issuer agreement or a connected Xero tenant.

**0:00–0:30 — Customer and problem.** A business with treasury assets needs working capital to pay approved suppliers. Its treasury team needs to see committed collateral, accrued borrowing costs and liquidation exposure without allowing a spending wallet to redirect approved funds. A token's Treasury backing does not establish legal pledge eligibility or a transferable liquidation exit.

**0:30–1:00 — Architecture.** Show the controller and actual Blend pool addresses. Each business/pool pair has a separate position. Blend owns the lending mechanics: prices from its selected oracle, interest, health checks and auctions. Our controller owns spending authorization and exact supplier payments. Explain that native SAC issuer permissions are real, while these assets, their backing, prices, backstop-data response and capital are synthetic fixtures.

**1:00–1:40 — Payment.** Show wallet collateral and the controller's Blend position. The approver signs the exact supplier, asset, amount, invoice/version, network, controller, expiry and nonce. The business separately signs execution. Borrow and supplier transfer are atomic. Switch between the two synthetic debt routes; show real testnet receipts. Point out that manual payables are explicitly unverified. Xero connector code is not a live accounting connection.

**1:40–2:10 — Repayment and risk.** Show accrued debt rather than a flat counter. Repay with a maximum debit: Blend computes live debt and refunds excess. Show health-constrained withdrawal and external auction visibility. Application pause does not stop Blend auctions. A failed final supplier transfer is tested to roll back both borrowing and payment consumption.

**2:10–2:40 — What discovery actually found.** Show the timestamped mainnet route matrix. The three inspected pools do not provide an admitted route: status restrictions, zero/absent collateral support, and no USDT0 reserve in those pools. Positive USDC cash is not permission to borrow. Custody/legal eligibility/issuer exit remain unverified. A new pool would still need capital.

**2:40–3:00 — Next gate.** The engineering can be tested today against the official pool. A pilot needs a selected issuer/custodian, instrument-specific collateral evidence, an active funded compatible pool, a viable permitted liquidation exit, authorized accounting access and independent security review. We do not invent partners or traction.

## Recording checklist

- Show testnet, asset labels and fixture caveats before transactions.
- Capture public pool/controller identities, supplier address, both debt-asset flows and confirmed receipts.
- Show pending/unknown status and recheck; do not imply a timeout is a failed payment.
- Show the reserve/oracle observations and the timestamp of the latest successful read.
- Demonstrate a denied operation and explain whether it failed in simulation or was submitted and reverted.
- Show external auction evidence separately from app permission controls.
- Do not record seeds, key files, private SQLite data, OAuth tokens or unrelated private browser tabs.
- Arrange private GitHub reviewer access and upload the recording only through an authorized submission flow. These are external completion items.
