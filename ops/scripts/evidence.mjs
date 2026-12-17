export const metricFields = {
  chains: ["eth", "qrl"],
  assets: ["ETH", "USDC", "tUSDT", "QRL"],
};

export function freshEvidence(data, now, deploymentFingerprint, maxAge = 120) {
  return (
    data?.schemaVersion === 1 &&
    Number.isSafeInteger(data.observedAt) &&
    data.observedAt <= now &&
    now - data.observedAt <= maxAge &&
    typeof deploymentFingerprint === "string" &&
    /^sha256:[a-f0-9]{64}$/i.test(deploymentFingerprint) &&
    data.deploymentFingerprint === deploymentFingerprint
  );
}

export async function privateHealth(origin) {
  const url = new URL(origin ?? "http://127.0.0.1:8092");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Invalid maker health origin");
  const response = await fetch(new URL("/health", url), {
    signal: AbortSignal.timeout(3000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Maker health is unavailable or degraded");
  const status = await response.json();
  if (status?.status !== "ok" || status.ready !== true)
    throw new Error("Maker is not ready");
  return status;
}
