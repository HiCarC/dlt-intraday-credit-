export const U: bigint;
export function toUnits(n: string | number): bigint;
export type Wallets = { business: string; approver: string };
export type Api = (name: string, body?: unknown) => Promise<any>;
export type Receipt = { hash: string; value?: any };
export type Payment = {
  ref: string;
  business: string;
  controller: string;
  pool: string;
  network: string;
  recipient: string;
  asset: string;
  amount: string;
  invoice: string;
  version: number;
  expires: string;
  nonce: string;
};
export type Snapshot = {
  at: number;
  wallet: { xlm: number; tbill: bigint; usd: bigint; kyc: boolean } | null;
  supplierUsd: bigint;
  price: { tbill: number; usd: number; timestamp: number };
  locked: bigint;
  lockedUsd: number;
  debt: bigint;
  debtUsd: number;
  limitUsd: number;
  availableUsd: number;
  health: number | null;
  cFactor: number;
  lFactor: number;
  borrowApr: number;
};
export function newWallets(): Wallets;
export function kp(secret: string): { publicKey(): string };
export function onboard(
  m: any,
  w: Wallets,
  api: Api,
  progress?: (id: string, status: "active" | "done" | "error", hash?: string) => void,
): Promise<string>;
export function trade(
  m: any,
  w: Wallets,
  api: Api,
  side: "buy" | "sell",
  amount: string,
): Promise<{ hash: string; quote: { price: string; usd: string; units: string } }>;
export function lock(m: any, w: Wallets, controller: string, units: bigint): Promise<Receipt>;
export function unlock(m: any, w: Wallets, controller: string, units: bigint): Promise<Receipt>;
export function newPayment(m: any, w: Wallets, controller: string, amountUnits: bigint): Promise<Payment>;
export function approvePayment(m: any, w: Wallets, controller: string, p: Payment): Promise<Receipt>;
export function executePayment(m: any, w: Wallets, controller: string, p: Payment): Promise<Receipt>;
export function repayAll(m: any, w: Wallets, controller: string): Promise<Receipt>;
export function snapshot(m: any, w: Wallets, controller: string | null): Promise<Snapshot>;
