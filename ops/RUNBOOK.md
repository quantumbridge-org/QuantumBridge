# QuantumBridge operations

## Deployment template

Use the [Compose template](compose.gateway.yaml) from a remote testnet host. Pin
all service image references by digest. Serve the verified frontend build from
Caddy. Keep telemetry, Prometheus and Alertmanager on the private observation
network. Grafana is available on host loopback for authenticated access.
Configure and test an operator-owned Alertmanager receiver before relying on
notifications. The bundled receiver leaves alerts visible in Alertmanager.

Supply separate approved testnet origins for the public browser RPC proxy and
the maker RPC. Apply method and rate limits on the public RPC origins, which
must support the browser's approved reads and estimation. Trust flags for the
maker's claim RPC may be enabled only on an operator-controlled endpoint.
Provision maker credentials through mounted files. Keep the secrets directory,
local state, snapshots and operator evidence outside the checkout.

The exporter scrapes Orderbook `/api/health` and `/api/status` on 8091 and
Marketmaker `/health` on 8092. Give it an aggregate-only input directory
readable by container UID 1000. The health endpoints expose service health,
admission, stranded credits and some request-mode counters. The other series
need the independent observation below. Missing or stale series emit `NaN`.
Admission emits 0 when readiness or fresh evidence is missing.

## Settlement evidence

Publish `settlement.json` atomically from a trusted private reconciler. The
reconciler compares RPC identity and canonical finalized checkpoints, matches
attempted transactions to on-chain outcomes, and values inventory from the
maker's balances and inventory ledger. Before a release, independently cross-check
these aggregates against chain and durable local state. Zero means a completed
reconciliation with none outstanding. Leave uncertain values absent or count
them as unknown.

| Field | Contract |
|---|---|
| `schemaVersion`, `observedAt`, `deploymentFingerprint` | Version 1, Unix seconds (maximum age 120 s), and the exact maker health fingerprint `sha256:…`. |
| `activeSwaps`, `pendingTransactions`, `unknownTransactions`, `secretExposurePending` | Nonnegative integer aggregates. Include incomplete submissions and paid claims whose final outcome is still unknown. |
| `newSwapsEnabled` | Boolean from admission readiness including chain finality and drain status. |
| `minClaimMarginS`, `priceAgeS`, `recoveryFailures` | Signed minimum claim margin in seconds, nonnegative price age in seconds, cumulative recovery failures. |
| `chains.eth`, `chains.qrl` | Fields `rpcUp`, `finalityAgeS`, `finalityConflicts` (cumulative), `gasReserveOk`. |
| `inventory.ETH`, `inventory.USDC`, `inventory.tUSDT`, `inventory.QRL` | Fields `available`, `reserved` in asset base units. For the ETH-leg pair keys, `feesQrlWei` is cumulative accrued fees in QRL wei. |

Emit JSON numbers for aggregate values and booleans for flags. Prometheus uses
floating-point samples; authoritative accounting stays in the maker ledger.
Never include wallet addresses, capabilities, preimages, raw errors, endpoints
or order identifiers in these observation files.

## Drain Mode and upgrade

1. Set `QB_DRAIN=true` and bring up the reviewed remote maker configuration in
   Drain Mode. Keep both networks reachable. Wait for the current tick and
   settlement to finish. Reconcile unresolved transactions, active swaps,
   exposed secrets and maker credits. Keep the platform drained through cutover.
2. Quiesce state writers while taking a coordinated backup. Run `backup.sh`
   against exactly the three service state files. Run `restore-test.sh` on the
   printed snapshot directory. Restore testing copies into a private temporary
   directory and checks both copies. Restart the current version in Drain Mode
   if needed to obtain fresh health and settlement evidence.
3. Record CI results for the candidate commit. Verify the candidate image's
   digest and provenance through the registry release workflow. Create a
   private checks JSON with `schemaVersion: 1`, full `commit`, `configSha256`,
   `artifactDigest`, `restoredManifestSha256`, and a `passed` map. Set the
   following flags only after verifying their successful runs for this commit:
   `root`, `gateway`, `ops`, `frontend`, `server`, `marketmaker`, `osv`,
   `sbom`, `licenses` and `gitleaks`. The restore proof is the SHA-256 of the
   verified snapshot's `SHA256SUMS`. The config digest recipe is below.
4. Run the release gate from a clean checkout, with operator evidence stored
   elsewhere. Treat any nonzero exit as a stop. Once the candidate is running,
   verify its identity and readiness before enabling admission.

```sh
ops/scripts/release-gate.sh --repo . --maker-url "$MAKER_HEALTH_ORIGIN" \
  --evidence "$SETTLEMENT_EVIDENCE" --checks "$VERIFIED_CHECKS" \
  --snapshot "$SNAPSHOT" --digest "$APPROVED_DIGEST"
```

The gate compares operator-supplied verified evidence. It does not generate
CI attestations or contact a container registry. For the exact config digest:

```sh
node --input-type=module - <<'JS'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const files = [
  "config/protocol-v2.json",
  "config/protocol-v2-vectors.json",
  "config/hyperion-targets.json",
  "config/finality-policy.mjs",
  "packages/gateway/config/chainRegistry.json",
];
const hash = createHash("sha256");
for (const path of files) {
  const bytes = readFileSync(path);
  hash.update(path + "\0" + bytes.length + "\0").update(bytes);
}
process.stdout.write(hash.digest("hex") + "\n");
JS
```

## Stalled finality and secret exposure

- Stop new admission. Compare chain identity, finalized heights and canonical
  block hashes on independent approved testnet endpoints. Keep refund and
  public-secret settlement available. Reopen only after checkpoints advance
  normally and conflict investigation is resolved.
- For an exposure marker without a finalized result, assume the secret may be
  public. Inspect both escrows, the attempt's transaction evidence, and the
  available timelock margin on trusted RPC. Keep state and admission paused.
  Use existing settlement or refund paths according to authenticated chain state.
  Keep the secret out of diagnostics and incident messaging.
- For a stranded credit, verify the credit against the approved HTLC, asset
  and intended owner. Use the existing credit-withdrawal workflow with the
  credited wallet. Recheck payout and remaining credit on-chain before closing
  the incident.

## Backup and restore

```sh
ops/scripts/backup.sh --orders "$ORDERS_STATE" --federation "$FEDERATION_STATE" \
  --maker "$MAKER_STATE" --destination "$BACKUP_DIR" \
  --status-file "$METRICS_INPUT_DIR/backup-status.json" --dry-run
ops/scripts/restore-test.sh "$SNAPSHOT"
```

Use existing directories owned by the operator. Remove `--dry-run` for a real
capture. The snapshot is published atomically after before-and-after source
checks and per-file checksums. The release gate checks that its pinned maker
deployment matches live health. Quiescing remains necessary to guarantee
cross-service consistency. `--restic` is an explicit offsite push to an
already configured encrypted repository. Dry-run never invokes Restic.

Snapshots contain recovery material. Store them in private encrypted storage and
keep the published checksum digest in separately trusted release evidence.
To restore service, keep writers stopped, verify the snapshot in isolation,
preserve the current state, and restore `orders.json`, `federation.json` and
`maker-state.json` to their original paths and owners. Leave lease files under
the service's existing recovery procedure. Restart in Drain Mode and reconcile
against the original deployed contracts before accepting new swaps.

## Pull request CI

Set repository variables `QB_TOOLCHAIN_URL` and `QB_TOOLCHAIN_SHA256` to a
reviewed public Linux x86-64 test bundle and its SHA-256. The bundle contains
`bin/hypc-evm`, `bin/hypc-qrl`, `bin/hyptest`, `bin/anvil` and
`lib/libqrvmone.so.0.11.0` with any required shared libraries. The contract
suite checks compiler metadata and runs the local semantic tests. The workflow
fails that job when the pinned bundle is unavailable. The scanner job runs
OSV-Scanner, Syft, Grant and Gitleaks with pinned binary digests.
