export type SourceFamily = "evm" | "solana" | "sui" | "stellar";
export type HubAsset = "ETH" | "USDC";
export interface RouteRequest {
  sourceChain: string;
  sourceToken: string;
  sourceWallet: string;
  hubWallet: string;
  hubAsset: HubAsset;
  amount: string;
}
export interface RouteQuote extends RouteRequest {
  id: string;
  adapter: string;
  hubChain: string;
  hubToken: string;
  bridge: string;
  sourceContract: string;
  sourceFamily?: SourceFamily;
  recovery: "status-and-refund" | "permissionless-mint";
  estimatedOut: string;
  minOut: string;
  expiresAt: number;
  seconds: number;
  externalFee: string;
  platformFee: string;
  estimatedGas: string;
  feeCurrency: string;
}

export type TransferStatus =
  | { status: "PENDING" | "PARTIAL" | "REFUNDED"; sourceTx?: string }
  | { status: "DONE"; sourceTx: string; hubTx: string; received: string };

/** execute submits once for the stable operation ID. resume and status
 * only reconcile an existing operation, including lost responses. */
export interface RouteAdapter {
  id: string;
  quote(request: RouteRequest): Promise<readonly RouteQuote[]>;
  execute(quote: RouteQuote, operationId: string): Promise<TransferStatus>;
  resume(operationId: string): Promise<TransferStatus>;
  status(operationId: string): Promise<TransferStatus>;
}

export const address = (value: string): boolean =>
  /^0x[0-9a-fA-F]{40}$/.test(value);
export const qrlAddress = (value: string): boolean =>
  /^(?:Q|0x)[0-9a-fA-F]{128}$/.test(value);
export const txHash = (value: string): boolean =>
  /^0x[0-9a-fA-F]{64}$/.test(value);
export const same = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();
export const units = (value: string): boolean =>
  /^(?:0|[1-9][0-9]{0,77})$/.test(value);

const base58 = "[1-9A-HJ-NP-Za-km-z]";
export function sourceAccount(
  family: SourceFamily,
  value: string,
  contract = false,
): boolean {
  switch (family) {
    case "evm":
      return address(value);
    case "solana":
      return new RegExp("^" + base58 + "{32,44}$").test(value);
    case "sui":
      return /^0x[0-9a-f]{64}$/i.test(value);
    case "stellar":
      return (contract ? /^C[A-Z2-7]{55}$/ : /^G[A-Z2-7]{55}$/).test(value);
  }
}
export function sourceTransaction(
  family: SourceFamily,
  value: string,
): boolean {
  switch (family) {
    case "evm":
      return txHash(value);
    case "solana":
      return new RegExp("^" + base58 + "{64,88}$").test(value);
    case "sui":
      return new RegExp("^" + base58 + "{32,44}$").test(value);
    case "stellar":
      return /^[0-9a-f]{64}$/i.test(value);
  }
}
export const sameSource = (
  family: SourceFamily,
  a: string,
  b: string,
): boolean => (family === "evm" ? same(a, b) : a === b);
