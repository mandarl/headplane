// Headscale 0.29+ prints `hskey-authreq-` plus 24 characters; older versions
// print a bare 24-character key.
const AUTH_REQUEST_KEY = /hskey-authreq-[\w-]{24}(?![\w-])/;
const REGISTRATION_KEY = /^(hskey-authreq-)?[\w-]{24}$/;

/**
 * Tidies a pasted key. Headscale shows the new key inside a full
 * `headscale auth register` command, so accept that whole line too.
 */
export function cleanRegistrationKey(input: string): string {
  return input.match(AUTH_REQUEST_KEY)?.[0] ?? input.trim();
}

/** The last few characters, short enough to compare across two screens. */
export function registrationKeyHint(key: string): string {
  return key.slice(-4);
}

export function isRegistrationKey(key: string): boolean {
  return REGISTRATION_KEY.test(key);
}
