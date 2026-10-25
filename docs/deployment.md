# Deploy the standalone product

## Testnet submission

Install the pinned dependencies, build the contracts, and run `pnpm verify:local` with the dev server running. `pnpm test:browser` creates a fresh testnet fixture and records signed adapter transactions; it requires Playwright Chromium (or `PLAYWRIGHT_CHROMIUM_EXECUTABLE`) and ffprobe. `pnpm test:submission` checks the built static site at port 5178 with mocked RPC responses. The existing reports describe previous confirmed testnet transactions; resets, stale prices and archived state may require fresh setup.

```sh
pnpm install --frozen-lockfile
pnpm contracts:build
pnpm bindings:check
pnpm deploy:testnet
node scripts/demo.mjs refresh interactive
pnpm deployment:verify deployments/interactive-final2.json
pnpm deployment:publish deployments/interactive-final2.json
pnpm build
```

Host **only `frontend/dist/`** on static HTTPS hosting, with `/index.html` as the application entry point. `/submission.html` links the bounded public evidence bundle and recording. `/freighter-test.html` provides testnet mock-asset trustline setup. No backend process, database, issuer key or admin key is required on the host. A browser-compatible HTTPS RPC endpoint is required; never put a private RPC credential into a public manifest.

For an external borrower, follow `scripts/prepare-freighter.mjs` and the installed-wallet instructions in README. A fixed-borrower deployment cannot be used by an arbitrary connected wallet. The operator prepares the matching fixture; the wallet owner signs its transactions. No wallet seed is requested.

## Configured deployment on either network

The same standalone WASM can be deployed against explicitly supplied native SACs. On mainnet this release supports a **mock-asset demonstration only**. It has a mock oracle and no recovery mechanism for impaired collateral. Real XLM pays fees and account reserves; no funded mainnet accounts, assets or RPC service are supplied by this repository.

Start from `config/mainnet.example.json` and replace every placeholder. Prepare a public JSON input following an existing final-2 deployment's shape:

- `interfaceVersion: "final-2"`, `network: "testnet"` or `"mainnet"`, exact `networkPassphrase`, an explicit HTTPS `rpcUrl`, and a unique lowercase `fixture`.
- `purpose: "mock-asset-demonstration"` is required on mainnet.
- Public `addresses`: admin, borrower, supplier, liquidator, rwaIssuer and usdIssuer. Admin/borrower/issuers are distinct. Suppliers/liquidators cannot be those excluded identities.
- Existing `assets.collateral` and `assets.debt`: asset code and original issuer. `contracts.collateral` and `contracts.debt` must equal their network-derived SAC addresses. Provision seven-decimal mock SACs on that network separately; never copy testnet SAC addresses into a mainnet manifest.
- The exact final-2 `risk` values shown in `deployments/interactive-final2.json`.

Before use, verify collateral issuer flags AUTH_REQUIRED, AUTH_REVOCABLE and AUTH_CLAWBACK_ENABLED, and the unrestricted debt issuer's AUTH_IMMUTABLE setting. Establish the required trustlines and holder permissions. The configured deployer checks SAC identity, code and decimals; it does not create accounts, mint assets or establish issuer/legal backing.

```sh
# Read-only: validate configuration, network, funded admin and existing SACs.
pnpm deploy:configured /absolute/path/to/public-config.json
# Deploy: supply the matching admin key through STELLAR_SIGNER_SECRET,
# or a separately provisioned .operator-secrets/mainnet-keys.json role map.
# Do not paste private keys into commands, logs, frontend settings or this repo.
pnpm deploy:configured /absolute/path/to/public-config.json --execute
```

The script writes a resumable public checkpoint and `deployments/<fixture>-<network>-final2.json`. It does not fund the vault, publish NAV, approve actors or authorize SAC holders. Those remain separate signed operator actions. If a submission times out, inspect its transaction hash before retrying; a missing confirmation is not proof of failure.

Use `pnpm credit:call <manifest.json> <role> <kind> <method> '<JSON arguments>'` for explicit actions. `kind` is credit, oracle, collateral or debt. Amounts are raw integer strings. Initial activation requires issuer authorization of the vault and required holders, admin supplier/liquidator approvals, a ledger-timestamped NAV publication and explicit acceptance, plus debt liquidity funding. The live UI reports those prerequisites; a deployed contract alone does not imply usable credit.

```sh
pnpm deployment:verify deployments/<fixture>-mainnet-final2.json
pnpm deployment:publish deployments/<fixture>-mainnet-final2.json
pnpm build
```

The publisher checks deployed WASM hashes, onchain constructor configuration, risk values, SAC identities and decimals. It copies only public fields to `frontend/public/deployment-mainnet.json`. The browser selects that manifest at `/?network=mainnet`; absent or mismatched configuration fails visibly. Testnet remains the default. Wallet network checks and explorer links follow the selected manifest. Mainnet does not display testnet scenario states as mainnet results.

## Operations and release status

`pnpm maintain:credit <manifest.json> --restore` uses the selected network and matching admin signer. Track consumed invoice references and any additional approved liquidators when maintaining persistent storage. Never treat unavailable archived state as a new unused invoice.

Demo/scenario/faucet commands refuse `STELLAR_NETWORK=mainnet`. They use only testnet keys. Mainnet operator calls never fall back to `.demo-secrets/`.

Local tests and testnet evidence are separate from mainnet acceptance. A real mainnet rehearsal, hosted-wallet check, account funding and issuer configuration remain external completion steps. Production use additionally requires real asset/custody admission, secure key operations, suitable pricing and liquidation exits, reviewed recovery/loss handling and independent security review.
