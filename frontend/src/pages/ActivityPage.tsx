import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { Journey } from "../../../packages/gateway/storage/journeyStore.ts";
import { browserJourneyStore, swapHistory, type GatewayRuntime } from "@/lib/gateway";
import { journeyLabel } from "./JourneyPage";

export function ActivityPage({ runtime }: { runtime?: GatewayRuntime | undefined }) {
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const history = swapHistory();
  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => (runtime?.store ?? browserJourneyStore()).list())
      .then((entries) => {
        if (active) setJourneys(entries);
      })
      .catch(() => {
        if (active) setHistoryUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, [runtime]);
  return (
    <section className="page-enter mx-auto max-w-xl space-y-4 py-8">
      <h1 className="text-3xl font-bold tracking-tight">Activity</h1>
      {historyUnavailable ? <p role="alert">Journey history is unavailable.</p> : null}
      {journeys.length === 0 && history.length === 0 ? <p>No local activity yet.</p> : null}
      {journeys.map((entry) => (
        <article key={entry.id} className="rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">{entry.route.hubAsset} to QRL via Sepolia</h2>
          <p className="text-sm">{journeyLabel(entry.phase)}</p>
          <Link className="text-primary underline" to={`/journey/${entry.id}`}>
            Resume
          </Link>
          {entry.phase === "deferred-credit" &&
          entry.swapHashlock &&
          /^0x[0-9a-f]{64}$/i.test(entry.swapHashlock) ? (
            <Link
              className="ml-3 text-primary underline"
              to={`/swap/${entry.swapHashlock}#withdraw-credit`}
            >
              Withdraw Credit
            </Link>
          ) : null}
        </article>
      ))}
      {history.map((entry) => (
        <article key={entry.hashlock} className="rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">{entry.asset} and QRL swap</h2>
          <p className="break-all font-mono text-xs text-muted-foreground">{entry.hashlock}</p>
          <p className="text-sm">
            {entry.state === "deferred-credit"
              ? "Deferred Credit - Ready to Withdraw"
              : entry.state === "completed"
                ? "Finalized payout received"
                : entry.state === "refund-ready"
                  ? "Timelock expired"
                  : entry.state === "refunded"
                    ? "Refunded"
                    : "In progress"}
          </p>
          <Link className="text-primary underline" to={`/swap/${entry.hashlock}`}>
            Resume
          </Link>
          {entry.state === "deferred-credit" ? (
            <Link
              className="ml-3 text-primary underline"
              to={`/swap/${entry.hashlock}#withdraw-credit`}
            >
              Withdraw Credit
            </Link>
          ) : null}
          {entry.state === "refund-ready" ? (
            <Link className="ml-3 text-primary underline" to={`/swap/${entry.hashlock}#refund`}>
              Refund
            </Link>
          ) : null}
        </article>
      ))}
    </section>
  );
}
