import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { validateDeployment } from "./network-config.mjs";

export function configureDeployment(d) {
  const profile = validateDeployment(d);
  // The manifest is authoritative. Reject conflicting explicit operator settings.
  if (
    process.env.STELLAR_NETWORK &&
    process.env.STELLAR_NETWORK !== profile.network
  )
    throw new Error("STELLAR_NETWORK differs from manifest");
  if (
    process.env.STELLAR_RPC_URL &&
    process.env.STELLAR_RPC_URL.replace(/\/$/, "") !== profile.rpcUrl
  )
    throw new Error("STELLAR_RPC_URL differs from manifest");
  process.env.STELLAR_NETWORK = profile.network;
  process.env.STELLAR_RPC_URL = profile.rpcUrl;
}

export function operatorKey(d, role) {
  if (!d.addresses[role]) throw new Error("Unknown signing role");
  let seed = process.env.STELLAR_SIGNER_SECRET;
  if (!seed) {
    const filename =
      d.network === "testnet"
        ? ".demo-secrets/final2-keys.json"
        : ".operator-secrets/mainnet-keys.json";
    try {
      seed = JSON.parse(readFileSync(filename, "utf8"))[role];
    } catch {
      throw new Error(
        `Provide STELLAR_SIGNER_SECRET or an explicitly provisioned ${d.network} operator key file`,
      );
    }
  }
  let key;
  try {
    key = Keypair.fromSecret(seed);
  } catch {
    throw new Error("Invalid operator signing key");
  }
  if (key.publicKey() !== d.addresses[role])
    throw new Error(`Signing key does not match manifest role ${role}`);
  return key;
}
