// MARK: TailSocks join links
//
// A `tailsocks://join` link carries a Headscale server and a single-use
// pre-auth key. TailSocks opens it as a confirmation sheet and signs the phone
// in only after a tap there, so the link alone changes nothing.

/** How long the key behind a join link lasts. */
export const JOIN_KEY_MINUTES = 10;

/**
 * The join link. `updates`, when Headplane hosts the TailSocks APK, is where
 * the app checks for its own updates from then on.
 */
export function tailsocksJoinLink(server: string, key: string, updates?: string): string {
  const params = new URLSearchParams({ server: server.replace(/\/+$/, ""), key });
  if (updates) params.set("updates", updates.replace(/\/+$/, ""));
  return `tailsocks://join?${params.toString()}`;
}

/** Where this Headplane hosts TailSocks: its releases API and APK downloads. */
export function tailsocksHostedBase(origin: string, prefix: string): string {
  return `${origin}${prefix}/api/tailsocks`;
}

/** "9:05" for a countdown; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
