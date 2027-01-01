import { describe, expect, test } from "vitest";

import { findWarnings, parseIpv4Prefix } from "~/utils/attention";
import type { PopulatedNode } from "~/utils/node-info";

const NOW = Date.parse("2027-01-01T00:00:00Z");

function node(id: string, over: Record<string, unknown> = {}, routing = {}): PopulatedNode {
  return {
    id,
    nodeKey: `nodekey:${id}`,
    givenName: `node-${id}`,
    online: true,
    expired: false,
    expiry: null,
    ...over,
    customRouting: {
      exitRoutes: [],
      exitApproved: false,
      subnetApprovedRoutes: [],
      subnetWaitingRoutes: [],
      ...routing,
    },
  } as unknown as PopulatedNode;
}

const kinds = (nodes: PopulatedNode[], agent?: string) =>
  findWarnings(nodes, agent, NOW).map((w) => w.key.split(":")[0]);

describe("findWarnings", () => {
  test("says nothing about a healthy tailnet", () => {
    expect(kinds([node("1"), node("2")])).toEqual([]);
  });

  test("puts expired keys before expiring ones, and ignores far-off expiry", () => {
    expect(
      kinds([
        node("1", { expiry: "2027-01-05T00:00:00Z" }),
        node("2", { expiry: "2026-12-01T00:00:00Z", expired: true }),
        node("3", { expiry: "2027-06-01T00:00:00Z" }),
      ]),
    ).toEqual(["expired", "expiring"]);
  });

  test("reports unapproved exit nodes once, and not when one is approved", () => {
    const offer = { exitRoutes: ["0.0.0.0/0", "::/0"] };
    expect(kinds([node("1", {}, offer), node("2", {}, offer)])).toEqual(["no-exit-node"]);
    expect(kinds([node("1", {}, offer), node("2", {}, { ...offer, exitApproved: true })])).toEqual(
      [],
    );
  });

  test("names the device whose narrower route wins", () => {
    const [warning, ...rest] = findWarnings(
      [
        node("2", {}, { subnetApprovedRoutes: ["192.168.0.0/23"] }),
        node("10", {}, { subnetApprovedRoutes: ["192.168.0.0/24", "192.168.200.0/21"] }),
      ],
      undefined,
      NOW,
    );
    expect(rest).toEqual([]);
    expect(warning.key).toBe("overlap:2:192.168.0.0/23:10:192.168.0.0/24");
    expect(warning.title).toContain("node-10");
  });

  test("treats equal routes as failover", () => {
    const same = { subnetApprovedRoutes: ["10.0.0.0/24"] };
    expect(kinds([node("1", {}, same), node("2", {}, same)])).toEqual([]);
  });

  test("reports offline routers and waiting routes", () => {
    expect(
      kinds([
        node("1", {}, { subnetWaitingRoutes: ["10.1.0.0/24"] }),
        node("2", { online: false }, { subnetApprovedRoutes: ["10.0.0.0/24"] }),
        node("3", { online: false }),
      ]),
    ).toEqual(["router-offline", "routes-waiting"]);
  });

  test("compares versions within the tailnet and leaves the agent out", () => {
    const v = (IPNVersion: string) => ({ hostInfo: { IPNVersion } });
    const nodes = [
      node("1", v("1.106.7-t1")),
      node("2", v("1.96.2")),
      node("3", v("1.98.0")),
      node("4", v("1.88.2")),
    ];
    const [warning] = findWarnings(nodes, "nodekey:4", NOW);
    expect(warning.key).toBe("outdated:1.106:2");
  });
});

test("parseIpv4Prefix masks host bits and rejects junk", () => {
  expect(parseIpv4Prefix("192.168.200.0/21")).toEqual(parseIpv4Prefix("192.168.207.9/21"));
  expect(parseIpv4Prefix("300.0.0.0/8")).toBeUndefined();
  expect(parseIpv4Prefix("fd00::/8")).toBeUndefined();
});
