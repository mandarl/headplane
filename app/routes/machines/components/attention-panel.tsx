import { CircleAlert, TriangleAlert, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useRevalidator } from "react-router";

import Link from "~/components/link";
import { apiFetch } from "~/lib/api";
import { findWarnings } from "~/utils/attention";
import cn from "~/utils/cn";
import type { PopulatedNode } from "~/utils/node-info";
import toast from "~/utils/toast";

/** How many to show at first, so that the machines stay within reach. */
const SHOWN_AT_FIRST = 3;

interface AttentionPanelProps {
  nodes: PopulatedNode[];
  agentNodeKey?: string;
  dismissed: string[];
  canDismiss: boolean;
}

export default function AttentionPanel({
  nodes,
  agentNodeKey,
  dismissed,
  canDismiss,
}: AttentionPanelProps) {
  const { revalidate } = useRevalidator();
  const [showDismissed, setShowDismissed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const warnings = useMemo(() => findWarnings(nodes, agentNodeKey), [nodes, agentNodeKey]);
  const open = warnings.filter((warning) => !dismissed.includes(warning.key));
  const hidden = warnings.length - open.length;
  const listed = showDismissed ? warnings : open;
  const shown = showAll || showDismissed ? listed : listed.slice(0, SHOWN_AT_FIRST);

  async function setDismissed(key: string, value: boolean) {
    const res = await apiFetch("/warnings/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, dismissed: String(value) }),
    }).catch(() => undefined);
    if (!res?.ok) {
      toast("Could not save that.");
      return;
    }
    revalidate();
  }

  if (warnings.length === 0) return null;

  return (
    <section aria-label="Needs attention" className="mb-6">
      {shown.length > 0 ? (
        <>
          <h2 className="mb-2 text-sm font-semibold">Needs attention</h2>
          <ul className="divide-y divide-mist-100 rounded-lg border border-mist-200 dark:divide-mist-800 dark:border-mist-800">
            {shown.map((warning) => {
              const isDismissed = dismissed.includes(warning.key);
              const Icon = warning.severity === "problem" ? TriangleAlert : CircleAlert;
              return (
                <li
                  className={cn("flex items-start gap-3 px-3 py-2.5", isDismissed && "opacity-60")}
                  key={warning.key}
                >
                  <Icon
                    aria-hidden
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      warning.severity === "problem" ? "text-red-500" : "text-yellow-500",
                    )}
                  />
                  <div className="min-w-0 flex-1 text-sm sm:flex sm:items-baseline sm:gap-4">
                    <div className="min-w-0 flex-1 break-words">
                      <p className="font-medium">{warning.title}</p>
                      <p className="text-mist-600 dark:text-mist-300">{warning.detail}</p>
                    </div>
                    <Link
                      className="mt-1 inline-block shrink-0 py-1 text-blue-600 hover:underline sm:mt-0 sm:py-0 dark:text-blue-400"
                      to={warning.to}
                    >
                      {warning.action}
                    </Link>
                  </div>
                  {canDismiss ? (
                    isDismissed ? (
                      <button
                        className="shrink-0 px-1 py-1 text-sm hover:underline"
                        onClick={() => void setDismissed(warning.key, false)}
                        type="button"
                      >
                        Restore
                      </button>
                    ) : (
                      <button
                        aria-label={`This is fine: ${warning.title}`}
                        className="-m-1 shrink-0 rounded-full p-2 text-mist-500 hover:bg-mist-100 dark:hover:bg-mist-800"
                        onClick={() => void setDismissed(warning.key, true)}
                        title="This is fine, hide it"
                        type="button"
                      >
                        <X className="size-4" />
                      </button>
                    )
                  ) : undefined}
                </li>
              );
            })}
          </ul>
        </>
      ) : undefined}
      {!showDismissed && open.length > SHOWN_AT_FIRST ? (
        <button
          className="mt-2 mr-4 py-1 text-sm text-mist-600 hover:underline dark:text-mist-300"
          onClick={() => setShowAll(!showAll)}
          type="button"
        >
          {showAll ? "Show fewer" : `Show all ${open.length}`}
        </button>
      ) : undefined}
      {hidden > 0 ? (
        <button
          className="mt-2 py-1 text-sm text-mist-600 hover:underline dark:text-mist-300"
          onClick={() => setShowDismissed(!showDismissed)}
          type="button"
        >
          {showDismissed ? "Hide dismissed" : `Show ${hidden} dismissed`}
        </button>
      ) : undefined}
    </section>
  );
}
