# Treasury collateral route admission

Read-only observation: **2026-10-25T18:37:21.990Z**, mainnet ledger 65133531. Values are a snapshot, not a liquidity promise. **Both production routes remain blocked.**

| Candidate route / pool      | Collateral factor | Debt reserve | Pool status | Blockers                                                                                                                                                                                                       |
| --------------------------- | ----------------- | ------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| USTRY → USDC / FixedV2      | Unavailable       | Listed       | 3           | collateral reserve absent; pool not active; formal Fed eligibility unverified; legal rights and custody acceptance unverified; issuer transfer/redemption and liquidation exit unverified                      |
| USTRY → USDT0 / FixedV2     | Unavailable       | Absent       | 3           | collateral reserve absent; debt reserve absent; pool not active; formal Fed eligibility unverified; legal rights and custody acceptance unverified; issuer transfer/redemption and liquidation exit unverified |
| USTRY → USDC / YieldBloxV2  | 0%                | Listed       | 3           | zero collateral factor; pool not active; formal Fed eligibility unverified; legal rights and custody acceptance unverified; issuer transfer/redemption and liquidation exit unverified                         |
| USTRY → USDT0 / YieldBloxV2 | 0%                | Absent       | 3           | zero collateral factor; debt reserve absent; pool not active; formal Fed eligibility unverified; legal rights and custody acceptance unverified; issuer transfer/redemption and liquidation exit unverified    |
| USTRY → USDC / Etherfuse    | 90%               | Listed       | 4           | pool not active; formal Fed eligibility unverified; legal rights and custody acceptance unverified; issuer transfer/redemption and liquidation exit unverified                                                 |
| USTRY → USDT0 / Etherfuse   | 90%               | Absent       | 4           | debt reserve absent; pool not active; formal Fed eligibility unverified; legal rights and custody acceptance unverified; issuer transfer/redemption and liquidation exit unverified                            |

Pool status: 0/1 active, 2/3 on ice, 4/5 frozen, 6 setup. No compatible funded production route has been admitted.

## Exact identities and evidence

- USDC: `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`
- USDT0: `CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF`
- USTRY: `CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR`
- CETES: `CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV`
- FixedV2: `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD`; WASM `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e`; oracle `CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS`; backstop `CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7`.
- YieldBloxV2: `CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS`; WASM `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e`; oracle `CD74A3C54EKUVEGUC6WNTUPOTHB624WFKXN3IYTFJGX3EHXDXHCYMXXR`; backstop `CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7`.
- Etherfuse: `CDMAVJPFXPADND3YRL4BSM3AKZWCTFMX27GLLXCML3PD62HEQS5FPVAI`; WASM `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e`; oracle `CAVRP26CWW6IUEXBRA3Q2T2SHBUVBC2DF43M4E23LEZGW5ZEIB62HALS`; backstop `CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7`.

The [raw discovery](../evidence/treasury-mainnet-discovery.json) includes code/issuer identities, issuer flags, observed technical pool authorization, cash, reserve indices/rate curves/indicative APR, factors/caps/status, oracle observations and backstop data where reads succeed. Technical authorization does not establish legal custody or liquidation rights. Missing reads remain unverified. USDT0 was absent from the three inspected reserve lists; this is not an exhaustive market inventory.

USTRY is only a research candidate, not an admitted Fed-eligible security. Exact legal rights, custody/segregation, pledge priority, transfer restrictions, redemption terms and Reserve Bank acceptance remain unverified. CETES/EUR/FX workflows are outside the first release.

Observed USTRY issuer flags: `auth_required=false`, `auth_revocable=true`, `auth_clawback_enabled=true`. Default receivability does not remove native freeze/clawback powers or establish legal custody or exit rights.

## Admission work that code cannot substitute

| Requirement                                | Evidence needed                                                                                                                          | Current state                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Exact instrument/legal rights              | Governing offering/ownership documents, enforceable holder and transfer rights                                                           | Unverified; issuer/counsel required                                      |
| Formal Federal Reserve collateral criteria | Correct Reserve Bank framework, instrument-specific eligibility, approved custody and pledging arrangements; counterparty qualifications | Unverified; Treasury backing and Blend listing are insufficient          |
| Custody and encumbrance                    | Pool/controller permission, legal custody opinion, segregation/priority, no simultaneous pledge                                          | Unverified; onchain positions tracked separately per controller/pool     |
| Transfer and redemption                    | Actual holder eligibility, issuer authorization, redemption agreements/windows/fees                                                      | No issuer agreement                                                      |
| Liquidation exit                           | Permitted auction position acquisition and underlying withdrawal, funded buyers, enforceable conversion/redemption                       | Unverified; no pool-wide liquidator allowlist                            |
| USDC borrowing                             | Active compatible collateral reserve, appropriate risk/oracle/backstop configuration and executable cash/caps/utilization                | Inspected candidate routes blocked by status/reserve restrictions        |
| USDT0 borrowing                            | Exact official Stellar asset plus active compatible funded reserve                                                                       | Reserve absent in the three inspected pools; operator/lender work needed |

Creating a new pool would still require lender capital and compatible issuer/custody/exit terms. Existing pools are preferred; no new production market was created. Discount-window eligibility does not itself grant a business access to central-bank lending.

## Primary and discovery sources

- [Federal Reserve collateral eligibility](https://www.frbdiscountwindow.org/pages/collateral/collateral_eligibility) and [Federal Reserve discount-window pledging arrangements](https://www.federalreserve.gov/monetarypolicy/discountrate.htm). Applicable instrument and pledge acceptance must be verified; do not import a different program's eligibility list.
- [Official Blend V2 release](https://github.com/blend-capital/blend-contracts-v2/releases/tag/v2.0.0_pool_cli22.0.1), [pool source](https://github.com/blend-capital/blend-contracts-v2/tree/c19abee5b9be4f49e0cda9057e87d343e5dcc095/pool/src) and [pool oracle design](https://docs.blend.capital/blend-whitepaper). The deployed pool chooses the oracle; its address is not proof of RedStone or TWAP.
- [Official Stellar USDT0 identity](https://developers.stellar.org/launch/usdt0). Real USDT0 is not our SIMUSDT0 token.
- [Etherfuse pool utility discovery list](https://github.com/etherfuse/etherfuse-blend-pool-utils/blob/main/mainnet.contracts.json). Used to find candidates; direct RPC observations, not the list, establish the reported onchain state.

Regenerate with `pnpm treasury:routes`. Do not treat this time-stamped report as a live admission decision.
