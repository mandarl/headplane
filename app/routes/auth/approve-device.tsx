import { useEffect, useState } from "react";
import { useNavigate, useRevalidator } from "react-router";

import Button from "~/components/button";
import Card from "~/components/card";
import Link from "~/components/link";
import Select from "~/components/select";
import { apiFetch, apiGet } from "~/lib/api";
import { clearPendingApproval, pendingCode, savePendingApproval } from "~/lib/pending-approval";
import type { User } from "~/types";
import { isRegistrationKey, registrationKeyHint } from "~/utils/registration-key";
import { getUserDisplayName } from "~/utils/user";

import type { Route } from "./+types/approve-device";

type ApproveData =
  | { state: "ready"; registrationKey: string; users: User[]; defaultOwner: string | null }
  | { state: "invalid" | "framed" };

// Opened by scanning the QR on a new device's /add-device page.
export async function clientLoader(): Promise<ApproveData> {
  // Backs up the server's frame-ancestors header against clickjacking.
  if (window.top !== window.self) {
    return { state: "framed" };
  }
  const registrationKey = window.location.hash.slice(1) || pendingCode("/approve-device");
  if (!registrationKey || !isRegistrationKey(registrationKey)) {
    return { state: "invalid" };
  }
  // Saved first because apiGet redirects to /login when signed out.
  savePendingApproval("/approve-device", registrationKey);
  const { users, headscaleUserId } = await apiGet<{
    users: User[];
    headscaleUserId: string | null;
  }>("/machines");
  const owner = users.length === 1 ? users[0] : users.find((user) => user.id === headscaleUserId);
  return { state: "ready", registrationKey, users, defaultOwner: owner?.name ?? null };
}

export default function Page({ loaderData }: Route.ComponentProps) {
  return (
    <main className="flex min-h-dvh w-full items-center justify-center p-4">
      <Card className="max-w-md">
        {loaderData.state === "ready" ? (
          // Keyed so a second scan in the same tab starts fresh.
          <Approval key={loaderData.registrationKey} {...loaderData} />
        ) : loaderData.state === "framed" ? (
          <>
            <Card.Title>Can&apos;t approve here</Card.Title>
            <Card.Text>Open this page directly in your browser to approve a device.</Card.Text>
          </>
        ) : (
          <>
            <Card.Title>This code doesn&apos;t work</Card.Title>
            <Card.Text>
              Start signing in to Tailscale again on the device and scan the new code.
            </Card.Text>
          </>
        )}
      </Card>
    </main>
  );
}

function Approval({
  registrationKey,
  users,
  defaultOwner,
}: Extract<ApproveData, { state: "ready" }>) {
  const navigate = useNavigate();
  const { revalidate } = useRevalidator();
  const [owner, setOwner] = useState(defaultOwner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devicePath, setDevicePath] = useState<string | null>(null);

  // Scanning a second code can reuse this tab, changing only the fragment.
  useEffect(() => {
    const onHashChange = () => void revalidate();
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [revalidate]);

  async function approve() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/machines/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action_id: "register", register_key: registrationKey, user: owner }),
      });
      if (res.status === 401) {
        await navigate("/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        redirect?: string;
        error?: string;
      } | null;
      if (!res.ok || !body?.redirect) {
        setError(
          res.status === 400 || res.status === 404
            ? "This code has expired or was already used. Start signing in to Tailscale again on the device and scan the new code."
            : (body?.error ?? "Could not add the device."),
        );
        return;
      }
      clearPendingApproval();
      setDevicePath(body.redirect);
    } catch {
      setError("Couldn't reach Headplane. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (devicePath) {
    return (
      <div role="status">
        <Card.Title>Device added</Card.Title>
        <Card.Text>Tailscale will connect on it within a few seconds.</Card.Text>
        <Card.Text className="mt-4">
          <Link className="text-blue-500 hover:text-blue-700 dark:text-blue-400" to={devicePath}>
            View the device in Headplane
          </Link>
        </Card.Text>
      </div>
    );
  }

  return (
    <>
      <Card.Title>Add a device to your tailnet?</Card.Title>
      <Card.Text>Check that the new device shows this code:</Card.Text>
      <p className="my-4 text-center font-mono text-5xl font-bold">
        {registrationKeyHint(registrationKey)}
      </p>
      {users.length > 1 ? (
        <Select
          className="mb-4"
          defaultValue={defaultOwner ?? undefined}
          items={users.map((user) => ({ value: user.name, label: getUserDisplayName(user) }))}
          label="Owner"
          onValueChange={setOwner}
          placeholder="Select a user"
          required
        />
      ) : undefined}
      <Card.Text className="text-sm">
        Only approve if that device is in front of you and you started this.
        {users.length === 1 ? (
          <>
            {" "}
            It will belong to <strong>{getUserDisplayName(users[0])}</strong>.
          </>
        ) : undefined}
      </Card.Text>
      {error ? (
        <p className="mt-3 text-sm text-red-600 dark:text-red-300" role="alert">
          {error}
        </p>
      ) : undefined}
      <div className="mt-6 flex flex-col gap-2">
        <Button
          className="w-full py-3"
          disabled={busy || !owner}
          onClick={() => void approve()}
          variant="heavy"
        >
          {busy ? "Adding…" : "Approve"}
        </Button>
        <Button
          className="w-full py-3"
          disabled={busy}
          onClick={() => {
            clearPendingApproval();
            void navigate("/machines");
          }}
        >
          Cancel
        </Button>
      </div>
    </>
  );
}
