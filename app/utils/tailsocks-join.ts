// MARK: TailSocks join links
//
// A `tailsocks://join` link carries a Headscale server and a single-use
// pre-auth key. TailSocks opens it as a confirmation sheet and signs the phone
// in only after a tap there, so the link alone changes nothing.

/** How long the key behind a join link lasts. */
export const JOIN_KEY_MINUTES = 10;

export function tailsocksJoinLink(server: string, key: string): string {
  const params = new URLSearchParams({ server: server.replace(/\/+$/, ""), key });
  return `tailsocks://join?${params.toString()}`;
}

/** "9:05" for a countdown; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
