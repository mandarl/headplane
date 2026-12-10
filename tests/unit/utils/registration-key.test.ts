import { expect, test } from "vitest";

import { cleanRegistrationKey, isRegistrationKey } from "~/utils/registration-key";

const random = "0123456789abcdef01234567";
const authReq = `hskey-authreq-${random}`;

test.each([
  ["new key", authReq, authReq],
  ["new key with whitespace", ` ${authReq}\n`, authReq],
  ["whole command", `headscale auth register --auth-id ${authReq} --user USERNAME`, authReq],
  ["pre-0.29 key", `${random} `, random],
])("accepts a %s", (_, pasted, key) => {
  expect(cleanRegistrationKey(pasted)).toBe(key);
  expect(isRegistrationKey(key)).toBe(true);
});

test.each([
  "",
  "hskey-authreq-",
  authReq.slice(0, -1),
  `${authReq}0`,
  `${random}0`,
  `nodekey:${random}`,
])("rejects %j", (pasted) => {
  expect(isRegistrationKey(cleanRegistrationKey(pasted))).toBe(false);
});
