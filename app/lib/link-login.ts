// MARK: Sign in with another phone
//
// Client half of /api/v1/link-login/*. The signed-out device starts a
// request, shows `code` as a QR and polls with `secret`; a signed-in device
// opens the QR link (/link#<code>) and decides. The code rides in the URL
// fragment so it never reaches proxy logs.
import { apiFetch } from "~/lib/api";

export interface LinkRequest {
  code: string;
  secret: string;
  number: string;
  expiresIn: number;
}

export interface LinkDetails {
  number: string;
  userAgent: string;
  expiresIn: number;
}

export type LinkStatus = "pending" | "approved" | "denied" | "expired";

function post(action: string, body: Record<string, unknown> = {}): Promise<Response> {
  return apiFetch(`/link-login/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function errorFrom(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return new Error(typeof body?.error === "string" ? body.error : fallback);
}

export async function startLinkRequest(): Promise<LinkRequest> {
  const res = await post("start");
  if (!res.ok) {
    throw await errorFrom(res, "Could not start the sign-in request.");
  }
  return (await res.json()) as LinkRequest;
}

export async function pollLinkRequest(secret: string): Promise<LinkStatus> {
  const res = await post("poll", { secret });
  if (!res.ok) {
    throw await errorFrom(res, "Could not check the sign-in request.");
  }
  return ((await res.json()) as { status: LinkStatus }).status;
}

/** Best effort: an abandoned request expires by itself anyway. */
export function cancelLinkRequest(secret: string): void {
  void post("cancel", { secret }).catch(() => {});
}

/** Details of a pending request, or why they are unavailable. */
export async function getLinkDetails(
  code: string,
): Promise<LinkDetails | "signed-out" | "expired"> {
  const res = await post("details", { code });
  if (res.status === 401) return "signed-out";
  if (res.status === 404) return "expired";
  if (!res.ok) {
    throw await errorFrom(res, "Could not load the sign-in request.");
  }
  return (await res.json()) as LinkDetails;
}

export async function decideLinkRequest(
  code: string,
  approve: boolean,
): Promise<"ok" | "signed-out" | "expired"> {
  const res = await post("decide", { code, approve });
  if (res.status === 401) return "signed-out";
  if (res.status === 404) return "expired";
  if (!res.ok) {
    throw await errorFrom(res, "Could not send your answer.");
  }
  return "ok";
}

export function linkUrl(code: string): string {
  return `${window.location.origin}${__PREFIX__}/link#${code}`;
}

// MARK: Resuming after sign-in
//
// The approving phone may itself be signed out. The code is parked in
// sessionStorage while it signs in, then the login page returns to /link.

const PENDING_KEY = "hp_pending_link";
const PENDING_TTL_MS = 2 * 60 * 1000;

export function savePendingLink(code: string): void {
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ code, savedAt: Date.now() }));
}

export function clearPendingLink(): void {
  sessionStorage.removeItem(PENDING_KEY);
}

export function readPendingLink(): string | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? "null") as {
      code?: unknown;
      savedAt?: unknown;
    } | null;
    if (typeof raw?.code === "string" && typeof raw.savedAt === "number") {
      if (Date.now() - raw.savedAt < PENDING_TTL_MS) {
        return raw.code;
      }
    }
  } catch {
    // Corrupt entry: treat as absent.
  }
  return null;
}

/** Where a completed sign-in should land. */
export function postLoginPath(): string {
  return readPendingLink() ? "/link" : "/machines";
}

/** "Chrome on Android" from a user agent. A hint for humans, not a check. */
export function describeUserAgent(ua: string): string {
  const pick = (table: [RegExp, string][]) => table.find(([re]) => re.test(ua))?.[1];
  const browser = pick([
    [/SamsungBrowser/, "Samsung Internet"],
    [/Edg/, "Edge"],
    [/Firefox|FxiOS/, "Firefox"],
    [/Chrome|CriOS/, "Chrome"],
    [/Safari/, "Safari"],
  ]);
  const os = pick([
    [/Android/, "Android"],
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Windows/, "Windows"],
    [/Mac OS X/, "Mac"],
    [/CrOS/, "ChromeOS"],
    [/Linux/, "Linux"],
  ]);
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}
