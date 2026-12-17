import { parseArgs } from "node:util";
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  isAbsolute,
} from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  readFile,
  readdir,
  open,
  realpath,
  mkdtemp,
  rename,
  rm,
  copyFile,
  chmod,
} from "node:fs/promises";
import { pathToFileURL } from "node:url";

const manifestName = "SHA256SUMS";
const metadataName = "snapshot.json";
const names = ["orders.json", "federation.json", "maker-state.json"];
const deploymentId = /^sha256:[a-f0-9]{64}$/i;
const approvedName = new Set([...names, metadataName, manifestName]);

async function regular(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1)
    throw new Error("Expected a single regular state file");
  return info;
}

export async function checksum(file) {
  await regular(file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function synced(file, body) {
  const handle = await open(file, body === undefined ? "r" : "wx", 0o600);
  try {
    if (body !== undefined) await handle.writeFile(body);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function verifySnapshot(dir) {
  if (!(await lstat(dir)).isDirectory())
    throw new Error("Invalid snapshot directory");
  const files = await readdir(dir);
  if (
    files.length !== approvedName.size ||
    files.some((file) => !approvedName.has(file))
  )
    throw new Error("Snapshot file inventory mismatch");
  const manifest = join(dir, manifestName);
  if ((await regular(manifest)).size > 1024)
    throw new Error("Invalid checksum manifest");
  const manifestSha256 = await checksum(manifest);
  const lines = (await readFile(manifest, "utf8")).trimEnd().split("\n");
  if (lines.length !== names.length + 1)
    throw new Error("Invalid checksum manifest");
  const entries = new Map();
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([a-z0-9.-]+)$/.exec(line);
    if (
      !match ||
      !approvedName.has(match[2]) ||
      match[2] === manifestName ||
      entries.has(match[2])
    )
      throw new Error("Invalid checksum manifest");
    entries.set(match[2], match[1]);
  }
  for (const [file, expected] of entries)
    if ((await checksum(join(dir, file))) !== expected)
      throw new Error("SHA-256 mismatch");
  const metadataPath = join(dir, metadataName);
  if ((await regular(metadataPath)).size > 1024)
    throw new Error("Invalid snapshot metadata");
  const meta = JSON.parse(await readFile(metadataPath, "utf8"));
  if (
    meta?.schemaVersion !== 1 ||
    !Number.isSafeInteger(meta.createdAt) ||
    meta.createdAt <= 0 ||
    typeof meta.deploymentFingerprint !== "string" ||
    !deploymentId.test(meta.deploymentFingerprint)
  )
    throw new Error("Invalid snapshot metadata");
  return {
    schemaVersion: 1,
    createdAt: meta.createdAt,
    deploymentFingerprint: meta.deploymentFingerprint,
    manifestSha256,
  };
}

function beneath(parent, child) {
  const rel = relative(parent, child);
  return (
    rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel))
  );
}

async function backup(options) {
  const source = [options.orders, options.federation, options.maker];
  if (source.some((file) => !file) || !options.destination)
    throw new Error(
      "Specify --orders, --federation, --maker and --destination",
    );
  for (const file of source) await regular(file);
  const paths = await Promise.all(source.map((file) => realpath(file)));
  if (new Set(paths).size !== names.length)
    throw new Error("State paths must be distinct");
  // Copy only explicitly selected service state. The caller quiesces writers
  // for a coordinated snapshot. A second digest pass detects incidental writes.
  if (options["dry-run"] === true)
    return "Dry run: three state sources validated";
  const root = await realpath(options.destination);
  if (paths.some((file) => beneath(root, file) || beneath(dirname(file), root)))
    throw new Error("Backup destination must be separate from service state");
  if (
    options["status-file"] &&
    basename(options["status-file"]) !== "backup-status.json"
  )
    throw new Error("Backup status filename must be backup-status.json");
  const statusDir = options["status-file"]
    ? await realpath(dirname(resolve(options["status-file"])))
    : null;
  if (
    statusDir !== null &&
    paths.some((file) => beneath(dirname(file), statusDir))
  )
    throw new Error(
      "Backup status directory must be separate from service state",
    );
  const pending = await mkdtemp(join(root, ".snapshot-"));
  const published = join(root, `snapshot-${Date.now()}-${randomUUID()}`);
  const createdAt = Math.floor(Date.now() / 1000);
  try {
    const before = await Promise.all(paths.map(checksum));
    for (const [index, name] of names.entries()) {
      const target = join(pending, name);
      await copyFile(paths[index], target);
      await chmod(target, 0o600);
      await synced(target);
    }
    const after = await Promise.all(paths.map(checksum));
    if (before.some((hash, index) => hash !== after[index]))
      throw new Error("State changed during snapshot");
    const makerState = JSON.parse(
      await readFile(join(pending, "maker-state.json"), "utf8"),
    );
    const deploymentFingerprint = makerState?.deployment?.configFingerprint;
    if (
      typeof deploymentFingerprint !== "string" ||
      !deploymentId.test(deploymentFingerprint)
    )
      throw new Error("Maker state has no pinned deployment fingerprint");
    await synced(
      join(pending, metadataName),
      JSON.stringify({ schemaVersion: 1, createdAt, deploymentFingerprint }) +
        "\n",
    );
    const entries = await Promise.all(
      [...names, metadataName].map(
        async (name, index) =>
          `${before[index] ?? (await checksum(join(pending, name)))}  ${name}`,
      ),
    );
    await synced(join(pending, manifestName), entries.join("\n") + "\n");
    const stamp = await verifySnapshot(pending);
    await synced(pending);
    await rename(pending, published);
    await synced(root);
    if (statusDir !== null) {
      const tempStatus = await mkdtemp(join(statusDir, ".status-"));
      try {
        const staged = join(tempStatus, "backup-status.json");
        await synced(staged, JSON.stringify(stamp) + "\n");
        await rename(staged, join(statusDir, "backup-status.json"));
        await synced(statusDir);
      } finally {
        await rm(tempStatus, { recursive: true, force: true });
      }
    }
  } finally {
    await rm(pending, { recursive: true, force: true });
  }
  if (options.restic === true) {
    // Restic inherits the operator's credential environment. Suppress its
    // output because backend URLs, paths or credential errors may be present.
    const result = spawnSync("restic", ["backup", "--", published], {
      stdio: "ignore",
    });
    if (result.status !== 0)
      throw new Error("Restic push failed; local snapshot retained");
  }
  return published;
}

async function restore(snapshot) {
  const dir = await mkdtemp(join(tmpdir(), "qb-restore-"));
  try {
    const expected = await verifySnapshot(snapshot);
    for (const file of approvedName) {
      await copyFile(join(snapshot, file), join(dir, file));
      await chmod(join(dir, file), 0o600);
    }
    const actual = await verifySnapshot(dir);
    if (actual.manifestSha256 !== expected.manifestSha256)
      throw new Error("SHA-256 mismatch");
    return "Isolated restore verified";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode === "restore" && args.length === 1)
      console.log(await restore(args[0]));
    else if (mode === "backup") {
      const { values } = parseArgs({
        args,
        options: {
          orders: { type: "string" },
          federation: { type: "string" },
          maker: { type: "string" },
          destination: { type: "string" },
          "status-file": { type: "string" },
          "dry-run": { type: "boolean" },
          restic: { type: "boolean" },
        },
      });
      console.log(await backup(values));
    } else throw new Error("Invalid snapshot command");
  } catch (error) {
    const known = typeof error?.code !== "string" && error instanceof Error;
    console.error(
      known && !/JSON|Unexpected|Unknown/.test(error.message)
        ? error.message
        : "Snapshot operation failed",
    );
    process.exitCode = 1;
  }
}
