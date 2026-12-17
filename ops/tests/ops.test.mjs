import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  readdir,
  stat,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createExporter } from "../monitoring/exporter.mjs";
import { verifySnapshot } from "../scripts/snapshot.mjs";

const run = promisify(execFile);
const scripts = new URL("../scripts/", import.meta.url);
const clock = () => Math.floor(Date.now() / 1000);
const fingerprint = "sha256:" + "ab".repeat(32);
const artifact = "sha256:" + "02".repeat(32);
const tickAt = () => new Date().toISOString();
const digestPaths = [
  "config/protocol-v2.json",
  "config/protocol-v2-vectors.json",
  "config/hyperion-targets.json",
  "config/finality-policy.mjs",
  "packages/gateway/config/chainRegistry.json",
];

async function listen(t, server) {
  await new Promise((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  t.after(() => new Promise((done) => server.close(done)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "qb-ops-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const script = (name, args) =>
  run("bash", [new URL(name, scripts).pathname, ...args]);
const evidence = (patch = {}) => ({
  schemaVersion: 1,
  observedAt: clock(),
  deploymentFingerprint: fingerprint,
  activeSwaps: 0,
  pendingTransactions: 0,
  unknownTransactions: 0,
  secretExposurePending: 0,
  newSwapsEnabled: false,
  ...patch,
});

test("exporter scrapes allowlisted aggregates, strips injected values and uses NaN for unknown fields", async (t) => {
  const dir = await temp(t);
  const secret = "private-key-do-not-export";
  const address = "0x" + "11".repeat(20);
  const preimage = "0x" + "22".repeat(32);
  const backup = join(dir, "backup.json");
  const observation = join(dir, "observation.json");
  await writeFile(
    backup,
    JSON.stringify({
      schemaVersion: 1,
      createdAt: clock() - 20,
      manifestSha256: "ac".repeat(32),
    }),
  );
  await writeFile(
    observation,
    JSON.stringify(
      evidence({
        newSwapsEnabled: true,
        activeSwaps: 4,
        pendingTransactions: 2,
        unknownTransactions: 1,
        minClaimMarginS: -9,
        recoveryFailures: 2,
        secretExposurePending: 1,
        chains: {
          eth: {
            rpcUp: true,
            finalityAgeS: 12,
            finalityConflicts: 3,
            gasReserveOk: false,
            address,
          },
          qrl: { rpcUp: false, finalityAgeS: secret },
          [address]: { rpcUp: true },
        },
        inventory: {
          USDC: { available: 122, reserved: 15, feesQrlWei: 3, preimage },
          [secret]: {},
        },
      }),
    ),
  );
  const routes = [];
  const backend = await listen(
    t,
    createServer((req, res) => {
      routes.push(req.url);
      const rows = {
        "/api/health": { status: "ok", address },
        "/api/status": { status: "ok", lease: { ready: true, preimage } },
        "/health": {
          status: "ok",
          ready: true,
          draining: false,
          deploymentFingerprint: fingerprint,
          quoteAdmission: { state: "active" },
          strandedCredits: 7,
          requestMode: { lastQuoteAgeS: 5 },
          privateKey: secret,
        },
      };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(rows[req.url]));
    }),
  );
  const exporter = await listen(
    t,
    createExporter({
      orderbook: backend,
      maker: backend,
      telemetryFile: observation,
      backupStatusFile: backup,
      clock,
    }),
  );
  assert.equal((await fetch(exporter + "/health")).status, 404);
  const response = await fetch(exporter + "/metrics");
  assert.match(
    response.headers.get("content-type"),
    /^text\/plain; version=0\.0\.4/,
  );
  const body = await response.text();
  assert.deepEqual(routes.sort(), ["/api/health", "/api/status", "/health"]);
  for (const name of [
    "rpc_up",
    "finality_age_seconds",
    "finality_conflicts_total",
    "active_swaps",
    "pending_transactions",
    "unknown_transactions",
    "min_claim_margin_seconds",
    "stranded_credits",
    "available_inventory",
    "reserved_inventory",
    "price_age_seconds",
    "fees_collected",
    "backup_age_seconds",
    "recovery_failures_total",
    "new_swaps_enabled",
  ])
    assert.match(body, new RegExp(`^# TYPE qb_${name} (gauge|counter)$`, "m"));
  for (const line of [
    'qb_rpc_up{chain="eth"} 1',
    'qb_rpc_up{chain="qrl"} 0',
    'qb_finality_age_seconds{chain="qrl"} NaN',
    "qb_min_claim_margin_seconds -9",
    "qb_active_swaps 4",
    'qb_fees_collected{asset="USDC"} 3',
    "qb_new_swaps_enabled 1",
  ])
    assert.ok(body.includes(line));
  for (const forbidden of [
    address,
    secret,
    preimage,
    "privateKey",
    fingerprint,
  ])
    assert.ok(!body.includes(forbidden));
});

async function makeBackup(t) {
  const dir = await temp(t);
  const state = join(dir, "state");
  const out = join(dir, "out");
  await mkdir(state);
  await mkdir(out);
  const source = ["orderbook.json", "federation.jsonl", "state.json"].map(
    (file) => join(state, file),
  );
  await Promise.all(
    source.map((file, index) =>
      writeFile(
        file,
        JSON.stringify(
          index === 2
            ? { deployment: { configFingerprint: fingerprint } }
            : { mock: index },
        ),
      ),
    ),
  );
  const args = [
    "--orders",
    source[0],
    "--federation",
    source[1],
    "--maker",
    source[2],
    "--destination",
    out,
    "--status-file",
    join(out, "backup-status.json"),
  ];
  assert.match(
    (await script("backup.sh", [...args, "--dry-run", "--restic"])).stdout,
    /Dry run/,
  );
  assert.deepEqual(await readdir(out), []);
  const snapshot = (await script("backup.sh", args)).stdout.trim();
  return { dir, snapshot, out };
}

test("atomic snapshot restores in isolation and detects file corruption", async (t) => {
  const { snapshot, out } = await makeBackup(t);
  assert.equal((await stat(snapshot)).mode & 0o777, 0o700);
  assert.deepEqual(
    JSON.parse(await readFile(join(out, "backup-status.json"))),
    await verifySnapshot(snapshot),
  );
  assert.match(
    (await script("restore-test.sh", [snapshot])).stdout,
    /Isolated restore verified/,
  );
  await writeFile(join(snapshot, "orders.json"), "corrupted");
  await assert.rejects(
    script("restore-test.sh", [snapshot]),
    /SHA-256 mismatch/,
  );
});

test("release gate fails each independent safety condition and passes the complete gate", async (t) => {
  const { dir, snapshot } = await makeBackup(t);
  const repo = join(dir, "repo");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q");
  const config = createHash("sha256");
  for (const path of digestPaths) {
    await mkdir(resolve(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), "{}\n");
    config.update(path + "\0" + "3" + "\0").update("{}\n");
  }
  git("add", "-A");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  const flags = Object.fromEntries(
    [
      "root",
      "gateway",
      "ops",
      "frontend",
      "server",
      "marketmaker",
      "osv",
      "sbom",
      "licenses",
      "gitleaks",
    ].map((key) => [key, true]),
  );
  const checks = {
    schemaVersion: 1,
    commit: git("rev-parse", "HEAD"),
    configSha256: config.digest("hex"),
    artifactDigest: artifact,
    restoredManifestSha256: (await verifySnapshot(snapshot)).manifestSha256,
    passed: flags,
  };
  let status = {
    status: "ok",
    ready: true,
    draining: true,
    tickRunning: false,
    strandedCredits: 0,
    deploymentFingerprint: fingerprint,
    lastTickCompletedAt: tickAt(),
  };
  const maker = await listen(
    t,
    createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(status));
    }),
  );
  const evidencePath = join(dir, "evidence.json");
  const checksPath = join(dir, "checks.json");
  const args = [
    "--repo",
    repo,
    "--maker-url",
    maker,
    "--snapshot",
    snapshot,
    "--digest",
    artifact,
    "--checks",
    checksPath,
    "--evidence",
    evidencePath,
  ];
  const testGate = async (patch = {}, checksPatch = {}) => {
    await writeFile(evidencePath, JSON.stringify(evidence(patch)));
    await writeFile(checksPath, JSON.stringify({ ...checks, ...checksPatch }));
    return script("release-gate.sh", args);
  };
  assert.match((await testGate()).stdout, /Release gate passed/);
  for (const patch of [
    { activeSwaps: 1 },
    { pendingTransactions: 1 },
    { unknownTransactions: 1 },
    { unknownTransactions: undefined },
    { secretExposurePending: 1 },
  ])
    await assert.rejects(testGate(patch), /unresolved critical transactions/);
  await assert.rejects(testGate({ newSwapsEnabled: true }), /still enabled/);
  await assert.rejects(
    testGate({ observedAt: clock() - 121 }),
    /settlement evidence/,
  );
  await assert.rejects(
    testGate({ deploymentFingerprint: "sha256:" + "01".repeat(32) }),
    /settlement evidence/,
  );
  await assert.rejects(
    testGate({}, { artifactDigest: "sha256:" + "0".repeat(64) }),
    /digest mismatch/,
  );
  await assert.rejects(testGate({}, { commit: "wrong" }), /digest mismatch/);
  await assert.rejects(
    testGate({}, { configSha256: "wrong" }),
    /digest mismatch/,
  );
  await assert.rejects(
    testGate({}, { restoredManifestSha256: "wrong" }),
    /Restore proof/,
  );
  for (const suite of Object.keys(flags))
    await assert.rejects(
      testGate({}, { passed: { ...flags, [suite]: false } }),
      /required test or security/,
    );
  const healthy = { ...status };
  status = { ...healthy, draining: false };
  await assert.rejects(testGate(), /Drain Mode/);
  status = { ...healthy, tickRunning: true };
  await assert.rejects(testGate(), /Drain Mode/);
  status = {
    ...healthy,
    lastTickCompletedAt: tickAt().replace(/^\d{4}/, "2010"),
  };
  await assert.rejects(testGate(), /fresh completed tick/);
  status = { ...healthy, deploymentFingerprint: "sha256:" + "34".repeat(32) };
  await assert.rejects(testGate(), /Backup deployment/);
  status = { ...healthy, strandedCredits: 1 };
  await assert.rejects(testGate(), /Stranded maker credits/);
  status = healthy;
  await writeFile(join(repo, "dirty"), "");
  await assert.rejects(testGate(), /Git tree is dirty/);
  await rm(join(repo, "dirty"));

  const stampFile = join(snapshot, "snapshot.json");
  const stamp =
    JSON.stringify({
      schemaVersion: 1,
      createdAt: clock() - 90000,
      deploymentFingerprint: fingerprint,
    }) + "\n";
  const hash = createHash("sha256").update(stamp).digest("hex");
  await writeFile(stampFile, stamp);
  const manifestPath = join(snapshot, "SHA256SUMS");
  const manifest = await readFile(manifestPath, "utf8");
  await writeFile(
    manifestPath,
    manifest.replace(
      /^[a-f0-9]{64}  snapshot\.json$/m,
      hash + "  snapshot.json",
    ),
  );
  await assert.rejects(
    testGate(
      {},
      {
        restoredManifestSha256: (await verifySnapshot(snapshot)).manifestSha256,
      },
    ),
    /Backup is stale/,
  );
});
