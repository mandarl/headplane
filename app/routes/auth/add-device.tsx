import Card from "~/components/card";
import CodeBlock from "~/components/code-block";
import QrCode from "~/components/qr-code";
import { apiFetch } from "~/lib/api";
import { isRegistrationKey, registrationKeyHint } from "~/utils/registration-key";

import type { Route } from "./+types/add-device";

// Shown on a new device during Tailscale sign-in, in place of Headscale's own
// /register page (see docs/features/add-device.md for the proxy rule). Public:
// the key only identifies the request, and approving it needs a sign-in.
export async function clientLoader() {
  const hash = window.location.hash.slice(1);
  const key = isRegistrationKey(hash) ? hash : null;
  // Signed in here already (the same phone, or a phone that scanned the new
  // device's QR): skip the QR and go straight to the approval, which still
  // asks for a tap. A full navigation, as the approval page reads the fragment.
  if (key && (await isSignedIn())) {
    window.location.replace(`${__PREFIX__}/approve-device#${key}`);
    return { key, forwarding: true };
  }
  return { key, forwarding: false };
}

async function isSignedIn(): Promise<boolean> {
  try {
    return (await apiFetch("/boot")).ok;
  } catch {
    return false;
  }
}

export default function Page({ loaderData: { key, forwarding } }: Route.ComponentProps) {
  return (
    <main className="flex min-h-dvh w-full items-center justify-center p-4">
      <Card className="max-w-md">
        {forwarding ? (
          <Card.Text>Opening the approval…</Card.Text>
        ) : key ? (
          <Instructions registrationKey={key} />
        ) : (
          <MissingKey />
        )}
      </Card>
    </main>
  );
}

function MissingKey() {
  return (
    <>
      <Card.Title>This link doesn&apos;t work</Card.Title>
      <Card.Text>Start signing in to Tailscale again on the device to get a new one.</Card.Text>
    </>
  );
}

function Instructions({ registrationKey }: { registrationKey: string }) {
  const approvePath = `${__PREFIX__}/approve-device#${registrationKey}`;
  return (
    <>
      <Card.Title>Add this device</Card.Title>
      <Card.Text className="mb-4">
        Scan this code with a phone that can sign in to Headplane, then approve the device there.
      </Card.Text>
      <QrCode
        alt="QR code to approve this device from another phone"
        value={window.location.origin + approvePath}
      />
      <Card.Text className="mt-4 text-center text-sm">
        Check that the other phone shows this code:
      </Card.Text>
      <p className="my-1 text-center font-mono text-4xl font-bold">
        {registrationKeyHint(registrationKey)}
      </p>
      <Card.Text className="mt-3 text-center text-sm text-mist-600 dark:text-mist-300">
        Tailscale connects by itself once the device is approved. The code lasts about 15 minutes.
      </Card.Text>
      {/* A plain link: the approval page reads its key from the URL fragment,
          which client-side navigation applies only after its loader runs. */}
      <a
        className="mt-4 flex w-full items-center justify-center rounded-md border border-mist-200 bg-white px-3.5 py-2 text-sm font-medium hover:bg-mist-50 dark:border-mist-700 dark:bg-mist-800/50 dark:hover:bg-mist-700/50"
        href={approvePath}
      >
        Approve on this device instead
      </a>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-mist-600 dark:text-mist-300">
          Use the command line
        </summary>
        <Card.Text className="my-2 text-sm">Run this on the Headscale server:</Card.Text>
        <CodeBlock>
          {`headscale auth register --auth-id ${registrationKey} --user USERNAME`}
        </CodeBlock>
      </details>
    </>
  );
}
