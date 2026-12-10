import { useEffect, useState } from "react";
import { redirect, useNavigate, useRevalidator } from "react-router";

import Button from "~/components/button";
import Card from "~/components/card";
import Link from "~/components/link";
import {
  decideLinkRequest,
  describeUserAgent,
  getLinkDetails,
  type LinkDetails,
} from "~/lib/link-login";
import { clearPendingApproval, pendingCode, savePendingApproval } from "~/lib/pending-approval";

import type { Route } from "./+types/link";

type LinkData =
  | { state: "ready"; code: string; details: LinkDetails }
  | { state: "expired" | "framed" };

// The approval page: opened by scanning the QR from the login page of the
// device that wants to sign in.
export async function clientLoader(): Promise<LinkData> {
  // Backs up the server's frame-ancestors header against clickjacking.
  if (window.top !== window.self) {
    return { state: "framed" };
  }
  const code = window.location.hash.slice(1) || pendingCode("/link");
  if (!code) {
    return { state: "expired" };
  }
  const details = await getLinkDetails(code);
  if (details === "signed-out") {
    savePendingApproval("/link", code);
    throw redirect("/login");
  }
  if (details === "expired") {
    clearPendingApproval();
    return { state: "expired" };
  }
  return { state: "ready", code, details };
}

export default function Page({ loaderData }: Route.ComponentProps) {
  const navigate = useNavigate();
  const { revalidate } = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"approved" | "denied" | "expired" | null>(null);

  // Scanning a second code can reuse this tab, changing only the fragment.
  useEffect(() => {
    const onHashChange = () => {
      setOutcome(null);
      setError(null);
      void revalidate();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [revalidate]);

  async function decide(code: string, approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      const result = await decideLinkRequest(code, approve);
      if (result === "signed-out") {
        savePendingApproval("/link", code);
        await navigate("/login");
      } else {
        clearPendingApproval();
        setOutcome(result === "expired" ? "expired" : approve ? "approved" : "denied");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your answer.");
    } finally {
      setBusy(false);
    }
  }

  const ready = loaderData.state === "ready" && outcome === null ? loaderData : null;
  const result = outcome ?? loaderData.state;

  return (
    <main className="flex min-h-dvh w-full items-center justify-center p-4">
      <Card className="max-w-md">
        {ready ? (
          <>
            <Card.Title>Sign in another device?</Card.Title>
            <Card.Text>
              <strong>{describeUserAgent(ready.details.userAgent)}</strong> wants to sign in to
              Headplane as you. Check that it shows this number:
            </Card.Text>
            <p className="my-4 text-center text-5xl font-bold tabular-nums">
              {ready.details.number}
            </p>
            <Card.Text className="text-sm">
              Only approve if that device is in front of you and you started this sign-in. It gets
              the same access you have.
            </Card.Text>
            {error ? (
              <p className="mt-2 text-sm text-red-600 dark:text-red-300" role="alert">
                {error}
              </p>
            ) : undefined}
            <div className="mt-6 flex flex-col gap-2">
              <Button
                className="w-full py-3"
                disabled={busy}
                onClick={() => void decide(ready.code, true)}
                variant="heavy"
              >
                Approve
              </Button>
              <Button
                className="w-full py-3"
                disabled={busy}
                onClick={() => void decide(ready.code, false)}
              >
                Deny
              </Button>
            </div>
          </>
        ) : (
          <div role="status">
            <Card.Title>
              {result === "approved"
                ? "Approved"
                : result === "denied"
                  ? "Sign-in denied"
                  : result === "framed"
                    ? "Can't approve here"
                    : "This code has expired"}
            </Card.Title>
            <Card.Text>
              {result === "approved"
                ? "The other device will be signed in within a few seconds."
                : result === "denied"
                  ? "The other device was not signed in."
                  : result === "framed"
                    ? "Open this page directly in your browser to approve a sign-in."
                    : "Get a new code on the other device and scan it again."}
            </Card.Text>
            {result === "framed" ? undefined : (
              <Card.Text className="mt-4">
                <Link
                  className="text-blue-500 hover:text-blue-700 dark:text-blue-400"
                  to="/machines"
                >
                  Open Headplane on this device
                </Link>
              </Card.Text>
            )}
          </div>
        )}
      </Card>
    </main>
  );
}
