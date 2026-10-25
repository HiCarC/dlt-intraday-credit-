import { Networks, StrKey, Asset } from "@stellar/stellar-sdk";

export function networkConfig(network = "testnet", rpcUrl) {
  if (!["testnet", "mainnet"].includes(network))
    throw new Error("Network must be testnet or mainnet");
  const endpoint =
    rpcUrl ||
    (network === "testnet" ? "https://soroban-testnet.stellar.org" : "");
  if (!endpoint)
    throw new Error("Mainnet requires an explicit HTTPS STELLAR_RPC_URL");
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("RPC must be HTTPS without embedded credentials");
  return {
    network,
    rpcUrl: url.href.replace(/\/$/, ""),
    networkPassphrase:
      network === "testnet" ? Networks.TESTNET : Networks.PUBLIC,
  };
}

export function validateDeployment(d, deployed = true) {
  if (!d || d.interfaceVersion !== "final-2")
    throw new Error("Deployment ABI must be final-2");
  if (typeof d.rpcUrl !== "string" || !d.rpcUrl)
    throw new Error("Deployment requires an explicit RPC URL");
  const profile = networkConfig(d.network, d.rpcUrl);
  if (
    d.network !== profile.network ||
    d.networkPassphrase !== profile.networkPassphrase
  )
    throw new Error("Deployment network and passphrase differ");
  for (const role of [
    "admin",
    "borrower",
    "supplier",
    "liquidator",
    "rwaIssuer",
    "usdIssuer",
  ])
    if (!StrKey.isValidEd25519PublicKey(d.addresses?.[role] ?? ""))
      throw new Error(`Invalid public address for ${role}`);
  const principals = ["admin", "borrower", "rwaIssuer", "usdIssuer"].map(
    (r) => d.addresses[r],
  );
  if (new Set(principals).size !== principals.length)
    throw new Error("Admin, borrower and issuers must be distinct");
  for (const role of ["supplier", "liquidator"])
    if (principals.includes(d.addresses[role]))
      throw new Error(`Excluded ${role} identity`);
  const kinds = deployed
    ? ["credit", "oracle", "collateral", "debt"]
    : ["collateral", "debt"];
  for (const kind of kinds)
    if (!StrKey.isValidContract(d.contracts?.[kind] ?? ""))
      throw new Error(`Invalid ${kind} contract address`);
  if (new Set(kinds.map((k) => d.contracts[k])).size !== kinds.length)
    throw new Error("Contract dependencies must be distinct");
  for (const [kind, role] of [
    ["collateral", "rwaIssuer"],
    ["debt", "usdIssuer"],
  ]) {
    const asset = d.assets?.[kind];
    if (asset) {
      if (asset.sac !== undefined && asset.sac !== d.contracts[kind])
        throw new Error(
          `${kind} asset metadata SAC differs from contract address`,
        );
      if (
        asset.issuer !== d.addresses[role] ||
        new Asset(asset.code, asset.issuer).contractId(d.networkPassphrase) !==
          d.contracts[kind]
      )
        throw new Error(
          `${kind} SAC identity differs from asset, issuer or network`,
        );
    } else if (d.network === "mainnet")
      throw new Error(`Mainnet requires ${kind} asset identity`);
  }
  // This release contains a mock oracle and no production recovery mechanism.
  if (d.network === "mainnet" && d.purpose !== "mock-asset-demonstration")
    throw new Error(
      "This release supports mainnet only as an explicitly labelled mock-asset demonstration",
    );
  if (
    d.network === "mainnet" &&
    (d.assets.collateral.code !== "MOCKRWA" || d.assets.debt.code !== "MOCKUSD")
  )
    throw new Error(
      "This mainnet demonstration requires MOCKRWA and MOCKUSD asset codes",
    );
  for (const role of ["outsider", "issuerDenied"])
    if (
      d.addresses[role] !== undefined &&
      !StrKey.isValidEd25519PublicKey(d.addresses[role])
    )
      throw new Error(`Invalid optional public address for ${role}`);
  return profile;
}

export async function assertRpcNetwork(server, deployment) {
  const { networkPassphrase } = networkConfig(
    deployment.network,
    deployment.rpcUrl,
  );
  if (deployment.networkPassphrase !== networkPassphrase)
    throw new Error("Configured network passphrase mismatch");
  const actual = await server.getNetwork();
  if (actual.passphrase !== networkPassphrase)
    throw new Error(
      "RPC network does not match the deployment; no transaction was signed or submitted",
    );
}

export function explorerUrl(d, kind, id) {
  if (!["contract", "tx", "account"].includes(kind))
    throw new Error("Unknown explorer entity");
  const { network } = networkConfig(d.network, d.rpcUrl);
  return `https://stellar.expert/explorer/${network === "mainnet" ? "public" : "testnet"}/${kind}/${encodeURIComponent(id)}`;
}

export function requireTestnet(
  network = process.env.STELLAR_NETWORK ?? "testnet",
) {
  if (network !== "testnet")
    throw new Error(
      "This fixture/scenario command is testnet-only. Use configured deployment tools for mainnet.",
    );
}
