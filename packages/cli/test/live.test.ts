import { expect, test } from "bun:test";
import { credentials, ownedKeys, validateEnvironment, workerOrigin } from "../../../scripts/live/cloud";

test("live setup requires both pairs of R2 credentials before provisioning", () => {
  const env = Object.fromEntries(credentials.map(key => [key, "a".repeat(32)]));
  validateEnvironment(env);
  for (const name of credentials) {
    expect(() => validateEnvironment({ ...env, [name]: "" })).toThrow(name);
  }
  expect(() => validateEnvironment({ ...env, CLOUDFLARE_ACCOUNT_ID: "bad" })).toThrow("ACCOUNT_ID");
});

test("live deployment uses only the matching workers.dev origin", () => {
  const url = "https://cl-live-abc-d.test.workers.dev";
  expect(workerOrigin("uploaded\n│    " + url + "\n", "cl-live-abc-d")).toBe(url);
  expect(() => workerOrigin(url, "cl-live-abc-m")).toThrow();
  expect(() => workerOrigin("http://cl-live-abc-d.test.workers.dev", "cl-live-abc-d")).toThrow();
});

test("live cleanup refuses to delete objects outside the generated Show", () => {
  const key = "s-12345678/_versions/op/show.toml";
  expect(ownedKeys([])).toEqual([]);
  expect(ownedKeys([{ key }], "s-12345678")).toEqual([key]);
  expect(() => ownedKeys([{ key }])).toThrow();
  expect(() => ownedKeys([{ key }, { key: "s-12345678-other/audio.mp3" }], "s-12345678")).toThrow();
});
