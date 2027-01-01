import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";

import Attribute from "~/components/attribute";
import Button from "~/components/button";
import Input from "~/components/input";
import Link from "~/components/link";
import PageError from "~/components/page-error";
import Switch from "~/components/switch";
import { apiGet } from "~/lib/api";
import { type DeviceResult, deviceRequest, readDevice } from "~/lib/devices";
import type { PopulatedNode } from "~/utils/node-info";
import toast from "~/utils/toast";

import type { Route } from "./+types/manage";

interface ExitNodeChoice {
  id: string;
  name: string;
  online: boolean;
  selected?: boolean;
  suggested?: boolean;
}

interface Setting {
  key: string;
  kind: string;
  writable: boolean;
  value: string;
  only?: string;
  needs?: string;
  guard?: string;
  error?: string;
}

interface ManageData {
  paired: boolean;
  offered: boolean;
  showingCode?: boolean;
  unreachable?: string;
  status?: {
    running: boolean;
    version: string;
    appVersion: string;
    health: string[] | null;
    level?: string;
    exitNode?: { name: string };
    you: { class: string; left: number };
    device?: { model?: string; android?: string; mode?: string };
  };
  exitNodes?: { nodes: ExitNodeChoice[] } | null;
  settings?: { settings: Setting[] } | null;
}

interface Guard {
  id: string;
  seconds: number;
  after: number;
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  const [{ node }, device] = await Promise.all([
    apiGet<{ node: PopulatedNode }>(`/machines/${params.id}`),
    readDevice<ManageData>(params.id, "manage"),
  ]);
  return { node, device };
}

const SETTING_LABELS: Record<string, string> = {
  accept_dns: "Use the network's DNS",
  accept_routes: "Use subnet routes",
  exit_node_lan_access: "Reach the local network while using an exit node",
  tun_mode: "VPN mode for all apps",
  auto_reconnect: "Reconnect by itself",
  auto_start: "Start with the device",
  keep_awake: "Keep the connection awake",
  advertise_exit_node: "Offer to be an exit node",
};

const MODES: Record<string, string> = { proxy: "Proxy", tun: "VPN", root: "Root" };

export default function Page({ loaderData: { node, device } }: Route.ComponentProps) {
  return (
    <div className="max-w-2xl">
      <p className="text-md mb-6 break-words">
        <Link className="font-medium" to="/machines">
          All Machines
        </Link>
        <span className="mx-2">/</span>
        <Link className="font-medium" to={`/machines/${node.id}`}>
          {node.givenName}
        </Link>
        <span className="mx-2">/</span>
        TailSocks
      </p>
      <h1 className="mb-4 text-2xl font-medium break-words">TailSocks on {node.givenName}</h1>
      {!device.ok ? (
        <Problem message={device.error} />
      ) : device.data.unreachable ? (
        <Problem message={`${device.data.unreachable}. It may be off or not connected.`}>
          <Unpair id={node.id} />
        </Problem>
      ) : !device.data.paired ? (
        <Pair data={device.data} id={node.id} />
      ) : (
        <Manage data={device.data} id={node.id} />
      )}
    </div>
  );
}

function Problem({ message, children }: { message: string; children?: React.ReactNode }) {
  const { revalidate, state } = useRevalidator();
  return (
    <div>
      <p className="mb-4" role="alert">
        {message}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button disabled={state !== "idle"} onClick={() => void revalidate()} variant="heavy">
          Try again
        </Button>
        {children}
      </div>
    </div>
  );
}

function Pair({ id, data }: { id: string; data: ManageData }) {
  const { revalidate } = useRevalidator();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPairing, setIsPairing] = useState(false);

  if (!data.offered) {
    return (
      <Problem message="This device does not offer remote management. In TailSocks on the device, open Settings, search for remote management, and turn it on." />
    );
  }

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        setIsPairing(true);
        setError(null);
        const result = await deviceRequest(id, "manage/pair", { code });
        setIsPairing(false);
        if (result.ok) {
          void revalidate();
          return;
        }
        setError(
          result.attemptsLeft ? `${result.error} ${result.attemptsLeft} tries left.` : result.error,
        );
      }}
    >
      <p className="mb-4">
        {data.showingCode
          ? "Enter the six-digit code the device is showing."
          : "In TailSocks on the device, open remote management and show a pairing code. Then enter it here."}
      </p>
      <Input
        autoComplete="one-time-code"
        className="max-w-48"
        inputMode="numeric"
        label="Pairing code"
        maxLength={7}
        onChange={setCode}
        value={code}
      />
      {error ? (
        <p className="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      ) : undefined}
      <Button
        className="mt-4"
        disabled={isPairing || code.replaceAll(" ", "").length !== 6}
        type="submit"
        variant="heavy"
      >
        {isPairing ? "Pairing…" : "Pair"}
      </Button>
    </form>
  );
}

function Unpair({ id }: { id: string }) {
  const { revalidate } = useRevalidator();
  return (
    <Button
      onClick={async () => {
        const result = await deviceRequest<{ deviceTold: boolean }>(id, "manage/unpair");
        if (!result.ok) {
          toast(result.error, 10000);
        } else if (!result.data.deviceTold) {
          toast("Removed here. The device did not answer, so remove it in TailSocks too.", 10000);
        }
        void revalidate();
      }}
    >
      Unpair
    </Button>
  );
}

const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/**
 * Keeps a guarded change. The device undoes it after a minute unless it hears
 * from us again, which shows that the change did not cut it off.
 */
async function confirmChange(id: string, guard: Guard) {
  const deadline = Date.now() + guard.seconds * 1000;
  let pause = guard.after + 1;
  while (Date.now() + pause * 1000 < deadline) {
    await wait(pause);
    // This goes on after leaving the page: that is no reason to let it lapse.
    const result = await deviceRequest(id, "manage/confirm", { id: guard.id });
    if (result.ok) return true;
    if (result.code === "not_found") return false;
    pause = result.after ? result.after + 1 : 4;
  }
  return false;
}

function Manage({ id, data }: { id: string; data: ManageData }) {
  const { revalidate } = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const mounted = useRef(true);
  const status = data.status;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run(request: Promise<DeviceResult<{ guard?: Guard }>>) {
    setBusy(true);
    setNote("Asking the device…");
    const result = await request;
    if (!result.ok) {
      setNote(result.error);
    } else if (result.data.guard) {
      setNote("Changed. Making sure the device can still be reached…");
      const kept = await confirmChange(id, result.data.guard);
      setNote(
        kept
          ? "Done."
          : "The device could not be reached after the change, so it goes back to the old setting.",
      );
    } else {
      setNote("Done.");
    }
    setBusy(false);
    if (mounted.current) void revalidate();
  }

  const settings = (data.settings?.settings ?? []).filter(
    (setting) => setting.kind === "bool" && setting.key in SETTING_LABELS && !setting.error,
  );
  const exitNodes = data.exitNodes?.nodes ?? [];
  const mode = status?.device?.mode;

  return (
    <div className="flex flex-col gap-8">
      <section>
        <Attribute name="Connection" value={status?.running ? "Connected" : "Stopped"} />
        {status?.device?.model ? (
          <Attribute
            name="Device"
            value={`${status.device.model}${status.device.android ? `, Android ${status.device.android}` : ""}`}
          />
        ) : undefined}
        <Attribute name="TailSocks" value={status?.appVersion || "Unknown"} />
        {mode ? <Attribute name="Mode" value={MODES[mode] ?? mode} /> : undefined}
        {status?.health?.map((line) => (
          <p className="mt-2 text-sm break-words text-yellow-800 dark:text-yellow-300" key={line}>
            {line}
          </p>
        ))}
        {status?.you.class === "guest" ? (
          <p className="mt-2 text-sm">
            Headplane is paired as a guest, so it can only look, and the pairing ends after a day.
          </p>
        ) : undefined}
      </section>

      <p aria-live="polite" className={note ? "-my-4 text-sm font-medium" : "sr-only"}>
        {note}
      </p>

      <section>
        <h2 className="mb-2 text-lg font-medium">Exit node</h2>
        {exitNodes.length === 0 ? (
          <p className="text-sm">
            There is none to choose.{" "}
            <Link className="text-blue-600 hover:underline dark:text-blue-400" to="/exit-nodes">
              Approve one
            </Link>{" "}
            first.
          </p>
        ) : (
          <fieldset className="flex flex-col" disabled={busy}>
            <legend className="sr-only">Exit node</legend>
            {[{ id: "", name: "None", online: true } as ExitNodeChoice, ...exitNodes].map(
              (choice) => (
                <label className="flex items-center gap-3 py-2 text-sm" key={choice.id}>
                  <input
                    checked={
                      choice.id === ""
                        ? !exitNodes.some((node) => node.selected)
                        : choice.selected === true
                    }
                    className="size-4"
                    name="exit-node"
                    onChange={() =>
                      void run(
                        deviceRequest(id, "manage/exit-node", { id: choice.id, guard: "true" }),
                      )
                    }
                    type="radio"
                  />
                  <span className="min-w-0 break-words">
                    {choice.name || choice.id}
                    {choice.online ? "" : " (offline)"}
                    {choice.suggested ? " (suggested)" : ""}
                  </span>
                </label>
              ),
            )}
          </fieldset>
        )}
      </section>

      {settings.length > 0 ? (
        <section>
          <h2 className="mb-2 text-lg font-medium">Settings</h2>
          <ul className="divide-y divide-mist-100 dark:divide-mist-800">
            {settings.map((setting) => {
              const next = setting.value === "true" ? "false" : "true";
              const oneWay = setting.only !== undefined && setting.only !== next;
              const needsFull = setting.needs === "full" && next === "true";
              return (
                <li className="flex items-center gap-4 py-2.5 text-sm" key={setting.key}>
                  <div className="min-w-0 flex-1">
                    <p>{SETTING_LABELS[setting.key]}</p>
                    {setting.writable && (oneWay || needsFull) ? (
                      <p className="text-mist-600 dark:text-mist-300">
                        {oneWay
                          ? "Can only be turned off on the device."
                          : "Needs Full control, which is turned on in TailSocks on the device."}
                      </p>
                    ) : undefined}
                  </div>
                  <Switch
                    checked={setting.value === "true"}
                    disabled={busy || !setting.writable || oneWay || needsFull}
                    label={SETTING_LABELS[setting.key]}
                    onCheckedChange={() =>
                      void run(
                        deviceRequest(id, "manage/setting", {
                          key: setting.key,
                          value: next,
                          ...(setting.guard ? { guard: "true" } : {}),
                        }),
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : undefined}

      <DeviceLog id={id} />

      <section className="flex flex-wrap gap-3">
        <Button
          disabled={busy}
          onClick={() => void run(deviceRequest(id, "manage/action", { action: "reconnect" }))}
        >
          Reconnect
        </Button>
        <Unpair id={id} />
      </section>
    </div>
  );
}

function DeviceLog({ id }: { id: string }) {
  const [log, setLog] = useState<DeviceResult<{ lines: string[] }> | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  return (
    <section>
      <h2 className="mb-2 text-lg font-medium">Log</h2>
      <Button
        disabled={isLoading}
        onClick={async () => {
          setIsLoading(true);
          setLog(await deviceRequest<{ lines: string[] }>(id, "manage/log", undefined, "GET"));
          setIsLoading(false);
        }}
      >
        {log ? "Refresh log" : "Show log"}
      </Button>
      {log && !log.ok ? (
        <p className="mt-3 text-sm" role="alert">
          {log.error}
        </p>
      ) : undefined}
      {log?.ok ? (
        <pre
          aria-label="Device log"
          className="mt-3 max-h-96 overflow-auto rounded-lg border border-mist-200 p-3 text-xs dark:border-mist-800"
          // Scrollable, so it has to be reachable by keyboard.
          tabIndex={0}
        >
          {log.data.lines.join("\n") || "The log is empty."}
        </pre>
      ) : undefined}
    </section>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <PageError error={error} page="TailSocks" />;
}
