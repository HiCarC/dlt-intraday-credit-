export type NetworkProfile = {
  network: "testnet" | "mainnet";
  rpcUrl: string;
  networkPassphrase: string;
};
export function networkConfig(
  network?: string,
  rpcUrl?: string,
): NetworkProfile;
export function assertRpcNetwork(
  server: { getNetwork(): Promise<{ passphrase: string }> },
  deployment: NetworkProfile,
): Promise<void>;
