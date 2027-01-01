import { isNoExpiry, type PopulatedNode } from "./node-info";

/** One thing on the tailnet that probably needs a person. */
export interface Warning {
  /** Names the warning and what it is about; what dismissing it remembers. */
  key: string;
  severity: "problem" | "notice";
  title: string;
  detail: string;
  /** Where to act on it, and the words for the link. */
  to: string;
  action: string;
}

const EXPIRY_NOTICE_DAYS = 14;
/** Tailscale's stable minors are even, so this is about five releases. */
const MINORS_BEHIND = 10;

function parseVersion(node: PopulatedNode): [number, number] | undefined {
  const match = /^(\d+)\.(\d+)/.exec(node.hostInfo?.IPNVersion ?? "");
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

interface Prefix {
  start: number;
  bits: number;
}

export function parseIpv4Prefix(cidr: string): Prefix | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr);
  if (!match) return undefined;
  const [a, b, c, d, bits] = match.slice(1).map(Number);
  if ([a, b, c, d].some((octet) => octet > 255) || bits > 32) return undefined;
  const size = 2 ** (32 - bits);
  const address = a * 2 ** 24 + b * 2 ** 16 + c * 2 ** 8 + d;
  return { start: Math.floor(address / size) * size, bits };
}

/** Whether `inner` is a strictly narrower part of `outer`. */
function contains(outer: Prefix, inner: Prefix) {
  return (
    outer.bits < inner.bits &&
    inner.start >= outer.start &&
    inner.start < outer.start + 2 ** (32 - outer.bits)
  );
}

function list(names: string[]) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function findWarnings(
  nodes: PopulatedNode[],
  agentNodeKey?: string,
  now = Date.now(),
): Warning[] {
  const warnings: Warning[] = [];
  const devices = nodes.filter((node) => node.nodeKey !== agentNodeKey);

  for (const node of devices) {
    const to = `/machines/${node.id}`;
    if (node.expired) {
      warnings.push({
        key: `expired:${node.id}:${node.expiry}`,
        severity: "problem",
        title: `${node.givenName}'s key has expired`,
        detail: "It is off the network until someone signs in on it again.",
        to,
        action: "Open machine",
      });
    } else if (!isNoExpiry(node.expiry)) {
      const days = Math.ceil((new Date(node.expiry!).getTime() - now) / 86_400_000);
      if (days <= EXPIRY_NOTICE_DAYS) {
        warnings.push({
          key: `expiring:${node.id}:${node.expiry}`,
          severity: "notice",
          title: `${node.givenName}'s key expires in ${days === 1 ? "1 day" : `${days} days`}`,
          detail: "Sign in on it again before then to keep it connected.",
          to,
          action: "Open machine",
        });
      }
    }

    const { subnetApprovedRoutes, subnetWaitingRoutes, exitApproved, exitRoutes } =
      node.customRouting;
    if (!node.online && !node.expired) {
      const serves = [
        ...subnetApprovedRoutes,
        ...(exitApproved && exitRoutes.length > 0 ? ["exit node traffic"] : []),
      ];
      if (serves.length > 0) {
        warnings.push({
          key: `router-offline:${node.id}`,
          severity: "problem",
          title: `${node.givenName} is offline`,
          detail: `Other devices rely on it for ${list(serves)}.`,
          to,
          action: "Open machine",
        });
      }
    }
    if (subnetWaitingRoutes.length > 0) {
      warnings.push({
        key: `routes-waiting:${node.id}:${subnetWaitingRoutes.toSorted().join(",")}`,
        severity: "notice",
        title: `${node.givenName} offers routes nobody approved`,
        detail: `${list(subnetWaitingRoutes)} cannot be reached through it yet.`,
        to,
        action: "Review routes",
      });
    }
  }

  const exitNodes = devices.filter((node) => node.customRouting.exitRoutes.length > 0);
  if (exitNodes.length > 0 && !exitNodes.some((node) => node.customRouting.exitApproved)) {
    warnings.push({
      key: `no-exit-node:${exitNodes
        .map((node) => node.id)
        .toSorted()
        .join(",")}`,
      severity: "notice",
      title: "No exit node is approved",
      detail: `${list(exitNodes.map((node) => node.givenName))} ${
        exitNodes.length === 1 ? "offers" : "offer"
      } to be one.`,
      to: "/exit-nodes",
      action: "Choose exit nodes",
    });
  }

  // Equal prefixes are failover, which is deliberate. A narrower one inside
  // another device's takes that part of the traffic away from it.
  const served = devices.flatMap((node) =>
    node.customRouting.subnetApprovedRoutes.flatMap((cidr) => {
      const prefix = parseIpv4Prefix(cidr);
      return prefix ? [{ node, cidr, prefix }] : [];
    }),
  );
  for (const outer of served) {
    for (const inner of served) {
      if (outer.node.id === inner.node.id || !contains(outer.prefix, inner.prefix)) continue;
      warnings.push({
        key: `overlap:${outer.node.id}:${outer.cidr}:${inner.node.id}:${inner.cidr}`,
        severity: "notice",
        title: `${inner.cidr} goes through ${inner.node.givenName}`,
        detail: `${outer.node.givenName} serves it too, as part of ${outer.cidr}, but the narrower route wins.`,
        to: `/machines/${inner.node.id}`,
        action: "Review routes",
      });
    }
  }

  const versions = devices.flatMap((node) => {
    const version = parseVersion(node);
    return version ? [{ node, version }] : [];
  });
  const newest = versions.reduce<[number, number]>(
    (best, { version }) =>
      version[0] > best[0] || (version[0] === best[0] && version[1] > best[1]) ? version : best,
    [0, 0],
  );
  const old = versions.filter(
    ({ version }) => version[0] < newest[0] || newest[1] - version[1] >= MINORS_BEHIND,
  );
  if (old.length > 0) {
    warnings.push({
      key: `outdated:${newest.join(".")}:${old
        .map(({ node }) => node.id)
        .toSorted()
        .join(",")}`,
      severity: "notice",
      title: `${old.length === 1 ? "1 device runs" : `${old.length} devices run`} an old Tailscale`,
      detail: `${list(
        old.map(({ node, version }) => `${node.givenName} (${version.join(".")})`),
      )}. The newest here is ${newest.join(".")}.`,
      to: "/machines",
      action: "See versions",
    });
  }

  return warnings.toSorted((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "problem" ? -1 : 1,
  );
}
