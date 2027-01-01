import { LoaderCircle } from "lucide-react";
import { useCallback, useState } from "react";

import Chip from "~/components/chip";
import { type Connection, describeConnection, deviceRequest, eachLimited } from "~/lib/devices";
import cn from "~/utils/cn";

export type ConnectionState = Connection | "checking";

/** Pings machines on request and keeps the latest answer for each. */
export function useConnections() {
  const [connections, setConnections] = useState<Record<string, ConnectionState>>({});
  const [isChecking, setIsChecking] = useState(false);

  const check = useCallback(async (ids: string[]) => {
    setIsChecking(true);
    // The server runs on a small machine: a few at a time is plenty.
    await eachLimited(ids, 3, async (id) => {
      setConnections((prev) => ({ ...prev, [id]: "checking" }));
      const result = await deviceRequest<Connection>(id, "ping");
      setConnections((prev) => ({
        ...prev,
        [id]: result.ok ? result.data : { ok: false, error: result.error },
      }));
    });
    setIsChecking(false);
  }, []);

  return { connections, isChecking, check };
}

export function ConnectionChip({ state }: { state: ConnectionState }) {
  if (state === "checking") {
    return (
      <Chip
        leftIcon={<LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />}
        text="Checking"
      />
    );
  }
  return (
    <span title={state.via ? `Via ${state.via}` : undefined}>
      <Chip
        className={cn(
          !state.ok
            ? "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200"
            : state.path === "direct"
              ? "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200"
              : "bg-yellow-100 text-yellow-900 dark:bg-yellow-950 dark:text-yellow-200",
        )}
        text={describeConnection(state)}
      />
    </span>
  );
}
