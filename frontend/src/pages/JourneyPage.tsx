import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { Journey, JourneyPhase } from "../../../packages/gateway/storage/journeyStore.ts";
import { browserJourneyStore, type GatewayRuntime } from "@/lib/gateway";
import { Button } from "@/components/UI/Button";

const labels: Record<JourneyPhase, string> = {
  draft: "Ready for external transfer",
  "external-submitting": "Checking submitted transfer",
  "external-pending": "External transfer pending",
  partial: "External transfer partially completed",
  "verify-receipt": "Waiting for independent receipt verification",
  "awaiting-quote": "Hub receipt verified",
  "awaiting-approval": "Firm QRL quote ready",
  "swap-submitting": "Checking submitted QRL swap",
  htlc: "QuantaSwap HTLC in progress",
  "deferred-credit": "Deferred Credit - Ready to Withdraw",
  completed: "Finalized payout received",
  refunded: "Refunded",
};
export const journeyLabel = (phase: JourneyPhase): string => labels[phase];

export function JourneyPage({
  runtime,
  hubWallet,
  qrlWallet,
}: {
  runtime?: GatewayRuntime | undefined;
  hubWallet: string | null;
  qrlWallet: string | null;
}) {
  const { id } = useParams();
  const [journey, setJourney] = useState<Journey | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    if (id !== undefined)
      void Promise.resolve()
        .then(() => (runtime?.store ?? browserJourneyStore()).get(id))
        .then((entry) => {
          if (active) setJourney(entry);
        })
        .catch(() => {
          if (active) setMessage("The saved journey could not be read.");
        });
    return () => {
      active = false;
    };
  }, [id, runtime]);

  async function run(action: () => Promise<Journey>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      setJourney(await action());
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Journey operation failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page-enter mx-auto max-w-xl space-y-4 py-8">
      <h1 className="text-3xl font-bold tracking-tight">Journey</h1>
      {journey === null ? (
        <p>
          {message || "No saved journey selected."} <Link to="/activity">View activity</Link>
        </p>
      ) : (
        <div className="space-y-4 rounded-xl border border-border bg-card p-5">
          <p role="status" className="font-semibold">
            {journeyLabel(journey.phase)}
          </p>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>External transfer to Sepolia{journey.sourceTx ? " · transaction recorded" : ""}</li>
            <li>
              {journey.proof
                ? "Hub receipt independently verified"
                : "Independent hub receipt verification pending"}
            </li>
            <li>Firm QRL quote and wallet approval</li>
            <li>QuantaSwap HTLC payout or refund</li>
          </ol>
          {journey.quote && journey.phase === "awaiting-approval" ? (
            <p className="text-sm">
              Firm quote: pay {journey.quote.amountIn} hub base units for {journey.quote.qrlOut} QRL
              base units.
            </p>
          ) : null}
          {runtime &&
          journey.phase === "draft" &&
          hubWallet?.toLowerCase() === journey.route.hubWallet.toLowerCase() ? (
            <Button
              disabled={busy}
              onClick={() => void run(() => runtime.coordinator.start(journey.id))}
            >
              Start external transfer
            </Button>
          ) : null}
          {runtime &&
          (journey.phase === "awaiting-quote" || journey.phase === "awaiting-approval") ? (
            <Button
              disabled={busy}
              onClick={() => void run(() => runtime.coordinator.quote(journey.id))}
            >
              Get fresh firm quote
            </Button>
          ) : null}
          {runtime &&
          journey.phase === "awaiting-approval" &&
          journey.quote &&
          hubWallet &&
          qrlWallet ? (
            <Button
              disabled={busy}
              onClick={() => {
                const quote = journey.quote;
                if (quote)
                  void run(() =>
                    runtime.coordinator.approve(journey.id, quote.id, hubWallet, qrlWallet),
                  );
              }}
            >
              Approve QRL swap
            </Button>
          ) : null}
          {runtime &&
          !["draft", "awaiting-quote", "awaiting-approval", "completed", "refunded"].includes(
            journey.phase,
          ) ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void run(() => runtime.coordinator.resume(journey.id))}
            >
              Resume
            </Button>
          ) : null}
          {journey.swapHashlock && /^0x[0-9a-f]{64}$/i.test(journey.swapHashlock) ? (
            <Link
              className="ml-2 text-primary underline"
              to={`/swap/${journey.swapHashlock}${journey.phase === "deferred-credit" ? "#withdraw-credit" : ""}`}
            >
              {journey.phase === "deferred-credit" ? "Withdraw Credit" : "Open swap"}
            </Link>
          ) : null}
          {message ? (
            <p role="alert" className="text-sm">
              {message}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
