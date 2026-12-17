import { finalityBudgetFor } from "../../config/finality-policy.mjs";
import {
  matchesQrlNetwork,
  rc1QrlChainId,
} from "../../config/qrl-networks.mjs";
import { hasStringFields } from "./guards.js";
import { readFileSync } from "node:fs";
const config: unknown = JSON.parse(
  readFileSync(
    new URL("../../config/protocol-v2.json", import.meta.url),
    "utf8",
  ),
);

const keys = [
  "version",
  "networkName",
  "ethChainId",
  "qrlChainId",
  "qrlGenesisHash",
  "htlcInterface",
  "ethHtlc",
  "qrlHtlc",
] as const;
if (
  !hasStringFields(config, keys) ||
  Object.keys(config).length !== keys.length
) {
  throw new Error("Invalid portable V2 deployment configuration");
}
export const protocolV2Config = config;

/** HTLC contract interface this build is written against. HTLCv3 adds the
 *  payout credit ledger (withdraw, withdrawAll, pushCredit, creditOf,
 *  deliveryGasPolicy), and a failed delivery leaves the amount as a credit
 *  while the claim stands. A client compiled for v3 refuses a v2 profile,
 *  because portable wire V2 signs both HTLC addresses into every order and
 *  the settlement gas rule differs. */
export const HTLC_INTERFACE = "v3";
if (
  protocolV2Config.version !== "2" ||
  protocolV2Config.ethChainId !== "11155111" ||
  !matchesQrlNetwork(
    protocolV2Config.qrlChainId,
    protocolV2Config.qrlGenesisHash,
  )
)
  throw new Error("Portable V2 deployment network mismatch");

if (protocolV2Config.htlcInterface !== HTLC_INTERFACE)
  throw new Error(
    `This build settles against HTLC interface ${HTLC_INTERFACE}; the deployment profile declares ${protocolV2Config.htlcInterface}`,
  );

if (
  (protocolV2Config.ethHtlc !== "" &&
    !/^0x[0-9a-fA-F]{40}$/.test(protocolV2Config.ethHtlc)) ||
  (protocolV2Config.qrlHtlc !== "" &&
    !/^Q[0-9a-fA-F]{128}$/.test(protocolV2Config.qrlHtlc))
)
  throw new Error("Invalid portable V2 HTLC address");

export const finalityBudget = finalityBudgetFor(protocolV2Config.qrlChainId);

export const defaultQrlRpc =
  protocolV2Config.qrlChainId === rc1QrlChainId
    ? "https://rc1-rpc.qrl.dev:8545"
    : "https://qrlwallet.com/api/qrl-rpc/testnet512";
