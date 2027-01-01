// Adds rules to a HuJSON policy without touching the rest of the text: the
// comments in a policy are often the only record of why a rule is there.

type Token = { at: number; end: number; text: string };

/** Structural tokens and strings, with comments and whitespace left out. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
    } else if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) throw new Error("The policy has a comment that never ends.");
      i = end + 2;
    } else if (ch === '"') {
      const at = i++;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      if (i >= source.length) throw new Error("The policy has text that never ends.");
      tokens.push({ at, end: ++i, text: source.slice(at, i) });
    } else if (/[{}[\],:]/.test(ch)) {
      tokens.push({ at: i, end: i + 1, text: ch });
      i++;
    } else if (/\s/.test(ch)) {
      i++;
    } else {
      const at = i;
      while (i < source.length && !/[\s{}[\],:"/]/.test(source[i])) i++;
      if (i === at) throw new Error("The policy is not valid HuJSON.");
      tokens.push({ at, end: i, text: source.slice(at, i) });
    }
  }
  return tokens;
}

/** Reads HuJSON. Throws when it is not valid. */
export function parsePolicy(source: string): Record<string, unknown> {
  if (source.trim() === "") return {};
  const tokens = tokenize(source);
  const json = tokens
    .filter((token, i) => token.text !== "," || !["}", "]"].includes(tokens[i + 1]?.text ?? ""))
    .map((token) => token.text)
    .join(" ");
  const value: unknown = JSON.parse(json);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The policy is not an object.");
  }
  return value as Record<string, unknown>;
}

/** Index of the token closing the bracket at `open`. */
function closing(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if ("{[".includes(tokens[i].text)) depth++;
    if ("}]".includes(tokens[i].text) && --depth === 0) return i;
  }
  throw new Error("The policy has a bracket that never closes.");
}

function indent(text: string, by: string) {
  return text
    .split("\n")
    .map((line) => by + line)
    .join("\n");
}

/** Appends `text` as the last entry of the object or array tokens[open..close]. */
function append(source: string, tokens: Token[], open: number, close: number, text: string) {
  const last = tokens[close - 1];
  const empty = close - 1 === open;
  const comma = empty || last.text === "," ? "" : ",";
  // The comma goes right behind the last entry, the new one behind any
  // comments that follow it.
  const head = source.slice(0, last.end) + comma;
  const between = source.slice(last.end, tokens[close].at).trimEnd();
  const lineStart = source.lastIndexOf("\n", tokens[close].at) + 1;
  const closeIndent = /^[ \t]*/.exec(source.slice(lineStart, tokens[close].at))?.[0] ?? "";
  return `${head}${between}\n${indent(text, `${closeIndent}  `)}\n${closeIndent}${source.slice(tokens[close].at)}`;
}

/** The value tokens of a top-level key: where its bracket opens. */
function findKey(tokens: Token[], key: string): number | undefined {
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (depth === 1 && tokens[i].text === JSON.stringify(key) && tokens[i + 1]?.text === ":") {
      return i + 2;
    }
    if ("{[".includes(tokens[i].text)) depth++;
    if ("}]".includes(tokens[i].text)) depth--;
  }
  return undefined;
}

/** Adds one entry to the top-level array `key`, creating the array if needed. */
function addToList(source: string, key: string, entry: unknown, comment: string): string {
  const base = source.trim() === "" ? "{\n}\n" : source;
  const tokens = tokenize(base);
  const text = `// ${comment}\n${JSON.stringify(entry, null, 2)}`;
  const at = findKey(tokens, key);
  if (at === undefined) {
    return append(base, tokens, 0, closing(tokens, 0), `"${key}": [\n${indent(text, "  ")}\n]`);
  }
  if (tokens[at].text !== "[") throw new Error(`"${key}" in the policy is not a list.`);
  return append(base, tokens, at, closing(tokens, at), text);
}

interface AclRule {
  action?: string;
  src?: string[];
  dst?: string[];
}

/** Whether a rule already lets every member device reach everything. */
export function allowsEverything(policy: Record<string, unknown>): boolean {
  // No rules at all means Headscale allows everything.
  if (policy.acls === undefined && policy.grants === undefined) return true;
  const acls = Array.isArray(policy.acls) ? (policy.acls as AclRule[]) : [];
  return acls.some(
    (rule) =>
      rule.src?.some((src) => src === "*" || src === "autogroup:member") &&
      rule.dst?.includes("*:*"),
  );
}

export interface PolicyTemplate {
  id: string;
  title: string;
  description: string;
  /** What to ask for; each becomes a field. */
  fields: { id: "source" | "network" | "device"; label: string; placeholder: string }[];
  /** True when the template only widens access, so a wide-open policy makes it moot. */
  widens: boolean;
  apply: (source: string, values: Record<string, string>) => string;
}

export const policyTemplates: PolicyTemplate[] = [
  {
    id: "network",
    title: "Reach a home network",
    description: "Lets one device or tag use the addresses behind a subnet router.",
    fields: [
      { id: "source", label: "Who", placeholder: "100.64.0.4 or tag:phone" },
      { id: "network", label: "Network", placeholder: "192.168.1.0/24" },
    ],
    widens: true,
    apply: (source, { source: src, network }) =>
      addToList(
        source,
        "acls",
        { action: "accept", src: [src], dst: [`${network}:*`] },
        `${src} can reach ${network}`,
      ),
  },
  {
    id: "device",
    title: "Reach one device",
    description: "Lets one device or tag connect to another.",
    fields: [
      { id: "source", label: "Who", placeholder: "100.64.0.4 or tag:phone" },
      { id: "device", label: "Device", placeholder: "100.64.0.2 or tag:server" },
    ],
    widens: true,
    apply: (source, { source: src, device }) =>
      addToList(
        source,
        "acls",
        { action: "accept", src: [src], dst: [`${device}:*`] },
        `${src} can reach ${device}`,
      ),
  },
  {
    id: "own",
    title: "Reach your own devices",
    description: "Lets everyone connect to the devices they own, and nobody else's.",
    fields: [],
    widens: true,
    apply: (source) =>
      addToList(
        source,
        "acls",
        { action: "accept", src: ["autogroup:member"], dst: ["autogroup:self:*"] },
        "Everyone can reach their own devices",
      ),
  },
  {
    id: "exit",
    title: "Use exit nodes",
    description: "Lets everyone send their internet traffic through an approved exit node.",
    fields: [],
    widens: true,
    apply: (source) =>
      addToList(
        source,
        "acls",
        { action: "accept", src: ["autogroup:member"], dst: ["autogroup:internet:*"] },
        "Everyone can use exit nodes",
      ),
  },
  {
    id: "taildrive",
    title: "Share folders with Taildrive",
    description: "Lets your devices share folders, and read and write each other's.",
    fields: [],
    widens: false,
    apply: (source) =>
      addToList(
        addToList(
          source,
          "nodeAttrs",
          { target: ["autogroup:member"], attr: ["drive:share", "drive:access"] },
          "Taildrive: who can share and open folders",
        ),
        "grants",
        {
          src: ["autogroup:member"],
          dst: ["autogroup:self"],
          app: { "tailscale.com/cap/drive": [{ shares: ["*"], access: "rw" }] },
        },
        "Taildrive: full access to the folders on your own devices",
      ),
  },
];

/** Applies a template and checks that the result still parses. */
export function applyTemplate(
  template: PolicyTemplate,
  source: string,
  values: Record<string, string>,
): string {
  parsePolicy(source);
  const next = template.apply(source, values);
  parsePolicy(next);
  return next;
}
