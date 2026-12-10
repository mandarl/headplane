import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  clearPendingApproval,
  hasPendingApproval,
  pendingCode,
  postLoginPath,
  savePendingApproval,
} from "~/lib/pending-approval";

const MINUTE = 60 * 1000;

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

test("sign-in returns to the approval page that was waiting", () => {
  expect(postLoginPath()).toBe("/machines");
  savePendingApproval("/approve-device", "abc");
  expect(postLoginPath()).toBe("/approve-device");
  expect(pendingCode("/approve-device")).toBe("abc");
  expect(pendingCode("/link")).toBeNull();
  clearPendingApproval();
  expect(hasPendingApproval()).toBe(false);
});

test("each code expires with the request it belongs to", () => {
  savePendingApproval("/link", "abc");
  vi.advanceTimersByTime(2 * MINUTE);
  expect(postLoginPath()).toBe("/machines");

  savePendingApproval("/approve-device", "abc");
  vi.advanceTimersByTime(14 * MINUTE);
  expect(postLoginPath()).toBe("/approve-device");
  vi.advanceTimersByTime(MINUTE);
  expect(postLoginPath()).toBe("/machines");
});

test("a corrupt or unknown entry is ignored", () => {
  sessionStorage.setItem("hp_pending_approval", "{nope");
  expect(hasPendingApproval()).toBe(false);
  sessionStorage.setItem(
    "hp_pending_approval",
    JSON.stringify({ path: "https://evil.example", code: "abc", savedAt: Date.now() }),
  );
  expect(postLoginPath()).toBe("/machines");
});
