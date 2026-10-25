export type NetworkProfile = {
  network: "testnet" | "mainnet";
  rpcUrl: string;
  networkPassphrase: string;
};
export function networkConfig(
  network?: string,
  rpcUrl?: string,
): NetworkProfile;
export function validateDeployment(d: any, deployed?: boolean): NetworkProfile;
export function assertRpcNetwork(
  server: { getNetwork(): Promise<{ passphrase: string }> },
  deployment: NetworkProfile,
): Promise<void>;
export function explorerUrl(
  d: NetworkProfile,
  kind: string,
  id: string,
): string;
export function requireTestnet(network?: string): void;
