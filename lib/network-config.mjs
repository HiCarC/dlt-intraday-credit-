import { Networks } from "@stellar/stellar-sdk";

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
