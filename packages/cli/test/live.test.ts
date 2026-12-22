import { expect, test } from "bun:test";
import {
  Installation,
  liveMode,
  allKeys,
  credentials,
  ownedKeys,
  validateEnvironment,
  workerOrigin,
} from "../../../scripts/live/cloud";

test("live setup requires both pairs of R2 credentials before provisioning", () => {
  const env = Object.fromEntries(credentials.map((key) => [key, "a".repeat(32)]));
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

test("live cleanup checks both prefixes through the last page before deleting", async () => {
  const a = "s-01234567",
    b = "s-12345678";
  const pages = [[{ key: a + "/" }], [{ key: b + "/feed.xml" }], []];
  expect(await allKeys(async () => pages.shift()!, a, b)).toEqual([a + "/", b + "/feed.xml"]);
  await expect(allKeys(async (after) => [{ key: after ? "s-99999999/" : a + "/" }], a, b)).rejects.toThrow("Unexpected");
  await expect(allKeys(async () => [{ key: a + "/" }], a, b)).rejects.toThrow("advance");
});

test("live modes are explicit and mutually exclusive", () => {
  expect(liveMode([])).toBe("smoke");
  expect(liveMode(["--scale"])).toBe("scale");
  expect(liveMode(["--recovery"])).toBe("recovery");
  expect(() => liveMode(["--recovery", "--scale"])).toThrow();
  expect(() => liveMode(["--other"])).toThrow();
});

test("interrupted cleanup retries only surviving buckets and validates both inventories first", async () => {
  const run = new Installation("unused");
  run.show = "s-12345678";
  run.second = "s-00000001";
  run.interrupted = true;
  expect(() => run.check()).toThrow("Interrupted");
  const buckets = new Set([run.management, run.delivery]);
  for (const name of buckets) run.buckets.add(name);
  const deleted: string[] = [];
  let foreign = true,
    fail = true;
  Object.assign(run, {
    async cf(...args: string[]) {
      const op = args.slice(0, 3).join(" ");
      if (op === "r2 buckets list") return JSON.stringify({ buckets: Array.from(buckets, (name) => ({ name })) });
      if (op === "r2 objects list") return JSON.stringify(foreign && args[4] === run.delivery ? [{ key: "foreign/key" }] : []);
      if (op === "r2 buckets delete") {
        const name = args[3]!;
        if (fail && name === run.delivery) throw Error("retry");
        deleted.push(name);
        buckets.delete(name);
        return "";
      }
      if (args[0] === "workers" || args[0] === "durable-objects") return "[]";
      throw Error("unexpected operation");
    },
  });
  await expect(run.cleanup()).rejects.toThrow("Unexpected");
  expect(deleted).toEqual([]);
  foreign = false;
  await expect(run.cleanup()).rejects.toThrow("retry");
  fail = false;
  await run.cleanup();
  expect(deleted).toEqual([run.management, run.delivery]);
});
