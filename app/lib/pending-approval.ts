// MARK: Resuming an approval after sign-in
//
// A phone that scans an approval QR may itself be signed out. The code is
// parked in sessionStorage while it signs in, then the login page returns to
// the approval page it came from.

const KEY = "hp_pending_approval";

// How long the code behind each approval page can still be used.
const TTL_MS = {
  "/link": 2 * 60 * 1000,
  "/approve-device": 15 * 60 * 1000,
} as const;

export type ApprovalPath = keyof typeof TTL_MS;

interface Pending {
  path: ApprovalPath;
  code: string;
}

export function savePendingApproval(path: ApprovalPath, code: string): void {
  sessionStorage.setItem(KEY, JSON.stringify({ path, code, savedAt: Date.now() }));
}

export function clearPendingApproval(): void {
  sessionStorage.removeItem(KEY);
}

function readPending(): Pending | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as {
      path?: unknown;
      code?: unknown;
      savedAt?: unknown;
    } | null;
    if (
      (raw?.path === "/link" || raw?.path === "/approve-device") &&
      typeof raw.code === "string" &&
      typeof raw.savedAt === "number" &&
      Date.now() - raw.savedAt < TTL_MS[raw.path]
    ) {
      return { path: raw.path, code: raw.code };
    }
  } catch {
    // Corrupt entry: treat as absent.
  }
  return null;
}

/** The code waiting for this approval page, if any. */
export function pendingCode(path: ApprovalPath): string | null {
  const pending = readPending();
  return pending?.path === path ? pending.code : null;
}

export function hasPendingApproval(): boolean {
  return readPending() !== null;
}

/** Where a completed sign-in should land. */
export function postLoginPath(): string {
  return readPending()?.path ?? "/machines";
}
