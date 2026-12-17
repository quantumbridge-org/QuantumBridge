import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { freshEvidence, privateHealth } from "./evidence.mjs";
import { verifySnapshot } from "./snapshot.mjs";

const suites = [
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
];
const configPaths = [
  "config/protocol-v2.json",
  "config/protocol-v2-vectors.json",
  "config/hyperion-targets.json",
  "config/finality-policy.mjs",
  "packages/gateway/config/chainRegistry.json",
];
const git = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const assert = (pass, message) => {
  if (!pass) throw new Error(message);
};

async function readEvidence(file) {
  const info = await lstat(file);
  assert(
    info.isFile() && info.size <= 128 * 1024,
    "Invalid operator evidence file",
  );
  return JSON.parse(await readFile(file, "utf8"));
}

try {
  const { values } = parseArgs({
    options: {
      repo: { type: "string", default: "." },
      evidence: { type: "string" },
      checks: { type: "string" },
      snapshot: { type: "string" },
      digest: { type: "string" },
      "max-backup-age": { type: "string", default: "86400" },
      "maker-url": { type: "string" },
    },
  });
  assert(
    values.evidence &&
      values.checks &&
      values.snapshot &&
      /^sha256:[a-f0-9]{64}$/.test(values.digest ?? ""),
    "Require evidence, checks, snapshot and an approved OCI digest",
  );
  assert(
    /^[1-9][0-9]{0,5}$/.test(values["max-backup-age"]),
    "Invalid backup age limit",
  );
  const repo = git(["rev-parse", "--show-toplevel"], values.repo);
  const cleanliness = () =>
    git(["status", "--porcelain=v1", "--untracked-files=all"], repo);
  assert(cleanliness() === "", "Git tree is dirty");
  const commit = git(["rev-parse", "HEAD"], repo);
  const hash = createHash("sha256");
  for (const path of configPaths) {
    const bytes = await readFile(join(repo, path));
    hash.update(path + "\0" + bytes.length + "\0").update(bytes);
  }
  const configSha256 = hash.digest("hex");
  const checks = await readEvidence(values.checks);
  assert(
    checks?.schemaVersion === 1 &&
      checks.commit === commit &&
      checks.configSha256 === configSha256 &&
      checks.artifactDigest === values.digest,
    "Commit, config or approved artifact digest mismatch",
  );
  assert(
    suites.every((suite) => checks.passed?.[suite] === true),
    "A required test or security check did not pass",
  );

  const snapshot = await verifySnapshot(values.snapshot);
  assert(
    checks.restoredManifestSha256 === snapshot.manifestSha256,
    "Restore proof does not match this snapshot",
  );
  const evidence = await readEvidence(values.evidence);
  const maker = await privateHealth(
    values["maker-url"] ?? process.env.QB_MAKER_URL,
  );
  const now = Math.floor(Date.now() / 1000);
  const backupAge = now - snapshot.createdAt;
  assert(
    backupAge >= 0 && backupAge <= Number(values["max-backup-age"]),
    "Backup is stale or future-dated",
  );
  assert(
    snapshot.deploymentFingerprint === maker.deploymentFingerprint,
    "Backup deployment does not match the maker",
  );
  assert(
    maker.draining === true && maker.tickRunning === false,
    "Maker is not in quiescent Drain Mode",
  );
  const lastTick = Date.parse(maker.lastTickCompletedAt);
  assert(
    Number.isFinite(lastTick) &&
      lastTick <= (now + 1) * 1000 &&
      now - Math.floor(lastTick / 1000) <= 120,
    "Maker has no fresh completed tick",
  );
  assert(
    freshEvidence(evidence, now, maker.deploymentFingerprint),
    "Missing, stale or mismatched settlement evidence",
  );
  assert(
    evidence.newSwapsEnabled === false,
    "New swaps are still enabled or unobserved",
  );
  assert(
    evidence.activeSwaps === 0 &&
      evidence.pendingTransactions === 0 &&
      evidence.unknownTransactions === 0 &&
      evidence.secretExposurePending === 0,
    "Active swaps or unresolved critical transactions remain",
  );
  assert(
    maker.strandedCredits === 0,
    "Stranded maker credits remain unresolved",
  );
  assert(
    cleanliness() === "" && git(["rev-parse", "HEAD"], repo) === commit,
    "Git changed during release checks",
  );
  console.log("Release gate passed");
} catch (error) {
  // Failures from external tools and invalid files may include private paths.
  const known =
    error instanceof Error && error.constructor === Error && !error.code;
  console.error(
    known ? error.message : "Release evidence could not be validated",
  );
  process.exitCode = 1;
}
