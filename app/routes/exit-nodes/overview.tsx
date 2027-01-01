import { useEffect } from "react";
import { useFetcher } from "react-router";

import Button from "~/components/button";
import Link from "~/components/link";
import PageError from "~/components/page-error";
import StatusCircle from "~/components/status-circle";
import Switch from "~/components/switch";
import { apiAction, apiGet } from "~/lib/api";
import type { PopulatedNode } from "~/utils/node-info";
import { formatTimeDelta } from "~/utils/time";
import toast from "~/utils/toast";

import {
  ConnectionChip,
  type ConnectionState,
  useConnections,
} from "../machines/components/connection";
import type { Route } from "./+types/overview";

interface ExitNodesData {
  agent: object | null;
  headscaleUserId: string | null;
  populatedNodes: PopulatedNode[];
  writable: boolean;
}

export async function clientLoader() {
  return apiGet<ExitNodesData>("/machines");
}

export async function clientAction({ request }: Route.ClientActionArgs) {
  return apiAction<{ error?: string } | null>("/machines/actions", await request.formData());
}

export default function Page({ loaderData }: Route.ComponentProps) {
  const { connections, isChecking, check } = useConnections();
  const nodes = loaderData.populatedNodes
    .filter((node) => node.customRouting.exitRoutes.length > 0)
    .toSorted(
      (a, b) =>
        Number(b.customRouting.exitApproved) - Number(a.customRouting.exitApproved) ||
        a.givenName.localeCompare(b.givenName),
    );
  const online = nodes.filter((node) => node.online && !node.expired);

  return (
    <div className="max-w-3xl">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="mb-2 text-2xl font-medium">Exit Nodes</h1>
          <p>
            A device can send all its internet traffic through an approved exit node.{" "}
            <Link external styled to="https://tailscale.com/kb/1103/exit-nodes">
              Learn more
            </Link>
          </p>
        </div>
        {loaderData.agent && online.length > 0 ? (
          <Button
            className="shrink-0"
            disabled={isChecking}
            onClick={() => void check(online.map((node) => node.id))}
          >
            Check connections
          </Button>
        ) : undefined}
      </div>
      {nodes.length === 0 ? (
        <p className="text-mist-600 dark:text-mist-300">
          No device offers to be an exit node. Turn it on in Tailscale on the device, and it shows
          up here for approval.
        </p>
      ) : (
        <ul className="divide-y divide-mist-100 rounded-lg border border-mist-200 dark:divide-mist-800 dark:border-mist-800">
          {nodes.map((node) => (
            <ExitNode
              canEdit={loaderData.writable || node.user?.id === loaderData.headscaleUserId}
              connection={connections[node.id]}
              key={node.id}
              node={node}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

interface ExitNodeProps {
  node: PopulatedNode;
  canEdit: boolean;
  connection?: ConnectionState;
}

function ExitNode({ node, canEdit, connection }: ExitNodeProps) {
  const fetcher = useFetcher<typeof clientAction>();
  const { exitApproved, exitRoutes } = node.customRouting;
  const isOnline = node.online && !node.expired;
  // Show the switch where it was put while the change is on its way.
  const pending = fetcher.formData?.get("enabled");
  const approved = pending === undefined || pending === null ? exitApproved : pending === "true";

  useEffect(() => {
    if (fetcher.data?.error) toast(fetcher.data.error, 10000);
  }, [fetcher.data]);

  return (
    <li className="flex items-center gap-3 px-3 py-3">
      <StatusCircle className="size-4 shrink-0" isOnline={isOnline} />
      <div className="min-w-0 flex-1">
        <Link className="font-semibold break-words hover:underline" to={`/machines/${node.id}`}>
          {node.givenName}
        </Link>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-mist-600 dark:text-mist-300">
          <span>{approved ? "Approved" : "Waiting for approval"}</span>
          {isOnline ? undefined : <span>Last seen {formatTimeDelta(new Date(node.lastSeen))}</span>}
          {connection ? <ConnectionChip state={connection} /> : undefined}
        </div>
      </div>
      <Switch
        checked={approved}
        disabled={!canEdit || fetcher.state !== "idle"}
        label={`Approve ${node.givenName} as an exit node`}
        onCheckedChange={(checked) => {
          const form = new FormData();
          form.set("action_id", "update_routes");
          form.set("node_id", node.id);
          form.set("routes", exitRoutes.join(","));
          form.set("enabled", String(checked));
          void fetcher.submit(form, { method: "POST" });
        }}
      />
    </li>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <PageError error={error} page="Exit Nodes" />;
}
