import {
  address,
  same,
  txHash,
  sourceTransaction,
  units,
  type RouteQuote,
} from "../adapters/routeAdapter.ts";

export type RpcRead = (method: string, params: unknown[]) => Promise<unknown>;
const transferTopic =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const hex = (value: unknown): bigint | null =>
  typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)
    ? BigInt(value)
    : null;

export interface ReceiptProof {
  sourceTx: string;
  hubTx: string;
  received: string;
}

/** A bridge-specific verifier links the finalized delivery transaction to
 * the source transaction and app operation using independent chain evidence.
 * An aggregator status response cannot provide this proof. */
export type VerifyBridgeLink = (
  route: RouteQuote,
  proof: ReceiptProof,
  operationId: string,
) => Promise<boolean>;

export async function verifySettlement(args: {
  route: RouteQuote;
  proof: ReceiptProof;
  operationId: string;
  readHub: RpcRead;
  hubGenesisHash: string;
  verifyBridgeLink: VerifyBridgeLink;
}): Promise<boolean> {
  const { route, proof, operationId, readHub, verifyBridgeLink } = args;
  if (
    !sourceTransaction(route.sourceFamily ?? "evm", proof.sourceTx) ||
    !txHash(proof.hubTx) ||
    !address(route.hubWallet) ||
    !units(proof.received) ||
    !units(route.minOut) ||
    BigInt(proof.received) < BigInt(route.minOut) ||
    !/^[1-9][0-9]*$/.test(route.hubChain)
  )
    return false;
  const [chain, finalized, rawReceipt, genesis] = await Promise.all([
    readHub("eth_chainId", []),
    readHub("eth_getBlockByNumber", ["finalized", false]),
    readHub("eth_getTransactionReceipt", [proof.hubTx]),
    readHub("eth_getBlockByNumber", ["0x0", false]),
  ]);
  const genesisBlock = record(genesis);
  if (
    hex(chain) !== BigInt(route.hubChain) ||
    genesisBlock?.number !== "0x0" ||
    typeof genesisBlock.hash !== "string" ||
    !same(genesisBlock.hash, args.hubGenesisHash)
  )
    return false;
  const receipt = record(rawReceipt);
  const head = record(finalized);
  const block = hex(receipt?.blockNumber);
  const finalHeight = hex(head?.number);
  if (
    receipt === null ||
    receipt.status !== "0x1" ||
    block === null ||
    finalHeight === null ||
    block > finalHeight ||
    typeof receipt.blockHash !== "string" ||
    !txHash(receipt.blockHash) ||
    typeof receipt.transactionHash !== "string" ||
    !same(receipt.transactionHash, proof.hubTx)
  )
    return false;
  const canonical = record(
    await readHub("eth_getBlockByNumber", [receipt.blockNumber, false]),
  );
  if (
    typeof canonical?.hash !== "string" ||
    !same(canonical.hash, receipt.blockHash)
  )
    return false;
  let actual: bigint | null;
  if (route.hubToken === "native") {
    const tx = record(await readHub("eth_getTransactionByHash", [proof.hubTx]));
    // Direct native delivery only. Internal native transfers need an
    // independently verifiable trace reader before they can be supported.
    actual =
      typeof tx?.to === "string" &&
      same(tx.to, route.hubWallet) &&
      typeof tx.hash === "string" &&
      same(tx.hash, proof.hubTx) &&
      typeof tx.blockHash === "string" &&
      same(tx.blockHash, receipt.blockHash)
        ? hex(tx.value)
        : null;
  } else {
    if (!address(route.hubToken) || !Array.isArray(receipt.logs)) return false;
    const recipient =
      "0x" + route.hubWallet.slice(2).toLowerCase().padStart(64, "0");
    actual = 0n;
    for (const raw of receipt.logs as unknown[]) {
      const log = record(raw);
      if (
        typeof log?.address !== "string" ||
        !same(log.address, route.hubToken) ||
        !Array.isArray(log.topics) ||
        log.topics[0] !== transferTopic
      )
        continue;
      if (log.topics[1] === recipient) return false; // no outgoing transfer in a delivery receipt
      if (log.topics[2] !== recipient) continue;
      if (
        log.removed === true ||
        log.topics.length !== 3 ||
        typeof log.data !== "string" ||
        !/^0x[0-9a-f]{64}$/i.test(log.data)
      )
        return false;
      actual += BigInt(log.data);
    }
  }
  return (
    actual !== null &&
    actual > 0n &&
    actual === BigInt(proof.received) &&
    (await verifyBridgeLink(route, proof, operationId))
  );
}
