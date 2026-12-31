import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MANAGEMENT_PROTOCOL } from "@podaerie/domain";
import { setConfigValue } from "../src/config";
import { initWorkspace } from "../src/workspace";
import { serveFetch, spawnCapture } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(TEST_DIR, "../../../dist/podaerie.mjs");
const dirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "podaerie-guidance-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length) {
    await rm(dirs.pop()!, { recursive: true, force: true });
  }
});

function runCli(cwd: string, envOverrides: Record<string, string | undefined>, ...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(cwd, "xdg") };
  delete env.PODAERIE_PROFILE;
  delete env.PODAERIE_ADMIN_TOKEN;
  delete env.PODAERIE_CLI_R2_ACCESS_KEY_ID;
  delete env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return spawnCapture(process.execPath, [CLI_ENTRY, ...args], { cwd, env });
}

describe("consistent safe environment guidance across status and check", () => {
  it("shares safe troubleshooting guidance for auth, protocol, and credential errors while preserving check and status JSON contracts and exit codes", async () => {
    const root = await makeTempDir();
    const sentinel = "SENTINEL_GUIDANCE_SECRET_777";
    const showId = "s-01234567";

    // 1. Missing workspace: check exits 1 with guidance (not raw ENOENT) and retains JSON shape
    const checkNoWsJson = await runCli(root, {}, "check", "--json");
    const checkNoWsText = await runCli(root, {}, "check");
    expect(checkNoWsJson.code).toBe(1);
    expect(JSON.parse(checkNoWsJson.stdout)).toMatchObject({
      version: 1,
      checks: [],
      exit_code: 1,
      error: expect.stringContaining("podaerie doctor"),
    });
    expect(checkNoWsText.code).toBe(1);
    expect(checkNoWsText.stderr).toContain(".podaerie/config.toml");
    expect(checkNoWsText.stderr).toContain("podaerie doctor");

    // 2. Malformed credentials.toml: neither status nor check leaks sentinel secret
    await initWorkspace(root);
    await setConfigValue(root, "management_url", "https://mgmt.example.com");
    await mkdir(join(root, "xdg", "podaerie"), { recursive: true });
    await writeFile(join(root, "xdg", "podaerie", "credentials.toml"), `admin_token = "${sentinel}"\nbad = [\n`);

    const checkBadCreds = await runCli(root, {}, "check", "--json");
    const statusBadCreds = await runCli(root, {}, "status", "--json");
    expect(checkBadCreds.code).toBe(1);
    expect(statusBadCreds.code).toBe(1);
    expect(JSON.parse(checkBadCreds.stdout)).toMatchObject({
      version: 1,
      checks: [],
      exit_code: 1,
      error: expect.stringContaining("podaerie auth list"),
    });
    expect(JSON.parse(statusBadCreds.stdout)).toMatchObject({
      version: 1,
      command: "status",
      exit_code: 1,
      issues: expect.arrayContaining([expect.objectContaining({ code: "credentials_unavailable" })]),
    });
    for (const out of [checkBadCreds.stdout, checkBadCreds.stderr, statusBadCreds.stdout, statusBadCreds.stderr]) {
      expect(out).not.toContain(sentinel);
    }

    // 3. Remote auth 401 and incompatible Worker (404 on capabilities -> unsupported_worker): preserve codes and add guidance
    await rm(join(root, "xdg", "podaerie", "credentials.toml"));
    let mode: "401" | "404" | "partial" | "overdue" = "401";
    const server = await serveFetch(async request => {
      const url = new URL(request.url);
      if (mode === "401") {
        return Response.json({ issues: [{ code: "unauthorized", message: `bad ${sentinel}` }] }, { status: 401 });
      }
      if (mode === "404") {
        return new Response("missing", { status: 404 });
      }
      if (url.pathname === "/v1/capabilities") {
        return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      }
      if (url.pathname === "/v1/shows") {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          shows:
            mode === "partial"
              ? [
                  { show_id: showId, revision: 2, deleted: false },
                  { show_id: "s-12345678", revision: 2, deleted: false },
                ]
              : [{ show_id: showId, revision: 2, deleted: false }],
          issues: [],
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showId}/check`) {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showId,
          revision: 2,
          delivery_base: "https://delivery.example.com",
          delivery_paths: [],
          outcomes: [],
          cleanup_claims: [],
          issues: [],
          probes: 0,
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === "/v1/shows/s-12345678/check") {
        return new Response("server exploded", { status: 503 });
      }
      if (url.pathname === `/v1/shows/${showId}/episodes`) {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showId,
          revision: 2,
          publish: true,
          restore_hold: false,
          withdrawal: null,
          observed_at_ms: Date.parse("2030-01-02T12:00:00.000Z"),
          episodes: [
            {
              episode_id: "e-01234567",
              title: "Late Episode",
              episode_number: 1,
              status: "scheduled",
              published_at_ms: Date.parse("2030-01-02T11:00:00.000Z"),
              sha256: "a".repeat(64),
            },
          ],
          next_cursor: null,
        });
      }
      return new Response(null, { status: 404 });
    });

    try {
      await setConfigValue(root, "management_url", server.url.origin);

      // 401 auth failure
      const check401 = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "check", "--show", showId, "--json");
      const status401 = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "status", "--show", showId, "--json");
      expect(check401.code).toBe(1);
      expect(status401.code).toBe(1);
      expect(JSON.parse(check401.stdout)).toMatchObject({
        version: 1,
        checks: [],
        code: "unauthorized",
        exit_code: 1,
        error: expect.stringContaining("podaerie auth list"),
      });
      expect(JSON.parse(status401.stdout)).toMatchObject({
        version: 1,
        command: "status",
        exit_code: 1,
        issues: [expect.objectContaining({ code: "authentication_failed", next_action: expect.stringContaining("podaerie auth list") })],
      });
      for (const out of [check401.stdout, check401.stderr, status401.stdout, status401.stderr]) {
        expect(out).not.toContain(sentinel);
      }

      // Incompatible Worker (unsupported_worker code preserved)
      mode = "404";
      const checkUnsup = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "check", "--show", showId, "--json");
      const statusUnsup = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "status", "--show", showId, "--json");
      expect(checkUnsup.code).toBe(1);
      expect(statusUnsup.code).toBe(1);
      expect(JSON.parse(checkUnsup.stdout)).toMatchObject({
        version: 1,
        checks: [],
        code: "unsupported_worker",
        exit_code: 1,
        error: expect.stringContaining("podaerie setup --update"),
      });
      expect(JSON.parse(statusUnsup.stdout)).toMatchObject({
        version: 1,
        command: "status",
        exit_code: 1,
        issues: [expect.objectContaining({ code: "unsupported_worker", next_action: expect.stringContaining("podaerie setup --update") })],
      });

      // Partial failure in check preserves successful Show entry and provides safe guidance on failing Show
      mode = "partial";
      const checkPartial = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "check", "--json");
      expect(checkPartial.code).toBe(1);
      const parsedPartial = JSON.parse(checkPartial.stdout);
      expect(parsedPartial.version).toBe(1);
      expect(parsedPartial.exit_code).toBe(1);
      expect(parsedPartial.checks).toHaveLength(2);
      expect(parsedPartial.checks[0]).toMatchObject({ show_id: showId, feed_url: `https://delivery.example.com/${showId}/feed.xml` });
      expect(parsedPartial.checks[1]).toMatchObject({ show_id: "s-12345678", error: expect.stringContaining("HTTP 503") });

      // Invalid show ID in check still exits 2
      const checkInvalid = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "check", "--show", "bad", "--json");
      expect(checkInvalid.code).toBe(2);
      expect(JSON.parse(checkInvalid.stdout)).toMatchObject({ version: 1, checks: [], exit_code: 2 });

      // Overdue Episode in status retains exit 0 and directs administrator to inspect Show and delivery before taking action
      mode = "overdue";
      const statusOverdue = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinel }, "status", "--json");
      expect(statusOverdue.code).toBe(0);
      expect(statusOverdue.stderr).toBe("");
      const parsedOverdue = JSON.parse(statusOverdue.stdout);
      expect(parsedOverdue).toMatchObject({
        version: 1,
        command: "status",
        exit_code: 0,
        issues: [
          expect.objectContaining({
            code: "overdue_releases",
            severity: "warning",
            next_action: expect.stringContaining(`podaerie show info ${showId}`),
          }),
        ],
      });
      expect(parsedOverdue.issues[0].next_action).toContain(`podaerie check --show ${showId} --delivery`);
    } finally {
      await server.stop(true);
    }
  }, 30000);
});
