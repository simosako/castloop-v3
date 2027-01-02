import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MANAGEMENT_PROTOCOL } from "@podaerie/domain";
import { executeUpgrade, renderUpgradeText, runUpgradeCommand } from "../src/upgrade";
import { serveFetch, spawnCapture } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "../../..");
const CLI_ENTRY = join(REPO_ROOT, "dist", "podaerie.mjs");
const VALID_ACCOUNT = "0123456789abcdef0123456789abcdef";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "podaerie-upgrade-"));
  tempDirs.push(dir);
  return dir;
}

async function setupWorkspace(options: {
  root: string;
  xdg: string;
  adminToken?: string;
  r2Secret?: string;
  manifestDeployedVersion?: string;
  manifestDeployedAt?: string;
}): Promise<void> {
  const adminToken = options.adminToken ?? "SENTINEL_UPGRADE_ADMIN";
  const r2Secret = options.r2Secret ?? "SENTINEL_UPGRADE_R2_SECRET";
  await mkdir(join(options.root, ".podaerie"), { recursive: true });
  await writeFile(
    join(options.root, ".podaerie", "config.toml"),
    `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\nprofile = "main"\n`,
  );
  await writeFile(
    join(options.root, ".podaerie", "installation.json"),
    JSON.stringify({
      version: 1,
      account_id: VALID_ACCOUNT,
      prefix: "pod",
      workers: { management: "pod-m", delivery: "pod-d", copier: "pod-c" },
      buckets: { management: "pod-m", delivery: "pod-d" },
      management_url: "https://mgmt.example.com",
      delivery_base: "https://pod-d.example.com",
      ...(options.manifestDeployedVersion ? { deployed_version: options.manifestDeployedVersion } : {}),
      ...(options.manifestDeployedAt ? { deployed_at: options.manifestDeployedAt } : {}),
    }),
  );
  await mkdir(join(options.xdg, "podaerie"), { recursive: true });
  await writeFile(
    join(options.xdg, "podaerie", "credentials.toml"),
    `[profiles.main]\nadmin_token = "${adminToken}"\nr2_access_key_id = "SENTINEL_UPGRADE_KEY"\nr2_secret_access_key = "${r2Secret}"\n`,
  );
}

function fakeNpmFetch(versions: Record<string, string | Error>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    for (const [pkg, value] of Object.entries(versions)) {
      const encoded = pkg.startsWith("@") ? `@${encodeURIComponent(pkg.slice(1))}` : encodeURIComponent(pkg);
      if (url.includes(`/${encoded}/latest`)) {
        if (value instanceof Error) throw value;
        return Response.json({ name: pkg, version: value });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("podaerie upgrade --check", () => {
  it("reports outdated CLI and Worker with ordered manual commands and redacts secrets", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const adminToken = "TOP_SECRET_ADMIN_XYZ";
    const r2Secret = "TOP_SECRET_R2_XYZ";
    await setupWorkspace({ root, xdg, adminToken, r2Secret, manifestDeployedVersion: "0.9.1" });
    const runSetup = vi.fn();

    const report = await executeUpgrade(
      { check: true, workspace: root },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg, CLOUDFLARE_API_TOKEN: "TOP_SECRET_CF_XYZ" },
        cliVersion: "0.9.1",
        loadBundledVersion: async () => "0.9.1",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
        detectToolVersion: async (bin) => (bin === "cf" ? "1.2.3" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
        runSetup,
      },
    );

    expect(report.exit_code).toBe(0);
    expect(runSetup).not.toHaveBeenCalled();
    expect(report.data.cli.status).toBe("outdated");
    expect(report.data.worker.status).toBe("up_to_date");
    expect(report.data.recommended_commands).toEqual([
      "npm install -g @podaerie/cli@latest",
      "podaerie upgrade",
      "npx skills update",
    ]);

    const rendered = renderUpgradeText(report);
    const combined = `${rendered.stdout.join("\n")}\n${rendered.stderr.join("\n")}\n${JSON.stringify(report)}`;
    for (const secret of [adminToken, r2Secret, "TOP_SECRET_CF_XYZ"]) {
      expect(combined).not.toContain(secret);
    }
  });

  it("reports Worker drift when CLI is current and notes cf when missing", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });

    const report = await executeUpgrade(
      { check: true, workspace: root },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
        detectToolVersion: async () => null,
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: null }),
      },
    );

    expect(report.exit_code).toBe(0);
    expect(report.data.worker.status).toBe("unknown_deployed");
    expect(report.data.worker.source).toBe("missing_header");
    expect(report.data.recommended_commands).toEqual([
      "npm install -g cf",
      "podaerie upgrade",
      "npx skills update",
    ]);
    expect(report.issues.map((i) => i.code)).toContain("worker_version_unknown");
  });

  it("degrades gracefully when npm is offline or --skip-npm-check is passed", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });

    const offline = await executeUpgrade(
      { check: true, workspace: root },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": new Error("ENOTFOUND registry.npmjs.org") }),
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
      },
    );

    expect(offline.exit_code).toBe(0);
    expect(offline.data.cli.status).toBe("unknown");
    expect(offline.data.cli.latest_version).toBeNull();
    expect(offline.data.worker.status).toBe("outdated");
    expect(offline.issues.map((i) => i.code)).toContain("npm_check_unavailable");

    const skipped = await executeUpgrade(
      { check: true, skipNpmCheck: true, workspace: root },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: vi.fn(async () => {
          throw new Error("should not be called");
        }) as typeof fetch,
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
      },
    );

    expect(skipped.exit_code).toBe(0);
    expect(skipped.data.cli.status).toBe("skipped");
    expect(skipped.data.worker.status).toBe("outdated");
  });

  it("skips Worker checks outside a workspace and reports outdated @podaerie/transcribe", async () => {
    const empty = await makeTempDir();
    const report = await executeUpgrade(
      { check: true, workspace: empty },
      {
        cwd: empty,
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2", "@podaerie/transcribe": "0.2.0" }),
        detectToolVersion: async (bin) => (bin === "podaerie-transcribe" ? "0.1.0" : null),
      },
    );

    expect(report.exit_code).toBe(0);
    expect(report.data.worker.configured).toBe(false);
    expect(report.data.worker.status).toBe("no_workspace");
    expect(report.data.transcribe.installed).toBe(true);
    expect(report.data.transcribe.status).toBe("outdated");
    expect(report.data.transcribe.update_command).toBe("npm install -g @podaerie/transcribe@latest");
    expect(report.data.recommended_commands).toEqual(["npm install -g @podaerie/transcribe@latest"]);
  });

  it("keeps check exit 0 when management probe fails while recording manifest fallback info", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({
      root,
      xdg,
      manifestDeployedVersion: "0.9.0",
      manifestDeployedAt: "2027-01-01T00:00:00.000Z",
    });

    const report = await executeUpgrade(
      { check: true, workspace: root },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
        detectToolVersion: async () => null,
        probeManagement: async () => ({ status: "unreachable" }),
      },
    );

    expect(report.exit_code).toBe(0);
    expect(report.data.worker.status).toBe("unavailable");
    expect(report.data.worker.manifest_deployed_version).toBe("0.9.0");
    expect(report.data.worker.manifest_deployed_at).toBe("2027-01-01T00:00:00.000Z");
    expect(report.issues.map((i) => i.code)).toContain("worker_probe_unavailable");
  });
});

describe("podaerie upgrade execution guards and delegation", () => {
  it("blocks when local CLI is stale unless --skip-npm-check is passed", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    const runSetup = vi.fn(async () => 0);

    const blocked = await executeUpgrade(
      { workspace: root, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.1",
        loadBundledVersion: async () => "0.9.1",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.0" }),
        runSetup,
      },
    );

    expect(blocked.exit_code).toBe(1);
    expect(blocked.issues.map((i) => i.code)).toContain("cli_outdated_blocked");
    expect(runSetup).not.toHaveBeenCalled();

    const bypassed = await executeUpgrade(
      { workspace: root, skipNpmCheck: true, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.1",
        loadBundledVersion: async () => "0.9.1",
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.0" }),
        runSetup,
      },
    );
    expect(bypassed.exit_code).toBe(0);
    expect(bypassed.data.applied).toBe(true);
    expect(runSetup).toHaveBeenCalledTimes(2);
  });

  it("blocks on failed npm check in execution mode and suggests --skip-npm-check", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    const runSetup = vi.fn(async () => 0);

    const report = await executeUpgrade(
      { workspace: root, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": new Error("timeout") }),
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
        runSetup,
      },
    );

    expect(report.exit_code).toBe(1);
    expect(report.issues.map((i) => i.code)).toContain("npm_check_failed");
    expect(report.next_action).toContain("--skip-npm-check");
    expect(runSetup).not.toHaveBeenCalled();
  });

  it("blocks on unresolved pending receipts and interrupted reidentification", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    await mkdir(join(root, ".podaerie", "pending"), { recursive: true });
    await writeFile(join(root, ".podaerie", "pending", "12345678-1234-4234-8234-123456789abc.json"), "{}");
    const runSetup = vi.fn(async () => 0);

    const pendingBlocked = await executeUpgrade(
      { workspace: root, skipNpmCheck: true, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
        runSetup,
      },
    );
    expect(pendingBlocked.exit_code).toBe(1);
    expect(pendingBlocked.issues.map((i) => i.code)).toContain("pending_operations");
    expect(pendingBlocked.next_action).toContain("podaerie status --local");
    expect(runSetup).not.toHaveBeenCalled();

    const reidentifyBlocked = await executeUpgrade(
      { workspace: root, skipNpmCheck: true, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        hasInterruptedReidentification: async () => true,
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
        runSetup,
      },
    );
    expect(reidentifyBlocked.exit_code).toBe(1);
    expect(reidentifyBlocked.issues.map((i) => i.code)).toContain("local_recovery_required");
    expect(runSetup).not.toHaveBeenCalled();
  });

  it("exits 0 as a no-op when deployed Worker matches bundled version and blocks downgrades", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    const runSetup = vi.fn(async () => 0);

    const noop = await executeUpgrade(
      { workspace: root, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.2" }),
        runSetup,
      },
    );
    expect(noop.exit_code).toBe(0);
    expect(noop.data.applied).toBe(false);
    expect(renderUpgradeText(noop).stdout.join("\n")).toContain("podaerie setup --update");
    expect(runSetup).not.toHaveBeenCalled();

    const downgrade = await executeUpgrade(
      { workspace: root, skipNpmCheck: true, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.1",
        loadBundledVersion: async () => "0.9.1",
        detectToolVersion: async (bin) => (bin === "cf" ? "1.0.0" : null),
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.2" }),
        runSetup,
      },
    );
    expect(downgrade.exit_code).toBe(1);
    expect(downgrade.issues.map((i) => i.code)).toContain("worker_downgrade_blocked");
    expect(runSetup).not.toHaveBeenCalled();
  });

  it("blocks when cf is missing before running setup", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    const runSetup = vi.fn(async () => 0);

    const report = await executeUpgrade(
      { workspace: root, yes: true },
      {
        cwd: root,
        env: { XDG_CONFIG_HOME: xdg },
        cliVersion: "0.9.2",
        loadBundledVersion: async () => "0.9.2",
        fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
        detectToolVersion: async () => null,
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.1" }),
        runSetup,
      },
    );

    expect(report.exit_code).toBe(1);
    expect(report.issues.map((i) => i.code)).toContain("cf_not_installed");
    expect(report.next_action).toContain("npm install -g cf");
    expect(runSetup).not.toHaveBeenCalled();
  });

  it("previews with --dry-run, exits 4 on declined/missing --yes, and delegates to setup --update on approval", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    const calls: string[][] = [];
    const runSetup = vi.fn(async (argv: readonly string[], deps?: { log?: (m: string) => void }) => {
      calls.push([...argv]);
      deps?.log?.(argv.includes("--dry-run") ? "Dry-run complete" : "PodAerie Worker update complete.");
      return 0;
    });

    const baseDeps = {
      cwd: root,
      env: { XDG_CONFIG_HOME: xdg },
      cliVersion: "0.9.2",
      loadBundledVersion: async () => "0.9.2",
      fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
      detectToolVersion: async (bin: "cf" | "podaerie-transcribe") => (bin === "cf" ? "1.0.0" : null),
      probeManagement: async () => ({ status: "ok" as const, protocol_version: MANAGEMENT_PROTOCOL as 4, worker_version: null }),
      runSetup,
    };

    const preview = await executeUpgrade({ workspace: root, dryRun: true }, baseDeps);
    expect(preview.exit_code).toBe(0);
    expect(preview.data.applied).toBe(false);
    expect(preview.data.preview?.join("\n")).toContain("Worker version: unknown (pre-version header) -> 0.9.2");
    expect(calls).toEqual([["--update", "--workspace", root, "--dry-run"]]);

    calls.length = 0;
    const missingYesJson = await executeUpgrade({ workspace: root, json: true }, baseDeps);
    expect(missingYesJson.exit_code).toBe(4);
    expect(missingYesJson.issues.map((i) => i.code)).toContain("confirmation_required");
    expect(calls).toEqual([["--update", "--workspace", root, "--dry-run"]]);

    calls.length = 0;
    const declined = await executeUpgrade({ workspace: root }, { ...baseDeps, confirm: async () => false });
    expect(declined.exit_code).toBe(4);
    expect(declined.issues.map((i) => i.code)).toContain("confirmation_required");
    expect(calls).toEqual([["--update", "--workspace", root, "--dry-run"]]);

    calls.length = 0;
    const approved = await executeUpgrade({ workspace: root }, { ...baseDeps, confirm: async () => true });
    expect(approved.exit_code).toBe(0);
    expect(approved.data.applied).toBe(true);
    expect(calls).toEqual([
      ["--update", "--workspace", root, "--dry-run"],
      ["--update", "--workspace", root],
    ]);
  });

  it("blocks on cleanup pending receipts, unreadable pending dir, and prints preview before prompting", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await setupWorkspace({ root, xdg });
    const runSetup = vi.fn(async (argv: readonly string[], deps?: { log?: (m: string) => void }) => {
      deps?.log?.(argv.includes("--dry-run") ? "Planned Worker update" : "PodAerie Worker update complete.");
      return 0;
    });

    const baseDeps = {
      cwd: root,
      env: { XDG_CONFIG_HOME: xdg },
      cliVersion: "0.9.2",
      loadBundledVersion: async () => "0.9.2",
      fetchFn: fakeNpmFetch({ "@podaerie/cli": "0.9.2" }),
      detectToolVersion: async (bin: "cf" | "podaerie-transcribe") => (bin === "cf" ? "1.0.0" : null),
      probeManagement: async () => ({ status: "ok" as const, protocol_version: MANAGEMENT_PROTOCOL as 4, worker_version: "0.9.1" }),
      runSetup,
    };

    // cleanup-<uuid>.json in .podaerie/pending must block execution
    await mkdir(join(root, ".podaerie", "pending"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "pending", "cleanup-11111111-1111-4111-8111-111111111111.json"),
      "{}\n",
    );
    const cleanupBlocked = await executeUpgrade({ workspace: root, yes: true }, baseDeps);
    expect(cleanupBlocked.exit_code).toBe(1);
    expect(cleanupBlocked.data.pending_operations).toEqual(["cleanup-11111111-1111-4111-8111-111111111111"]);
    expect(cleanupBlocked.issues.map((i) => i.code)).toContain("pending_operations");
    expect(runSetup).not.toHaveBeenCalled();

    // Unreadable pending directory must also block execution
    const unreadableBlocked = await executeUpgrade(
      { workspace: root, yes: true },
      {
        ...baseDeps,
        listPendingOperations: async () => {
          throw new Error("EACCES");
        },
      },
    );
    expect(unreadableBlocked.exit_code).toBe(1);
    expect(unreadableBlocked.issues.filter((i) => i.code === "pending_operations_unreadable")).toHaveLength(1);
    expect(unreadableBlocked.issues.find((i) => i.code === "pending_operations_unreadable")?.severity).toBe("error");
    expect(runSetup).not.toHaveBeenCalled();

    // Interactive runUpgradeCommand prints preview lines before prompting
    await rm(join(root, ".podaerie", "pending"), { recursive: true, force: true });
    const events: string[] = [];
    const interactive = await runUpgradeCommand(
      { workspace: root },
      {
        ...baseDeps,
        log: (line) => events.push(`log:${line}`),
        errorLog: (line) => events.push(`err:${line}`),
        confirm: async (label) => {
          events.push(`confirm:${label}`);
          return false;
        },
      },
    );
    expect(interactive.exit_code).toBe(4);
    const previewIdx = events.findIndex((e) => e.includes("Worker version: 0.9.1 -> 0.9.2"));
    const planIdx = events.findIndex((e) => e.includes("Planned Worker update"));
    const confirmIdx = events.findIndex((e) => e.startsWith("confirm:"));
    expect(previewIdx).toBeGreaterThanOrEqual(0);
    expect(planIdx).toBeGreaterThan(previewIdx);
    expect(confirmIdx).toBeGreaterThan(planIdx);
  });
});

describe("podaerie upgrade CLI binary integration", () => {
  it("runs --check --json without cf and stays exempt from preAction abort when reidentify.json exists", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const cleanBin = await makeTempDir();
    const nodeName = process.platform === "win32" ? "node.exe" : "node";
    await symlink(process.execPath, join(cleanBin, nodeName));

    const mgmtServer = await serveFetch(async (request) => {
      if (new URL(request.url).pathname === "/v1/capabilities") {
        return Response.json(
          { protocol_version: MANAGEMENT_PROTOCOL },
          { headers: { "PodAerie-Worker-Version": "0.9.0" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    try {
      await mkdir(join(root, ".podaerie"), { recursive: true });
      await writeFile(
        join(root, ".podaerie", "config.toml"),
        `management_url = "${mgmtServer.url.origin}"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\nprofile = "main"\n`,
      );
      const reidentifyContent = JSON.stringify({
        version: 1,
        kind: "show",
        showId: "s-01234567",
        oldId: "s-01234567",
        newId: "s-12345678",
        files: ["show.toml"],
      });
      await writeFile(join(root, ".podaerie", "reidentify.json"), reidentifyContent);

      await mkdir(join(xdg, "podaerie"), { recursive: true });
      await writeFile(
        join(xdg, "podaerie", "credentials.toml"),
        `[profiles.main]\nadmin_token = "SENTINEL_BIN_ADMIN"\nr2_access_key_id = "SENTINEL_BIN_KEY"\nr2_secret_access_key = "SENTINEL_BIN_SECRET"\n`,
      );

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: cleanBin,
        XDG_CONFIG_HOME: xdg,
      };
      delete env.PODAERIE_ADMIN_TOKEN;
      delete env.PODAERIE_CLI_R2_ACCESS_KEY_ID;
      delete env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY;

      const checkRes = await spawnCapture(process.execPath, [CLI_ENTRY, "upgrade", "--check", "--skip-npm-check", "--json"], {
        cwd: root,
        env,
      });
      expect(checkRes.code).toBe(0);
      expect(checkRes.stderr).toBe("");
      const parsed = JSON.parse(checkRes.stdout);
      expect(parsed.version).toBe(1);
      expect(parsed.command).toBe("upgrade");
      expect(parsed.data.mode).toBe("check");
      expect(parsed.data.cli.status).toBe("skipped");
      expect(parsed.data.worker.deployed_version).toBe("0.9.0");
      expect(parsed.data.worker.status).toBe("outdated");
      expect(parsed.data.interrupted_reidentification).toBe(true);
      expect(parsed.data.tools.cf.installed).toBe(false);
      expect(checkRes.stdout).not.toContain("SENTINEL_BIN_ADMIN");
      expect(await readFile(join(root, ".podaerie", "reidentify.json"), "utf8")).toBe(reidentifyContent);

      // Execution mode must explicitly block on interrupted reidentification
      const execBlocked = await spawnCapture(process.execPath, [CLI_ENTRY, "upgrade", "--skip-npm-check", "--yes", "--json"], {
        cwd: root,
        env,
      });
      expect(execBlocked.code).toBe(1);
      expect(JSON.parse(execBlocked.stdout).issues.map((i: { code: string }) => i.code)).toContain("local_recovery_required");
    } finally {
      await mgmtServer.stop(true);
    }
  });
});
