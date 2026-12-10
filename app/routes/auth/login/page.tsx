import { AlertCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  Form,
  Link as RouterLink,
  redirect,
  redirectDocument,
  useSearchParams,
} from "react-router";

import Button from "~/components/button";
import Card from "~/components/card";
import Code from "~/components/code";
import Input from "~/components/input";
import Link from "~/components/link";
import { postLoginPath, readPendingLink } from "~/lib/link-login";
import { isWebAuthnSupported, loginWithPasskey } from "~/lib/passkey";
import type { OidcErrorCode } from "~/server/oidc/provider";
import { useLiveData } from "~/utils/live-data";

import type { Route } from "./+types/page";
import { OidcConfigErrorNotice, OidcDiscoveryFailedNotice } from "./config-error";
import LinkPanel from "./link-panel";
import Logout from "./logout";
import { OidcErrorNotice } from "./oidc-error";

// The server-driven login action, re-exported through an indirection so the
// SPA build's route-module validator (which scans static export names for
// server-only exports) does not see it. See login-action.ts.
export * from "./login-action";

interface LoginConfig {
  oidcEnabled: boolean;
  oidcErrorCodes: OidcErrorCode[];
  cookieSecure: boolean;
  disableApiKeyLogin: boolean;
  passkeyEnabled: boolean;
}

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  // The v1 boot endpoint is public for its `login` section: on 401 it still
  // returns the login configuration (mirrors the old server loader, which
  // ran without a session on this page).
  const res = await fetch(`${__PREFIX__}/api/v1/boot`, { credentials: "include" });
  if (res.ok) {
    // Already authenticated — the old loader redirected to /machines.
    throw redirect(postLoginPath());
  }
  const body = (await res.json().catch(() => null)) as { login?: LoginConfig } | null;
  const login: LoginConfig = body?.login ?? {
    oidcEnabled: false,
    oidcErrorCodes: [],
    cookieSecure: false,
    disableApiKeyLogin: false,
    passkeyEnabled: false,
  };

  const qp = new URL(request.url).searchParams;
  const urlState = qp.get("s") ?? undefined;

  if (login.oidcEnabled && login.disableApiKeyLogin && urlState !== "logout") {
    // Server-driven OIDC flow — needs a full document navigation, not a
    // client-side route change (there is no /oidc/start SPA route).
    throw redirectDocument(`${__PREFIX__}/oidc/start`);
  }

  return {
    isCookieSecureEnabled: login.cookieSecure,
    isOidcConnectorEnabled: login.oidcEnabled,
    oidcErrorCodes: login.oidcErrorCodes,
    passkeyEnabled: login.passkeyEnabled && isWebAuthnSupported(),
    linkLoginEnabled: login.passkeyEnabled,
    approvingLink: readPendingLink() !== null,
    urlState,
  };
}

export async function clientAction({ request }: Route.ClientActionArgs) {
  // Forward the credentials to the Go server's POST /login, which speaks
  // plain JSON: success is a 302 to /machines with the session cookie set
  // (fetch follows it, so we detect it via res.redirected); failure is a
  // 200 JSON {success:false,message} body.
  const res = await fetch(`${__PREFIX__}/login`, {
    method: "POST",
    body: await request.formData(),
    credentials: "include",
  });
  if (res.redirected) {
    // The server issued a session cookie and sent us to /machines —
    // continue client-side so the SPA boots authenticated.
    if (readPendingLink()) {
      throw redirect(postLoginPath());
    }
    const url = new URL(res.url);
    throw redirect(url.pathname + url.search);
  }
  const data = (await res.json()) as { success?: boolean; message?: string };
  if (data && data.success === false) {
    return data;
  }
  throw new Error("Login failed with an unexpected response");
}

export default function Page({ loaderData, actionData }: Route.ComponentProps) {
  const { isCookieSecureEnabled, isOidcConnectorEnabled, oidcErrorCodes, urlState } = loaderData;
  const { passkeyEnabled, linkLoginEnabled, approvingLink } = loaderData;
  const [linking, setLinking] = useState(false);

  const [showCookieWarning, setShowCookieWarning] = useState(false);
  const [params] = useSearchParams();
  const { pause } = useLiveData();
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [cancelCount, setCancelCount] = useState(0);
  const passkeyButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // This page does NOT need stale while revalidate logic
    pause();

    if (isCookieSecureEnabled && window.location.protocol !== "https:") {
      setShowCookieWarning(true);
    }
  });

  useEffect(() => {
    // State is a one time thing, we need to remove it after it has
    // Been consumed to prevent logic loops.
    if (urlState !== null) {
      const searchParams = new URLSearchParams(params);
      searchParams.delete("s");

      // Replacing because it's not a navigation, just a cleanup of the URL
      // We can't use the useSearchParams method since it revalidates
      // Which will trigger a full reload
      const newUrl = searchParams.toString()
        ? `{${window.location.pathname}?${searchParams.toString()}`
        : window.location.pathname;

      window.history.replaceState(null, "", newUrl);
    }
  }, [urlState, params]);

  if (urlState === "logout") {
    return <Logout />;
  }

  if (linking) {
    return (
      <div className="flex min-h-dvh w-full items-center justify-center p-4">
        <Card className="max-w-md">
          <LinkPanel
            onApproved={() => window.location.assign(`${__PREFIX__}/machines`)}
            onBack={() => setLinking(false)}
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh w-full items-center justify-center p-4">
      <div className="w-full max-w-md">
        {urlState?.startsWith("error_") ? (
          <OidcErrorNotice code={urlState} />
        ) : oidcErrorCodes.includes("discovery_failed") ? (
          <OidcDiscoveryFailedNotice />
        ) : oidcErrorCodes.length > 0 ? (
          <OidcConfigErrorNotice errors={oidcErrorCodes} />
        ) : showCookieWarning ? (
          <Card className="mb-4 max-w-md border border-red-500">
            <div className="flex items-center justify-between gap-4">
              <Card.Title className="text-red-500">Configuration Issue</Card.Title>
              <AlertCircle className="mb-2 h-6 w-6 text-red-500" />
            </div>
            {showCookieWarning ? (
              <Card.Text className="text-sm">
                Headplane is configured to use secure cookies, but this site is being served over an
                insecure connection and login will not work correctly.{" "}
                <Link
                  external
                  styled
                  to="https://headplane.net/configuration/common-issues#issue-logging-in-does-not-do-anything"
                >
                  Learn more.
                </Link>
              </Card.Text>
            ) : undefined}
          </Card>
        ) : undefined}
        <Card className="max-w-md">
          <Card.Title>Welcome to Headplane</Card.Title>
          {approvingLink ? (
            <Card.Text className="mb-4 font-medium">
              Sign in on this phone first, then you can approve the other device.
            </Card.Text>
          ) : undefined}
          <Form method="POST">
            <Card.Text>
              Enter an API key to authenticate with Headplane. You can generate one by running{" "}
              <Code>headscale apikeys create</Code> in your terminal.
            </Card.Text>
            <Input
              className="mt-8 mb-2"
              required
              label="API Key"
              labelHidden
              name="api_key"
              placeholder="API Key"
              type="password"
            />
            {actionData?.success === false ? (
              <Card.Text className="mb-2 text-sm text-red-600 dark:text-red-300">
                {actionData.message}
              </Card.Text>
            ) : undefined}
            <Button className="w-full" type="submit" variant="heavy">
              Sign In
            </Button>
          </Form>
          {passkeyEnabled ? (
            <>
              <div className="my-3 flex items-center gap-3 text-xs text-mist-400">
                <span className="h-px flex-1 bg-mist-200 dark:bg-mist-700" />
                or
                <span className="h-px flex-1 bg-mist-200 dark:bg-mist-700" />
              </div>
              <Button
                className="w-full"
                disabled={passkeyBusy}
                onClick={async () => {
                  setPasskeyBusy(true);
                  setPasskeyError(null);
                  try {
                    const result = await loginWithPasskey();
                    if (result === "ok") {
                      setCancelCount(0);
                      window.location.assign(`${__PREFIX__}${postLoginPath()}`);
                    } else if (result === "timeout") {
                      setCancelCount(0);
                      setPasskeyError("The passkey request timed out. Try again.");
                    } else if (result === "failed") {
                      setCancelCount(0);
                      setPasskeyError(
                        "Couldn't sign in with your passkey. Try again, or sign in another way.",
                      );
                    } else {
                      // Deliberate dismiss: stay quiet the first time, but a
                      // repeat suggests the device found no passkey at all.
                      const next = cancelCount + 1;
                      setCancelCount(next);
                      if (next >= 2) {
                        setPasskeyError(
                          "No passkey was used. If yours is on another phone, choose “Sign in with another phone”. Otherwise sign in with your API key and add one under Settings → Passkeys.",
                        );
                      }
                    }
                  } catch (error) {
                    setCancelCount(0);
                    setPasskeyError(
                      error instanceof Error ? error.message : "Passkey sign-in failed.",
                    );
                  } finally {
                    setPasskeyBusy(false);
                    // The OS sheet steals focus; hand it back so keyboard
                    // users don't lose their place.
                    passkeyButtonRef.current?.focus();
                  }
                }}
                ref={passkeyButtonRef}
                variant="light"
              >
                {passkeyBusy ? "Waiting for passkey…" : "Sign in with passkey"}
              </Button>
              <Card.Text className="mt-2 text-xs text-mist-500">
                Use Touch ID, Windows Hello, or your phone — register a passkey in Settings after
                signing in.
              </Card.Text>
              {passkeyError ? (
                <Card.Text className="mt-2 text-sm text-red-600 dark:text-red-300">
                  {passkeyError}
                </Card.Text>
              ) : undefined}
            </>
          ) : undefined}
          {linkLoginEnabled ? (
            <Button className="mt-2 w-full" onClick={() => setLinking(true)} variant="light">
              Sign in with another phone
            </Button>
          ) : undefined}
          {isOidcConnectorEnabled ? (
            <RouterLink to="/oidc/start" prefetch="none" reloadDocument>
              <Button className="mt-2 w-full" disabled={oidcErrorCodes.length > 0} variant="light">
                Single Sign-On
              </Button>
            </RouterLink>
          ) : undefined}
        </Card>
      </div>
    </div>
  );
}
