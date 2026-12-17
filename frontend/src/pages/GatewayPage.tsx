import { useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  sourceAccount,
  type HubAsset,
  type RouteQuote,
} from "../../../packages/gateway/adapters/routeAdapter.ts";
import { gatewayRegistry, type GatewayRuntime } from "@/lib/gateway";
import { Button } from "@/components/UI/Button";

export function GatewayPage({
  runtime,
  wallet,
}: {
  runtime?: GatewayRuntime | undefined;
  wallet: string | null;
}) {
  const registry = runtime?.registry ?? gatewayRegistry;
  const [source, setSource] = useState(registry.hubChainId);
  const [asset, setAsset] = useState<HubAsset>("ETH");
  const [token, setToken] = useState("");
  const [sourceAccountInput, setSourceAccountInput] = useState("");
  const [amount, setAmount] = useState("");
  const [route, setRoute] = useState<RouteQuote | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const direct = source === registry.hubChainId;
  const chain = registry.externalChains.find((item) => item.id === source);
  const family = chain?.family ?? "evm";
  const sourceWallet = family === "evm" ? (wallet ?? "") : sourceAccountInput.trim();
  const label = "block text-sm font-medium";
  const input = "mt-1 w-full rounded-md border border-border bg-background px-3 py-2";

  async function preview() {
    if (
      runtime === undefined ||
      wallet === null ||
      chain === undefined ||
      busy ||
      !sourceAccount(family, sourceWallet)
    )
      return;
    setBusy(true);
    setRoute(null);
    setMessage("");
    try {
      const [best] = await runtime.quote({
        sourceChain: source,
        sourceToken: token,
        sourceWallet,
        hubWallet: wallet,
        hubAsset: asset,
        amount,
      });
      setRoute(best ?? null);
      if (best === undefined) setMessage("No approved route is available for these terms.");
    } catch {
      setMessage("Route preview is unavailable. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function saveJourney() {
    if (runtime === undefined || route === null || busy) return;
    setBusy(true);
    try {
      const id = crypto.randomUUID();
      await runtime.coordinator.create(id, route);
      void navigate(`/journey/${id}`);
    } catch {
      setMessage("The route could not be saved. Refresh the estimate and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page-enter mx-auto max-w-xl space-y-5 py-8">
      <h1 className="text-3xl font-bold tracking-tight">Gateway</h1>
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <label className={label}>
          Source network
          <select
            className={input}
            value={source}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value;
              setSource(next);
              setToken(registry.externalChains.find((item) => item.id === next)?.tokens[0] ?? "");
              setRoute(null);
            }}
          >
            <option value={registry.hubChainId}>Ethereum (Sepolia)</option>
            {registry.externalRoutingEnabled &&
              registry.externalChains
                .filter((item) => item.available)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
          </select>
        </label>
        {!direct && chain ? (
          <label className={label}>
            Source asset
            <select
              className={input}
              value={token}
              disabled={busy}
              onChange={(event) => {
                setToken(event.target.value);
                setRoute(null);
              }}
            >
              {chain.tokens.map((value) => (
                <option key={value} value={value}>
                  {value === "native" ? "Native asset" : value}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {!direct && family !== "evm" ? (
          <label className={label}>
            Source wallet
            <input
              className={input}
              value={sourceAccountInput}
              disabled={busy}
              onChange={(event) => {
                setSourceAccountInput(event.target.value);
                setRoute(null);
              }}
            />
          </label>
        ) : null}
        <label className={label}>
          {direct ? "Source asset" : "Ethereum hub asset"}
          <select
            className={input}
            value={asset}
            disabled={busy}
            onChange={(event) => {
              setAsset(event.target.value === "USDC" ? "USDC" : "ETH");
              setRoute(null);
            }}
          >
            <option>ETH</option>
            <option>USDC</option>
          </select>
        </label>
        {direct ? (
          <>
            <p className="text-sm">Route preview: {asset} on Sepolia to QRL through QuantaSwap.</p>
            <dl className="space-y-1 text-sm text-muted-foreground">
              <div>
                <dt className="inline">External fee</dt>
                <dd className="inline"> · None</dd>
              </div>
              <div>
                <dt className="inline">QuantumBridge fee</dt>
                <dd className="inline"> · Included in maker terms when applicable</dd>
              </div>
              <div>
                <dt className="inline">Estimated gas</dt>
                <dd className="inline"> · Shown by your wallet</dd>
              </div>
            </dl>
            <Link className="font-medium text-primary underline" to={`/?asset=${asset}`}>
              View firm QRL offers
            </Link>
          </>
        ) : (
          <>
            <label className={label}>
              Source amount (base units)
              <input
                className={input}
                value={amount}
                disabled={busy}
                inputMode="numeric"
                onChange={(event) => {
                  setAmount(event.target.value);
                  setRoute(null);
                }}
              />
            </label>
            <Button
              disabled={busy || wallet === null || !/^[1-9][0-9]*$/.test(amount)}
              onClick={() => void preview()}
            >
              Estimate route
            </Button>
            {route ? (
              <div className="space-y-2 text-sm">
                <p>
                  Estimated external transfer via {route.bridge} to Sepolia, then QuantaSwap to QRL.
                </p>
                <p>
                  Estimated hub receipt: {route.estimatedOut} base units ({asset}); minimum{" "}
                  {route.minOut}.
                </p>
                <dl>
                  <div>
                    <dt className="inline">External fee</dt>
                    <dd className="inline">
                      {" "}
                      · {route.externalFee} {route.feeCurrency}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline">QuantumBridge fee</dt>
                    <dd className="inline">
                      {" "}
                      · {route.platformFee} {route.feeCurrency}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline">Estimated gas</dt>
                    <dd className="inline">
                      {" "}
                      · {route.estimatedGas} {route.feeCurrency}
                    </dd>
                  </div>
                </dl>
                <p>A firm QRL quote is requested after independent receipt verification.</p>
                <Button
                  disabled={busy || wallet !== route.hubWallet}
                  onClick={() => void saveJourney()}
                >
                  Review transfer
                </Button>
              </div>
            ) : null}
          </>
        )}
        {message ? (
          <p role="status" className="text-sm">
            {message}
          </p>
        ) : null}
      </div>
    </section>
  );
}
