// Client side of /api/v1/devices: things the agent does to one machine.
import { apiFetch } from "~/lib/api";

export type DeviceResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string; after?: number; attemptsLeft?: number | null };

export async function deviceRequest<T>(
  id: string,
  op: string,
  body?: Record<string, string>,
  method: "GET" | "POST" = "POST",
): Promise<DeviceResult<T>> {
  let res: Response;
  try {
    res = await apiFetch(`/devices/${encodeURIComponent(id)}/${op}`, {
      method,
      ...(method === "POST"
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }
        : {}),
    });
  } catch {
    return { ok: false, error: "Couldn't reach Headplane. Check your connection and try again." };
  }
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || data === null) {
    return {
      ok: false,
      error: typeof data?.error === "string" ? data.error : "Headplane could not do that.",
      code: typeof data?.code === "string" ? data.code : undefined,
      after: typeof data?.after === "number" ? data.after : undefined,
      attemptsLeft: typeof data?.attemptsLeft === "number" ? data.attemptsLeft : undefined,
    };
  }
  return { ok: true, data: data as T };
}

/** For route loaders, which the build cannot split if they share an import with the page. */
export function readDevice<T>(id: string, op: string): Promise<DeviceResult<T>> {
  return deviceRequest<T>(id, op, undefined, "GET");
}

export interface Connection {
  ok: boolean;
  latencyMs?: number;
  path?: "direct" | "peer-relay" | "relay";
  via?: string;
  error?: string;
}

/** Runs `task` for every item, at most `limit` at a time. */
export async function eachLimited<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        await task(item);
      }
    }),
  );
}

export function describeConnection(connection: Connection): string {
  if (!connection.ok) return connection.error ?? "No answer";
  const ms = connection.latencyMs ?? 0;
  const latency = ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
  return connection.path === "direct" ? `${latency}, direct` : `${latency}, relayed`;
}
