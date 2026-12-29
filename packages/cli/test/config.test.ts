import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { feedUrlFor, listSecretProfiles, promptSecret, readConfig, readSecrets, resolveDeliveryBase, resolveProfile, setConfigValue, setSecret } from "../src/config";
import { initWorkspace } from "../src/workspace";

test("workspace configuration excludes credentials; credentials use a separate protected file", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-config-"));
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", "https://example.test");
    await setConfigValue(root, "account_id", "a".repeat(32));
    await setConfigValue(root, "management_bucket", "test-bucket");
    await expect(setConfigValue(root, "admin_token", "not-allowed")).rejects.toThrow();
    await expect(setConfigValue(root, "management_url", "http://example.test")).rejects.toThrow();
    const directory = join(root, "user-config", "castloop");
    await setSecret(directory, "admin_token", "private-token");
    await setSecret(directory, "r2_access_key_id", "test-id");
    expect((await readSecrets(directory, {})).admin_token).toBe("private-token");
    expect((await readSecrets(directory, { CASTLOOP_ADMIN_TOKEN: "override" })).admin_token).toBe("override");
    const overridden = await readSecrets(directory, { CASTLOOP_CLI_R2_ACCESS_KEY_ID: "override-id", CASTLOOP_CLI_R2_SECRET_ACCESS_KEY: "override-secret" });
    expect(overridden.r2_access_key_id).toBe("override-id");
    expect(overridden.r2_secret_access_key).toBe("override-secret");
    expect((await readConfig(root)).management_bucket).toBe("test-bucket");
    expect(await readFile(join(root, ".castloop", "config.toml"), "utf8")).not.toContain("private-token");
    if (process.platform !== "win32") expect((await stat(join(directory, "credentials.toml"))).mode & 0o777).toBe(0o600);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("secret prompt never echoes input and restores terminal mode on completion or cancellation", async () => {
  function terminal() {
    const input = new PassThrough(), output = new PassThrough();
    const modes: boolean[] = [], shown: string[] = [];
    Object.assign(input, { isTTY: true, isRaw: false, setRawMode(value: boolean) { modes.push(value); return this; } });
    Object.assign(output, { isTTY: true });
    output.on("data", chunk => shown.push(chunk.toString()));
    return { input, output, modes, shown, read: input as unknown as NodeJS.ReadStream, write: output as unknown as NodeJS.WriteStream };
  }
  const success = terminal();
  const answer = promptSecret("token", success.read, success.write);
  success.input.write(Buffer.from("secretX\x7f!\r"));
  expect(await answer).toBe("secret!");
  expect(success.shown.join("")).toBe("token: \n");
  expect(success.modes).toEqual([true, false]);

  for (const sequence of [Buffer.from([4]), Buffer.from([27, 91, 65])]) {
    const cancelled = terminal();
    const pending = promptSecret("token", cancelled.read, cancelled.write);
    cancelled.input.write(sequence);
    await expect(pending).rejects.toThrow("Cancelled");
    expect(cancelled.modes).toEqual([true, false]);
  }
  const ended = terminal();
  const pending = promptSecret("token", ended.read, ended.write);
  ended.input.end();
  await expect(pending).rejects.toThrow("Terminal input ended");
  expect(ended.modes).toEqual([true, false]);
  const broken = terminal();
  Object.assign(broken.input, { setRawMode(value: boolean) { if (!value) throw new Error("Terminal closed"); return this; } });
  const failedRestore = promptSecret("token", broken.read, broken.write);
  broken.input.write(Buffer.from("secret\r"));
  await expect(failedRestore).rejects.toThrow("Terminal closed");
});

test("per-profile credentials isolate environments while preserving legacy keys and env overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-profiles-"));
  try {
    const dir = join(root, "config");
    await setSecret(dir, "admin_token", "legacy-token");
    await setSecret(dir, "r2_secret_access_key", "legacy-r2-secret");
    await setSecret(dir, "admin_token", "prod-token", "prod");
    await setSecret(dir, "r2_access_key_id", "prod-key", "prod");
    await setSecret(dir, "admin_token", "staging-token", "staging");

    expect(await readSecrets(dir, {})).toEqual({
      admin_token: "legacy-token",
      r2_access_key_id: undefined,
      r2_secret_access_key: "legacy-r2-secret",
    });
    expect(await readSecrets(dir, {}, "prod")).toEqual({
      admin_token: "prod-token",
      r2_access_key_id: "prod-key",
      r2_secret_access_key: undefined,
    });
    // Active profile must never leak legacy top-level keys.
    expect(await readSecrets(dir, {}, "staging")).toEqual({
      admin_token: "staging-token",
      r2_access_key_id: undefined,
      r2_secret_access_key: undefined,
    });
    // CASTLOOP_PROFILE overrides workspace profile; CASTLOOP_* secrets override profile file values.
    expect(await readSecrets(dir, { CASTLOOP_PROFILE: "staging" }, "prod")).toEqual({
      admin_token: "staging-token",
      r2_access_key_id: undefined,
      r2_secret_access_key: undefined,
    });
    expect(await readSecrets(dir, { CASTLOOP_ADMIN_TOKEN: "env-override" }, "prod")).toEqual({
      admin_token: "env-override",
      r2_access_key_id: "prod-key",
      r2_secret_access_key: undefined,
    });
    expect(await listSecretProfiles(dir)).toEqual({
      legacy: ["admin_token", "r2_secret_access_key"],
      profiles: [
        { name: "prod", keys: ["admin_token", "r2_access_key_id"] },
        { name: "staging", keys: ["admin_token"] },
      ],
    });
    if (process.platform !== "win32") {
      expect((await stat(join(dir, "credentials.toml"))).mode & 0o777).toBe(0o600);
    }
    await expect(setSecret(dir, "admin_token", "bad", "Invalid Profile!")).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("delivery_base and profile config values validate and resolve feed URLs", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-delivery-base-"));
  try {
    await initWorkspace(root);
    await writeFile(join(root, ".castloop", "installation.json"), JSON.stringify({ version: 1, delivery_base: "https://manifest.example" }));
    expect(await resolveDeliveryBase(root)).toBe("https://manifest.example");
    expect(feedUrlFor(await resolveDeliveryBase(root), "s-01234567")).toBe("https://manifest.example/s-01234567/feed.xml");

    await setConfigValue(root, "delivery_base", "https://podcast.example");
    await setConfigValue(root, "profile", "prod-1");
    const config = await readConfig(root);
    expect(config.delivery_base).toBe("https://podcast.example");
    expect(config.profile).toBe("prod-1");
    expect(await resolveDeliveryBase(root, config)).toBe("https://podcast.example");
    expect(resolveProfile(config, {})).toBe("prod-1");
    expect(resolveProfile(config, { CASTLOOP_PROFILE: "env-prof" })).toBe("env-prof");
    expect(resolveProfile(config, { CASTLOOP_PROFILE: "env-prof" }, "flag-prof")).toBe("flag-prof");

    await expect(setConfigValue(root, "delivery_base", "http://remote.example")).rejects.toThrow();
    await expect(setConfigValue(root, "delivery_base", "https://podcast.example/path")).rejects.toThrow();
    await expect(setConfigValue(root, "profile", "UPPER")).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
