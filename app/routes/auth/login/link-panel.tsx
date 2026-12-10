import { useEffect, useState } from "react";
import { renderSVG } from "uqr";

import Button from "~/components/button";
import Card from "~/components/card";
import {
  cancelLinkRequest,
  type LinkRequest,
  linkUrl,
  type LinkStatus,
  pollLinkRequest,
  startLinkRequest,
} from "~/lib/link-login";

const POLL_MS = 2000;

interface LinkPanelProps {
  onApproved: () => void;
  onBack: () => void;
}

/** Shows a QR for a signed-in phone to scan, and waits for its answer. */
export default function LinkPanel({ onApproved, onBack }: LinkPanelProps) {
  const [attempt, setAttempt] = useState(0);
  const [link, setLink] = useState<LinkRequest | null>(null);
  const [status, setStatus] = useState<LinkStatus>("pending");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let secret: string | null = null;

    const finish = (next: LinkStatus) => {
      secret = null;
      setStatus(next);
      if (next === "approved") onApproved();
    };

    async function run() {
      let started: LinkRequest;
      try {
        started = await startLinkRequest();
      } catch (err) {
        if (!stopped) {
          setError(err instanceof Error ? err.message : "Could not start the sign-in request.");
        }
        return;
      }
      if (stopped) {
        cancelLinkRequest(started.secret);
        return;
      }
      secret = started.secret;
      setLink(started);
      const deadline = Date.now() + started.expiresIn * 1000;

      const poll = async () => {
        // A failed poll is usually a network blip; keep trying until expiry.
        const next = await pollLinkRequest(started.secret).catch((): LinkStatus => "pending");
        if (stopped) return;
        if (next !== "pending") {
          finish(next);
        } else if (Date.now() >= deadline) {
          finish("expired");
        } else {
          timer = setTimeout(() => void poll(), POLL_MS);
        }
      };
      timer = setTimeout(() => void poll(), POLL_MS);
    }
    void run();

    return () => {
      stopped = true;
      clearTimeout(timer);
      if (secret) cancelLinkRequest(secret);
    };
    // onApproved only navigates away; restarting on its identity would
    // replace the QR on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const waiting = status === "pending" && !error;
  const message =
    error ??
    (status === "denied"
      ? "The other phone declined this sign-in."
      : status === "expired"
        ? "This code expired."
        : status === "approved"
          ? "Approved. Signing you in…"
          : "Waiting for approval…");

  return (
    <div>
      <Card.Title>Sign in with another phone</Card.Title>
      {waiting ? (
        <>
          <Card.Text>
            Scan this code with the camera on a phone that can sign in to Headplane, then approve
            the request there.
          </Card.Text>
          <div className="mx-auto mt-4 aspect-square w-full max-w-60 rounded-md bg-white">
            {link ? (
              <img
                alt="QR code to approve this sign-in from another phone"
                className="size-full rounded-md"
                src={`data:image/svg+xml,${encodeURIComponent(
                  renderSVG(linkUrl(link.code), { ecc: "M", border: 4 }),
                )}`}
              />
            ) : undefined}
          </div>
          <Card.Text className="mt-4 text-center text-sm">
            Check that the other phone shows this number:
          </Card.Text>
          <p className="my-1 min-h-10 text-center text-4xl font-bold tabular-nums">
            {link?.number}
          </p>
        </>
      ) : undefined}
      <p className="my-3 text-center text-sm text-mist-600 dark:text-mist-300" role="status">
        {message}
      </p>
      {!waiting && status !== "approved" ? (
        <Button
          className="w-full"
          onClick={() => {
            setLink(null);
            setError(null);
            setStatus("pending");
            setAttempt((n) => n + 1);
          }}
          variant="heavy"
        >
          Get a new code
        </Button>
      ) : undefined}
      {status !== "approved" ? (
        <Button className="mt-2 w-full" onClick={onBack}>
          Back
        </Button>
      ) : undefined}
    </div>
  );
}
