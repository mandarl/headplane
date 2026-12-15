import { useEffect, useState } from "react";

import Button from "~/components/button";
import Dialog, { DialogPanel } from "~/components/dialog";
import QrCode from "~/components/qr-code";
import Select from "~/components/select";
import Text from "~/components/text";
import Title from "~/components/title";
import { apiFetch } from "~/lib/api";
import type { PreAuthKey, User } from "~/types";
import {
  JOIN_KEY_MINUTES,
  formatCountdown,
  tailsocksHostedBase,
  tailsocksJoinLink,
} from "~/utils/tailsocks-join";
import { getUserDisplayName } from "~/utils/user";

interface AddPhoneProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  server: string;
  users: User[];
  /** The signed-in user's Headscale user, preselected as the owner. */
  defaultUserId?: string;
  /** Whether this Headplane hosts the TailSocks APK. */
  tailsocksHosted?: boolean;
}

interface CreatedKey {
  id: string;
  key: string;
  userId: string;
  expiresAt: number;
}

type Phase =
  | { state: "choose" }
  | { state: "creating" }
  | { state: "ready"; created: CreatedKey }
  | { state: "joined" };

const POLL_MS = 3000;

/**
 * Adds a phone running TailSocks: mints a single-use key that lasts a few
 * minutes and shows it as a `tailsocks://join` link, as a QR code for another
 * phone and as a button for this one.
 */
export default function AddPhone({
  isOpen,
  onOpenChange,
  server,
  users,
  defaultUserId,
  tailsocksHosted,
}: AddPhoneProps) {
  const initialOwner =
    (users.length === 1 ? users[0]?.id : users.find((u) => u.id === defaultUserId)?.id) ?? null;
  const [owner, setOwner] = useState<string | null>(initialOwner);
  const [phase, setPhase] = useState<Phase>({ state: "choose" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setOwner(initialOwner);
      setPhase({ state: "choose" });
      setError(null);
    }
  }, [isOpen]);

  async function create() {
    if (!owner) return;
    setPhase({ state: "creating" });
    setError(null);
    try {
      const res = await apiFetch("/settings/auth-keys/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action_id: "add_preauthkey",
          user: owner,
          expiry: `${JOIN_KEY_MINUTES} minutes`,
          reusable: "off",
          ephemeral: "off",
          acl_tags: "",
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        key?: string;
        id?: string;
        error?: string;
      } | null;
      if (!res.ok || !body?.key) {
        setError(body?.error ?? "Could not create a key for the phone.");
        setPhase({ state: "choose" });
        return;
      }
      setPhase({
        state: "ready",
        created: {
          id: body.id ?? "",
          key: body.key,
          userId: owner,
          expiresAt: Date.now() + JOIN_KEY_MINUTES * 60 * 1000,
        },
      });
    } catch {
      setError("Couldn't reach Headplane. Check your connection and try again.");
      setPhase({ state: "choose" });
    }
  }

  // An unused key is expired when the dialog closes, so a link that was shown
  // but not used stops working at once.
  async function expireUnused(created: CreatedKey) {
    if (!created.id) return;
    await apiFetch("/settings/auth-keys/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action_id: "expire_preauthkey",
        key_id: created.id,
        key: created.key,
        user_id: created.userId,
      }),
    }).catch(() => undefined);
  }

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && phase.state === "ready") {
          void expireUnused(phase.created);
        }
        onOpenChange(open);
      }}
    >
      <DialogPanel hideFooter={phase.state !== "joined"} variant="unactionable">
        {phase.state === "ready" ? (
          <JoinCode
            created={phase.created}
            onJoined={() => setPhase({ state: "joined" })}
            onClose={() => {
              void expireUnused(phase.created);
              onOpenChange(false);
            }}
            hosted={tailsocksHosted}
            server={server}
          />
        ) : phase.state === "joined" ? (
          <div role="status">
            <Title>Phone added</Title>
            <Text>The phone signed in with the key and is joining your tailnet.</Text>
          </div>
        ) : (
          <>
            <Title>Add a phone with TailSocks</Title>
            <Text>
              Creates a one-time key that lasts {JOIN_KEY_MINUTES} minutes. Open it in TailSocks on
              this phone, or scan its QR code with another phone.
            </Text>
            {users.length > 1 ? (
              <Select
                defaultValue={initialOwner}
                items={users.map((user) => ({ value: user.id, label: getUserDisplayName(user) }))}
                label="Owner"
                onValueChange={setOwner}
                placeholder="Select a user"
                required
              />
            ) : users.length === 1 ? (
              <Text className="text-sm">
                It will belong to <strong>{getUserDisplayName(users[0])}</strong>.
              </Text>
            ) : undefined}
            {error ? (
              <p className="text-sm text-red-600 dark:text-red-300" role="alert">
                {error}
              </p>
            ) : undefined}
            <div className="flex justify-end gap-3">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!owner || phase.state === "creating"}
                onClick={() => void create()}
                variant="heavy"
              >
                {phase.state === "creating" ? "Creating…" : "Create link"}
              </Button>
            </div>
          </>
        )}
      </DialogPanel>
    </Dialog>
  );
}

function JoinCode({
  created,
  server,
  hosted,
  onJoined,
  onClose,
}: {
  created: CreatedKey;
  server: string;
  hosted?: boolean;
  onJoined: () => void;
  onClose: () => void;
}) {
  const hostedBase = hosted ? tailsocksHostedBase(window.location.origin, __PREFIX__) : undefined;
  const link = tailsocksJoinLink(server, created.key, hostedBase);
  const installLink = hostedBase ? `${hostedBase}/latest.apk` : undefined;
  const [showInstall, setShowInstall] = useState(false);
  const [now, setNow] = useState(Date.now());
  const remaining = created.expiresAt - now;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Watch the key: Headscale marks it used once the phone registers with it.
  useEffect(() => {
    if (!created.id) return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiFetch("/settings/auth-keys");
        if (!res.ok || stopped) return;
        const body = (await res.json()) as { keys: { preAuthKeys: PreAuthKey[] }[] };
        const key = body.keys
          .flatMap((group) => group.preAuthKeys)
          .find((k) => k.id === created.id);
        if (key?.used) {
          stopped = true;
          onJoined();
        }
      } catch {
        // Try again on the next tick.
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [created.id]);

  if (remaining <= 0) {
    return (
      <>
        <Title>Link expired</Title>
        <Text>Close this and create a new link.</Text>
        <div className="flex justify-end">
          <Button type="button" onClick={onClose}>
            Close
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <Title>Add a phone with TailSocks</Title>
      <a
        className="flex w-full items-center justify-center rounded-md bg-indigo-500 px-3.5 py-3 text-sm font-semibold text-white hover:bg-indigo-500/90"
        href={link}
      >
        Open in TailSocks on this phone
      </a>
      {installLink ? (
        <Text className="text-center text-sm">
          No TailSocks yet?{" "}
          <a
            className="font-semibold text-indigo-600 underline dark:text-indigo-300"
            href={installLink}
          >
            Install it
          </a>{" "}
          first, then come back and open the link.
        </Text>
      ) : undefined}
      {showInstall && installLink ? (
        <>
          <Text className="text-center text-sm">
            Scan with the other phone to download TailSocks, install it, then show the sign-in code
            again:
          </Text>
          <QrCode alt="QR code that downloads the TailSocks app" value={installLink} />
          <Button type="button" onClick={() => setShowInstall(false)}>
            Show the sign-in code
          </Button>
        </>
      ) : (
        <>
          <Text className="text-center text-sm">Or scan with another phone:</Text>
          <QrCode alt="QR code that signs a phone in to this tailnet with TailSocks" value={link} />
          {installLink ? (
            <Button type="button" onClick={() => setShowInstall(true)}>
              Other phone needs TailSocks? Show the download code
            </Button>
          ) : undefined}
        </>
      )}
      <Text className="text-center text-sm text-mist-600 dark:text-mist-300">
        Waiting for the phone… The link works once and expires in {formatCountdown(remaining)}.
        Anyone who scans it can join, so don&apos;t share it.
      </Text>
      <div className="flex justify-end">
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </>
  );
}
