import { describe, expect, test } from "vitest";

import {
  allowsEverything,
  applyTemplate,
  parsePolicy,
  policyTemplates,
} from "~/utils/policy-templates";

const template = (id: string) => policyTemplates.find((t) => t.id === id)!;
const values = { source: "100.64.0.4", network: "192.168.1.0/24", device: "tag:server" };

const POLICY = `{
  "tagOwners": { "tag:phone": ["me@"] },
  "acls": [
    // Members keep "full" access // really
    { "action": "accept", "src": ["autogroup:member"], "dst": ["*:*"] }
    // tag:phone is never a src: don't add one.
  ],
  "ssh": [{ "action": "accept", "users": ["root"], },],
}
`;

describe("policy templates", () => {
  test.each(policyTemplates.map((t) => t.id))("%s keeps what was there", (id) => {
    const before = parsePolicy(POLICY);
    const next = applyTemplate(template(id), POLICY, values);
    const after = parsePolicy(next);
    expect(after.ssh).toEqual(before.ssh);
    expect(after.tagOwners).toEqual(before.tagOwners);
    expect((after.acls as unknown[])[0]).toEqual((before.acls as unknown[])[0]);
    expect(next).toContain(`// Members keep "full" access // really`);
    expect(next).toContain("// tag:phone is never a src: don't add one.");
  });

  test.each(policyTemplates.map((t) => t.id))("%s works on an empty policy", (id) => {
    for (const source of ["", "{}", '{ "acls": [], "grants": [] }']) {
      expect(() => applyTemplate(template(id), source, values)).not.toThrow();
    }
  });

  test("appends the rule last", () => {
    const acls = parsePolicy(applyTemplate(template("network"), POLICY, values)).acls as unknown[];
    expect(acls).toHaveLength(2);
    expect(acls[1]).toEqual({
      action: "accept",
      src: ["100.64.0.4"],
      dst: ["192.168.1.0/24:*"],
    });
  });

  test("handles Windows line endings", () => {
    const next = applyTemplate(template("own"), POLICY.replaceAll("\n", "\r\n"), values);
    expect(parsePolicy(next).acls).toHaveLength(2);
  });

  test("refuses a broken policy", () => {
    expect(() => applyTemplate(template("own"), '{ "acls": [', values)).toThrow();
    expect(() => applyTemplate(template("own"), '{ "acls": "no" }', values)).toThrow();
  });

  test("knows when a policy is already wide open", () => {
    expect(allowsEverything(parsePolicy(POLICY))).toBe(true);
    expect(allowsEverything({})).toBe(true);
    expect(allowsEverything({ acls: [] })).toBe(false);
  });
});
