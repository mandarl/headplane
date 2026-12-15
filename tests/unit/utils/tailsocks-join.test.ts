import { describe, expect, test } from "vitest";

import { formatCountdown, tailsocksHostedBase, tailsocksJoinLink } from "~/utils/tailsocks-join";

describe("tailsocksJoinLink", () => {
  test("carries the server and key as query parameters", () => {
    const link = tailsocksJoinLink("https://ts.example.com", "hskey-auth-abc_DEF-123");
    expect(link).toBe(
      "tailsocks://join?server=https%3A%2F%2Fts.example.com&key=hskey-auth-abc_DEF-123",
    );
    const url = new URL(link);
    expect(url.searchParams.get("server")).toBe("https://ts.example.com");
    expect(url.searchParams.get("key")).toBe("hskey-auth-abc_DEF-123");
  });

  test("drops a trailing slash from the server", () => {
    expect(
      new URL(tailsocksJoinLink("https://ts.example.com/", "k")).searchParams.get("server"),
    ).toBe("https://ts.example.com");
  });
});

describe("updates", () => {
  test("adds where the app checks for updates, when Headplane hosts it", () => {
    const base = tailsocksHostedBase("https://hp.example.com", "/admin");
    expect(base).toBe("https://hp.example.com/admin/api/tailsocks");
    const url = new URL(tailsocksJoinLink("https://ts.example.com", "k", base));
    expect(url.searchParams.get("updates")).toBe(base);
  });

  test("leaves it out otherwise", () => {
    expect(
      new URL(tailsocksJoinLink("https://ts.example.com", "k")).searchParams.has("updates"),
    ).toBe(false);
  });
});

describe("formatCountdown", () => {
  test("formats minutes and seconds", () => {
    expect(formatCountdown(10 * 60 * 1000)).toBe("10:00");
    expect(formatCountdown(65_001)).toBe("1:06");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});
