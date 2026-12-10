import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  clearPendingLink,
  describeUserAgent,
  postLoginPath,
  readPendingLink,
  savePendingLink,
} from "~/lib/link-login";

describe("pending link across sign-in", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("sign-in returns to the approval page only while a code is pending", () => {
    expect(postLoginPath()).toBe("/machines");
    savePendingLink("abc");
    expect(readPendingLink()).toBe("abc");
    expect(postLoginPath()).toBe("/link");
    clearPendingLink();
    expect(postLoginPath()).toBe("/machines");
  });

  test("a stale or corrupt code is ignored", () => {
    savePendingLink("abc");
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(postLoginPath()).toBe("/machines");
    sessionStorage.setItem("hp_pending_link", "{nope");
    expect(readPendingLink()).toBeNull();
  });
});

test.each([
  [
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
    "Chrome on Android",
  ],
  [
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36",
    "Samsung Internet on Android",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    "Safari on iPhone",
  ],
  ["curl/8", "Unknown device"],
])("describeUserAgent(%s)", (ua, want) => {
  expect(describeUserAgent(ua)).toBe(want);
});
