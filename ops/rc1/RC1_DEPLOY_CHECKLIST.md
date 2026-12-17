# QRL 2.0 RC1 deploy checklist

Run the broadcast steps only with explicit testnet authorization after the
read-only launch checks pass. Use WSL2 Ubuntu-24.04 as `quantumbridge`, the
pinned toolchain and disposable testnet identities. Keep the original
deployment accessible for active-swap recovery.

## Phase 6A compatibility probe

The [RC1 guide](https://test-zond.theqrl.org/release-candidate/get-started),
[explorer](https://explorer.qrl.dev/) and [faucet](https://testnet-faucet.zond.com/)
returned HTTP 200 on 2026-12-16. The
[official wallet configuration](https://github.com/theQRL/qrl-web3-wallet/blob/main/src/configuration/qrlBlockchainConfig.ts)
lists the public RPC at `https://rc1-rpc.qrl.dev:8545`.

| Parameter | Checked-in deployment | RC1 |
| --- | --- | --- |
| Chain ID | `3151910` in `config/protocol-v2.json` and `packages/gateway/config/chainRegistry.json` | `qrl_chainId` returned `0x7e7e` (32382). `eth_chainId` returned `-32601` (method unavailable). Sepolia stays at `11155111` |
| Genesis | `0xf0866f8b77f56b0cc5e179300fd361a97e066df706f131a57dbb062f6f8a05ad3ccb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10` | `0x880e3f8219e3973925460db9301c8a7c5a749ba112bf53d2cf147753d9a95aab5b9daea6da1e87e9d55ec622db2e98bf71b6728e1b8a65585d7a59b93785b1e7` |
| RPC | `frontend/src/config.ts` uses `/rpc/qrl`, with Vite upstream `https://qrlwallet.com/api/qrl-rpc/testnet`. The maker defaults `MM_QRL_RPC_URL` to `https://qrlwallet.com/api/qrl-rpc/testnet512` | Public metadata RPC works. Configure separate state-capable runtime endpoints |
| Explorer | ShorScan in `frontend/src/config.ts` | `https://explorer.qrl.dev` when the RC1 profile is selected |
| Addresses | QIP-55 `Q` followed by 128 hex digits. Protocol and Gateway profiles pin HTLCv3; maker supports `MM_QRL_HTLC` | RC1 RPC expected the `Q` prefix for a native call. Pin fresh addresses on both legs |
| Finality | Frontend and maker request `qrl_getBlockByNumber(["finalized",false])`, then use a canonical hash selector | Finalized metadata valid; block-by-number hash matched. `qrl_call` and `qrl_getCode` with `requireCanonical: true` failed `-32000`, `missing trie node ... state ... is not available` |

| Samples (+03:00) | Latest height / timestamp | Finalized height / timestamp | Gap |
| --- | --- | --- | --- |
| 12:15:57 | `0x19f1` / `0x6b2256c8` | `0x1880` / `0x6b22004c` | 369 blocks, 22,140 s |
| 12:18:17 | `0x19f3` / `0x6b225740` | `0x1880` / `0x6b22004c` | 371 blocks, 22,260 s |
| 13:27:17 | `0x1a38` / `0x6b22676c` | `0x1900` / `0x6b221e4c` | 312 blocks, 18,720 s |

The checkpoint advanced by 128 blocks between samples two and three. Its
age fell from 22,286 s to 18,746 s. The third sample still returned the
missing-trie error for the new finalized checkpoint. The current QRL gate
allows 1,200 s (`600 + 600`). Before funding, observe several checkpoint
advances and successful canonical state reads on the actual endpoints. If
healthy RC1 lag exceeds policy, review directional timelocks, maker windows
and server maximums together. Keep the maker drained until those gates pass.

## Phase 6B pruned RPC and timelocks

The RC1 deployment profile uses a 23,400-second QRL checkpoint age limit and
a 23,400-second finality budget. The legacy profile retains its original
limits. The two directional Phase 1 minima, measured from fill issuance, are:

| Initiator / responder | T1 | T2 |
| --- | ---: | ---: |
| Sepolia / QRL RC1 | 98,280 s | 49,140 s |
| QRL RC1 / Sepolia | 53,640 s | 26,820 s |

The RC1 environment template allows up to 100,800 s for T1 and 50,400 s
for T2. Review the negotiated deadlines against both chains before funding.

Run the read-only public capability probe from the repository root:

```bash
source ~/tools/qrl-toolchain/env.sh
taskset -c 0 node ops/rc1/probe-finality.mjs
```

On 2026-12-16 at 13:44:55 (+03:00), the historical `qrl_call` returned a
pruned-state error. The probe verified a successful receipt at `0x18fc`
under finalized block `0x1900` and a successful `latest` call. The age
was 19,806 s, and the head-to-finalized timestamp difference was 19,800 s.
This was a public receipt capability check. The current repository has no
RC1 HTLC deployment address or active RC1 escrow to verify end to end.

The fallback matches the receipt's Locked event to the pinned HTLC,
hashlock, parties, token, amount and timeout. It also requires a
canonical receipt containing the Claimed event for settled escrows and re-reads current escrow
state after canonical checks. A fresh hashlock may use a zeroed latest
slot for pre-funding, under a healthy canonical checkpoint. The HTLC never
deletes used slots. Prelocked orders with a separately assigned recipient
and refunded escrows still require historical state for a finalized read.
The public endpoint is not an operator-trusted private simulation endpoint.
Keep the launch gate closed until the funding, claim and fee accounting path
has passed end to end using verified testnet endpoints and trusted claim RPCs.

## 1. Prepare a private environment and verify the endpoints

Use a separate RC1 checkout under WSL ext4. Copy the template once, then
fill the file with distinct disposable deployer, maker and taker paths,
fresh absolute state paths and tested RPC URLs. Fund the agreed test amounts
and gas on both testnets. Keep signing files owner-readable only.

```bash
umask 077
private="$HOME/.config/quantumbridge-rc1"
install -d -m 700 "$private"
test ! -e "$private/runtime.env" && install -m 600 ops/rc1/.env.rc1.example "$private/runtime.env"
```

Run the following in each operator shell after filling the private copy.
Keep the rehearsal loopback-only. Maker and taker submission RPCs must be
operator-controlled, including for secret-bearing calls.

```bash
set -euo pipefail
umask 077
source ~/tools/qrl-toolchain/env.sh
private="$HOME/.config/quantumbridge-rc1"
set -a
source "$private/runtime.env"
set +a
test "$MM_DRAIN" = true
test "$PLATFORM_FEE_BPS" = 100
test "$MAYAN_REFERRER_BPS" = 0
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { checkFinalityHealth, finalityBudgetFor } from "./config/finality-policy.mjs";
import { matchesQrlNetwork, rc1QrlChainId } from "./config/qrl-networks.mjs";
const finalityBudget = finalityBudgetFor(rc1QrlChainId);
async function check(ns, name) {
  const url = process.env[name];
  assert.ok(url, name + " is required");
  async function rpc(suffix, params = []) {
    const method = ns + "_" + suffix;
    const response = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(12_000),
    }).catch(() => { throw new Error(name + " transport failed"); });
    assert.ok(response.ok, name + " HTTP " + response.status);
    const body = await response.json();
    assert.ok(!body.error, name + " " + method + " RPC " + body.error?.code);
    return body.result;
  }
  assert.equal(BigInt(await rpc("chainId")), ns === "qrl" ? BigInt(rc1QrlChainId) : 11155111n);
  if (ns === "qrl") assert.ok(matchesQrlNetwork(rc1QrlChainId, (await rpc("getBlockByNumber", ["0x0", false])).hash));
  const block = await rpc("getBlockByNumber", ["finalized", false]);
  const timestamp = Number(BigInt(block.timestamp));
  assert.ok(checkFinalityHealth(finalityBudget[ns], { timestamp }, Math.floor(Date.now() / 1000)),
    name + " finalized checkpoint is stale");
  const to = ns === "qrl" ? "Q" + "0".repeat(128) : "0x" + "0".repeat(40);
  assert.match(await rpc("call", [{ to, data: "0x" }, {
    blockHash: block.hash, requireCanonical: true,
  }]), /^0x(?:[0-9a-f]{2})*$/i);
  assert.equal((await rpc("getBlockByNumber", [block.number, false])).hash, block.hash);
  console.log(name + " canonical finalized state OK");
}
for (const name of ["QB_QRL_RPC", "MM_QRL_RPC_URL", "TAKER_QRL_RPC_URL"]) await check("qrl", name);
for (const name of ["QB_SEPOLIA_RPC", "QB_SEPOLIA_LOGS_RPC", "MM_ETH_RPC_URL", "TAKER_ETH_RPC_URL"]) await check("eth", name);
JS
```

## 2. Deploy and pin HTLCv3

Run each deployment once. After interruption, look up the recorded transaction
before retrying. Both scripts verify runtime against the pinned artifact.

```bash
test -r "$RC1_QRL_DEPLOYER_SEED_FILE"
test -r "$RC1_SEPOLIA_DEPLOYER_KEY_FILE"
node --input-type=module <<'JS' > "$private/qrl-profile.json"
import { rc1QrlChainId, rc1QrlGenesisHash } from "./config/qrl-networks.mjs";
console.log(JSON.stringify({ qrlChainId: rc1QrlChainId, qrlGenesisHash: rc1QrlGenesisHash }));
JS
taskset -c 0 npm run compile
HTLC_CONTRACT=HTLCv3 QRL_PROFILE_FILE="$private/qrl-profile.json" \
  QRL_RPC_URL="$MM_QRL_RPC_URL" taskset -c 0 npm run deploy:qrl -- \
  --seed-file "$RC1_QRL_DEPLOYER_SEED_FILE"
HTLC_CONTRACT=HTLCv3 ETH_RPC_URL="$MM_ETH_RPC_URL" \
  ETH_PRIVATE_KEY="$(< "$RC1_SEPOLIA_DEPLOYER_KEY_FILE")" \
  taskset -c 0 node scripts/deploy-eth.js
```

Save both public tx hashes and addresses in `runtime.env`. Require successful
receipts with the expected contract address and a canonical deployment block
at or below the finalized checkpoint on each chain before updating a profile.

```bash
set -a
source "$private/runtime.env"
set +a
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { getAddress } from "ethers";
import qip55 from "./scripts/qip55.js";
import { rc1QrlChainId, rc1QrlGenesisHash } from "./config/qrl-networks.mjs";
const env = process.env;
const eth = getAddress(env.RC1_SEPOLIA_HTLC);
const qrl = env.RC1_QRL_HTLC;
assert.notEqual(eth, "0x" + "0".repeat(40));
assert.ok(/^Q[0-9a-fA-F]{128}$/.test(qrl) && !/^Q0+$/.test(qrl) && qip55.isQip55QrlAddress(qrl));
for (const [ns, url, tx, address] of [
  ["qrl", env.MM_QRL_RPC_URL, env.RC1_QRL_DEPLOY_TX, qrl],
  ["eth", env.MM_ETH_RPC_URL, env.RC1_SEPOLIA_DEPLOY_TX, eth],
]) {
  assert.match(tx ?? "", ns === "qrl" ? /^0x[0-9a-f]{128}$/i : /^0x[0-9a-f]{64}$/i);
  async function rpc(suffix, params) {
    const result = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: ns + "_" + suffix, params }),
      signal: AbortSignal.timeout(12_000),
    }).then((response) => response.json()).catch(() => { throw new Error(ns + " RPC transport failed"); });
    assert.ok(!result.error && result.result, ns + " missing deployment proof");
    return result.result;
  }
  const receipt = await rpc("getTransactionReceipt", [tx]);
  assert.equal(BigInt(receipt.status), 1n);
  assert.equal(receipt.contractAddress.toLowerCase(), address.toLowerCase());
  const checkpoint = await rpc("getBlockByNumber", ["finalized", false]);
  const canonical = await rpc("getBlockByNumber", [receipt.blockNumber, false]);
  assert.ok(BigInt(receipt.blockNumber) <= BigInt(checkpoint.number));
  assert.equal(canonical.hash, receipt.blockHash);
  const code = await rpc("getCode", [address, { blockHash: checkpoint.hash, requireCanonical: true }]);
  assert.match(code, /^0x(?:[0-9a-f]{2})+$/i);
}
const paths = ["config/protocol-v2.json", "packages/gateway/config/chainRegistry.json"];
const [profile, registry] = paths.map((path) => JSON.parse(readFileSync(path, "utf8")));
assert.equal(profile.ethChainId, "11155111");
assert.equal(registry.hubChainId, profile.ethChainId);
assert.equal(registry.externalRoutingEnabled, false);
const network = { qrlChainId: rc1QrlChainId, qrlGenesisHash: rc1QrlGenesisHash };
Object.assign(profile, network, { networkName: "QRL 2.0 RC1", ethHtlc: eth, qrlHtlc: qrl });
Object.assign(registry, network, { htlc: { eth, qrl } });
for (const [path, object] of [[paths[0], profile], [paths[1], registry]])
  writeFileSync(path, JSON.stringify(object, null, 2) + "\n");
JS
taskset -c 0 npm --prefix server run build
node scripts/set-qrl-htlc.mjs --vectors
node scripts/set-qrl-htlc.mjs --check
taskset -c 0 npm --prefix marketmaker run build
taskset -c 0 npm --prefix frontend run build
git diff --check
```

Re-run all six suites for the deployment checkout. If deployment-bound
fixtures explicitly assert the legacy identity, update them to use the
intended test profile and preserve negative mismatch coverage.

## 3. Start the rehearsal and exercise both sides

Use three supervised shells in the RC1 checkout with the private
configuration exported. Inspect `http://127.0.0.1:8091/api/health` and
`http://127.0.0.1:8092/health`. Verify the RC1 profile and reads in the
browser at `http://localhost:5173`. Keep the Gateway external routes disabled.

```bash
# Shell 1
test -n "$ORDERBOOK_DATA"
taskset -c 0 npm --prefix server start
# Shell 2
test -n "$MM_STATE_FILE"
taskset -c 0 npm --prefix marketmaker start
# Shell 3
taskset -c 0 npm --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Choose an approved fixed `MM_MID_PRICE_MILLI` (test QRL per ETH × 1,000),
funded `MM_ETH_ORDER_WEI` and reviewed timelocks for both directions.
After the preflight and drain checks, stop the drained maker and start it
again with the same state file. Trust flags apply only to controlled
settlement RPCs whose access and logging were reviewed.

```bash
test -n "$MM_MID_PRICE_MILLI"
MM_DRAIN=false MM_ETH_TRUSTED_CLAIM_RPC=true MM_QRL_TRUSTED_CLAIM_RPC=true \
  MM_PRICE_FEED=off taskset -c 0 npm --prefix marketmaker start
```

With a separate disposable taker and state file, select a verified
`ORDER_ID` from each direction listed by the maker. Set `MAX_IN` and
`MIN_OUT` in whole units of the quoted assets. Complete one test before
funding the other, and record the order ID, hashlock and public receipts.

```bash
test -n "$TAKER_STATE_FILE"
taker() { taskset -c 0 node marketmaker/dist/taker-cli.js "$@"; }
taker list --json
taker quote "$ORDER_ID" --max-in "$MAX_IN" --min-out "$MIN_OUT" --json
taker take "$ORDER_ID" --max-in "$MAX_IN" --min-out "$MIN_OUT" --dry-run
taker take "$ORDER_ID" --max-in "$MAX_IN" --min-out "$MIN_OUT"
taker status --json
```

For a still-in-flight take, use `taker resume` with the same deployment and
state. Resolve any refund or deferred credit before further funding.

## 4. Verify both finalized escrows and fee accounting

For each direction, export its public `HASHLOCK` and `ORDER_ID`. Wait for the
maker's settlement tick and verify the one fee row against the independently
computed difference. With fixed pricing and the template's zero non-platform
spread, the maker pays 99% of the baseline on a QRL bid and receives 101%
on a QRL ask, accounting for outward wei rounding. The `asset` field names
the pair asset, while `qrlWei` is always denominated in QRL. The fee is
embedded in the quote and accrues to the maker. This step prints no preimages.

```bash
export HASHLOCK ORDER_ID
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getFinalizedSwapState, SwapStatus } from "./marketmaker/dist/htlc.js";
import { calculateExactQuote } from "./marketmaker/dist/pricingMath.js";
const env = process.env;
assert.match(env.HASHLOCK ?? "", /^0x[0-9a-f]{64}$/i);
const [{ state: eth }, { state: qrl }] = await Promise.all([
  getFinalizedSwapState({ ns: "eth", url: env.MM_ETH_RPC_URL, htlc: env.RC1_SEPOLIA_HTLC }, env.HASHLOCK),
  getFinalizedSwapState({ ns: "qrl", url: env.MM_QRL_RPC_URL, htlc: env.RC1_QRL_HTLC }, env.HASHLOCK),
]);
assert.equal(eth.status, SwapStatus.Claimed);
assert.equal(qrl.status, SwapStatus.Claimed);
const state = JSON.parse(readFileSync(env.MM_STATE_FILE, "utf8"));
const fees = (state.accruedFees ?? []).filter(({ swapId }) => swapId === env.ORDER_ID);
assert.equal(fees.length, 1);
const mid = { numerator: BigInt(env.MM_MID_PRICE_MILLI), denominator: 1000n };
const candidates = ["buy", "sell"].flatMap((side) => {
  const base = calculateExactQuote(mid, eth.amount, 18, 0n, side);
  const charged = calculateExactQuote(mid, eth.amount, 18, 100n, side);
  return charged === qrl.amount ? [side === "buy" ? base - charged : charged - base] : [];
});
assert.equal(candidates.length, 1);
assert.ok(candidates[0] > 0n);
assert.equal(fees[0].asset, "ETH");
assert.equal(BigInt(fees[0].qrlWei), candidates[0]);
console.log("Two canonical finalized escrows and one reconciled QRL fee");
JS
```

Return to Drain Mode. Verify both transaction queues are clear before
stopping the maker. Keep the private recovery state for unsettled swaps.

## 5. Fill approved public URLs

After the bid and ask pass and the approved testnet frontend serves this
profile, set and export `RC1_TESTNET_URL` and `RC1_REPOSITORY_URL`. Fill the
draft locally. Publication requires separate authorization.

```bash
export RC1_TESTNET_URL RC1_REPOSITORY_URL
node <<'JS'
const fs = require("node:fs");
const path = "docs/ECOSYSTEM_SUBMISSION.md";
const urls = [process.env.RC1_TESTNET_URL, process.env.RC1_REPOSITORY_URL].map((raw) => {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error("Use approved public HTTPS URLs");
  return url.href;
});
const text = fs.readFileSync(path, "utf8");
fs.writeFileSync(path, text.replaceAll("[TESTNET URL]", urls[0]).replaceAll("[REPOSITORY URL]", urls[1]));
JS
git diff --check
```
