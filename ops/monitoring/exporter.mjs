import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { metricFields, freshEvidence } from "../scripts/evidence.mjs";

const fields = [
  ["rpc_up", "gauge", "RPC identity probe succeeded"],
  ["finality_age_seconds", "gauge", "Age of the latest finalized block"],
  ["finality_conflicts_total", "counter", "Observed finality conflicts"],
  ["active_swaps", "gauge", "Swaps still requiring settlement"],
  [
    "pending_transactions",
    "gauge",
    "Critical transactions awaiting resolution",
  ],
  [
    "unknown_transactions",
    "gauge",
    "Critical transactions with unknown outcome",
  ],
  ["min_claim_margin_seconds", "gauge", "Lowest remaining claim margin"],
  ["stranded_credits", "gauge", "Deferred credits requiring operator recovery"],
  [
    "available_inventory",
    "gauge",
    "Available maker inventory in asset base units",
  ],
  [
    "reserved_inventory",
    "gauge",
    "Reserved maker inventory in asset base units",
  ],
  ["price_age_seconds", "gauge", "Age of the observed maker price"],
  [
    "fees_collected",
    "gauge",
    "Cumulative accrued platform fees in QRL wei by pair",
  ],
  ["backup_age_seconds", "gauge", "Age of the latest verified local snapshot"],
  ["recovery_failures_total", "counter", "Observed recovery failures"],
  ["new_swaps_enabled", "gauge", "Admission enabled and observed healthy"],
  [
    "gas_reserve_ok",
    "gauge",
    "Operating gas at or above the configured reserve",
  ],
  [
    "secret_exposure_pending",
    "gauge",
    "Open first-secret exposures requiring reconciliation",
  ],
  ["service_up", "gauge", "Latest health endpoint reports healthy"],
  [
    "telemetry_ready",
    "gauge",
    "Fresh aggregate settlement telemetry is available",
  ],
];
const object = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const metric = (value, signed = false) =>
  typeof value === "number" && Number.isFinite(value) && (signed || value >= 0)
    ? value
    : NaN;
const flag = (value) => (typeof value === "boolean" ? Number(value) : NaN);

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const parts = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 128 * 1024) throw new Error("Oversized JSON");
      parts.push(value);
    }
    return object(JSON.parse(Buffer.concat(parts).toString("utf8")));
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function scrape(url, fetcher) {
  try {
    const response = await fetcher(url, {
      signal: AbortSignal.timeout(2500),
      redirect: "error",
    });
    if (!response.ok && response.status !== 503) return {};
    return await boundedJson(response);
  } catch {
    return {};
  }
}

async function readSmallJson(file) {
  if (!file) return {};
  try {
    if ((await stat(file)).size > 128 * 1024) return {};
    return object(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return {};
  }
}

export function formatMetrics({
  book,
  status,
  maker,
  observation,
  backup,
  now,
}) {
  book = object(book);
  status = object(status);
  maker = object(maker);
  observation = object(observation);
  backup = object(backup);
  const evidence = freshEvidence(observation, now, maker.deploymentFingerprint)
    ? observation
    : {};
  const list = new Map(fields.map(([name]) => [name, []]));
  function add(name, value, label = "") {
    list.get(name).push(`qb_${name}${label} ${value}`);
  }
  for (const chain of metricFields.chains) {
    const chainData = object(object(evidence.chains)[chain]);
    const label = `{chain="${chain}"}`;
    add("rpc_up", flag(chainData.rpcUp), label);
    add("finality_age_seconds", metric(chainData.finalityAgeS), label);
    add("finality_conflicts_total", metric(chainData.finalityConflicts), label);
    add("gas_reserve_ok", flag(chainData.gasReserveOk), label);
  }
  for (const asset of metricFields.assets) {
    const stock = object(object(evidence.inventory)[asset]);
    const label = `{asset="${asset}"}`;
    add("available_inventory", metric(stock.available), label);
    add("reserved_inventory", metric(stock.reserved), label);
    if (asset !== "QRL") add("fees_collected", metric(stock.feesQrlWei), label);
  }
  const healthyBook =
    book.status === "ok" &&
    status.status === "ok" &&
    object(status.lease).ready === true;
  const healthyMaker = maker.status === "ok" && maker.ready === true;
  const observed = evidence === observation;
  add("service_up", Number(healthyBook), '{service="orderbook"}');
  add("service_up", Number(healthyMaker), '{service="marketmaker"}');
  add("telemetry_ready", Number(observed));
  add(
    "active_swaps",
    metric(evidence.activeSwaps ?? object(maker.requestMode).inFlight),
  );
  add("pending_transactions", metric(evidence.pendingTransactions));
  add("unknown_transactions", metric(evidence.unknownTransactions));
  add("min_claim_margin_seconds", metric(evidence.minClaimMarginS, true));
  add("stranded_credits", metric(maker.strandedCredits));
  add(
    "price_age_seconds",
    metric(evidence.priceAgeS ?? object(maker.requestMode).lastQuoteAgeS),
  );
  add(
    "backup_age_seconds",
    backup.schemaVersion === 1 &&
      Number.isSafeInteger(backup.createdAt) &&
      typeof backup.manifestSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(backup.manifestSha256)
      ? metric(now - backup.createdAt)
      : NaN,
  );
  add("recovery_failures_total", metric(evidence.recoveryFailures));
  add("secret_exposure_pending", metric(evidence.secretExposurePending));
  add(
    "new_swaps_enabled",
    Number(
      healthyBook &&
        healthyMaker &&
        maker.draining === false &&
        object(maker.quoteAdmission).state === "active" &&
        evidence.newSwapsEnabled === true,
    ),
  );
  return (
    fields
      .flatMap(([name, kind, help]) => [
        `# HELP qb_${name} ${help}`,
        `# TYPE qb_${name} ${kind}`,
        ...list.get(name),
      ])
      .join("\n") + "\n"
  );
}

export function createExporter({
  orderbook = "http://127.0.0.1:8091",
  maker = "http://127.0.0.1:8092",
  telemetryFile,
  backupStatusFile,
  fetcher = fetch,
  clock = () => Math.floor(Date.now() / 1000),
} = {}) {
  let snapshot;
  let sampledAt = -Infinity;
  let pending;
  function sample() {
    const nowMs = performance.now();
    if (snapshot !== undefined && nowMs - sampledAt < 5000)
      return Promise.resolve(snapshot);
    pending ??= Promise.all([
      scrape(new URL("/api/health", orderbook), fetcher),
      scrape(new URL("/api/status", orderbook), fetcher),
      scrape(new URL("/health", maker), fetcher),
      readSmallJson(telemetryFile),
      readSmallJson(backupStatusFile),
    ])
      .then(([book, status, makerHealth, observation, backup]) => {
        snapshot = formatMetrics({
          book,
          status,
          maker: makerHealth,
          observation,
          backup,
          now: clock(),
        });
        sampledAt = performance.now();
        return snapshot;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }
  return createServer(async (req, res) => {
    if (req.method !== "GET" || req.url !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await sample();
      res
        .writeHead(200, {
          "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
          "Cache-Control": "no-store",
        })
        .end(body);
    } catch {
      res.writeHead(503).end();
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  createExporter({
    orderbook: process.env.QB_ORDERBOOK_URL,
    maker: process.env.QB_MAKER_URL,
    telemetryFile: process.env.QB_TELEMETRY_FILE,
    backupStatusFile: process.env.QB_BACKUP_STATUS_FILE,
  })
    .listen(
      Number(process.env.QB_EXPORTER_PORT ?? 9469),
      process.env.QB_EXPORTER_HOST ?? "127.0.0.1",
    )
    .on("error", () => {
      console.error("Exporter could not start");
      process.exitCode = 1;
    });
}
