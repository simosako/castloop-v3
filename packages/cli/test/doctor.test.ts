import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MANAGEMENT_PROTOCOL } from "@podaerie/domain";
import { buildDiagnosticIssue } from "../src/diagnostics";
import { collectDoctorReport, renderDoctorText } from "../src/doctor";
import { PODAERIE_VERSION } from "../src/version";
import { serveFetch, spawnCapture } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, "../../..");
const CLI_ENTRY = join(REPO_ROOT, "dist", "podaerie.mjs");
const VALID_ACCOUNT = "0123456789abcdef0123456789abcdef";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "podaerie-doctor-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function runCli(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  return spawnCapture(process.execPath, [CLI_ENTRY, ...args], { cwd, env });
}

describe("collectDoctorReport", () => {
  it("points protocol mismatch guidance to the scoped CLI", () => {
    const issue = buildDiagnosticIssue("management_protocol_mismatch");
    expect(issue.next_action).toContain("npm install -g @podaerie/cli@latest");
    expect(issue.next_action).toContain("podaerie setup --update");
  });

  it("passes on a healthy second machine with no Shows, empty bucket, and explains cf and R2 listing limits", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const sAdmin = "SENTINEL_DOCTOR_ADMIN";
    const sKey = "SENTINEL_DOCTOR_KEY";
    const sSecret = "SENTINEL_DOCTOR_SECRET";

    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\nprofile = "second-box"\n`,
    );
    await mkdir(join(xdg, "podaerie"), { recursive: true });
    await writeFile(
      join(xdg, "podaerie", "credentials.toml"),
      `[profiles.second-box]\nadmin_token = "${sAdmin}"\nr2_access_key_id = "${sKey}"\nr2_secret_access_key = "${sSecret}"\n`,
    );

    const report = await collectDoctorReport(root, {
      nodeVersion: "v24.24.0",
      env: { XDG_CONFIG_HOME: xdg },
      probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: PODAERIE_VERSION }),
      probeR2: async () => ({ status: "ok" }),
    });

    expect(report.version).toBe(1);
    expect(report.command).toBe("doctor");
    expect(report.exit_code).toBe(0);
    expect(report.issues).toEqual([]);
    expect(report.next_action).toBeNull();
    expect(report.data.checks.map(c => [c.id, c.status])).toEqual([
      ["runtime", "pass"],
      ["workspace_config", "pass"],
      ["credentials", "pass"],
      ["management_api", "pass"],
      ["r2_management_bucket", "pass"],
    ]);

    const text = renderDoctorText(report);
    const combined = `${text.stdout.join("\n")}\n${text.stderr.join("\n")}\n${JSON.stringify(report)}`;
    expect(combined).toContain("podaerie setup");
    expect(combined).toContain("ListObjectsV2");
    expect(combined).toContain("does not verify upload");
    expect(text.stderr).toEqual([]);
    for (const secret of [sAdmin, sKey, sSecret]) {
      expect(combined).not.toContain(secret);
    }
  });

  it("skips dependent checks with zero remote calls when workspace is missing", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const probeManagement = vi.fn();
    const probeR2 = vi.fn();

    const report = await collectDoctorReport(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg },
      probeManagement,
      probeR2,
    });

    expect(report.exit_code).toBe(1);
    expect(probeManagement).not.toHaveBeenCalled();
    expect(probeR2).not.toHaveBeenCalled();
    expect(report.data.checks.map(c => [c.id, c.status])).toEqual([
      ["runtime", "pass"],
      ["workspace_config", "fail"],
      ["credentials", "skip"],
      ["management_api", "skip"],
      ["r2_management_bucket", "skip"],
    ]);
    expect(report.data.checks.find(c => c.id === "management_api")?.skip_reason).toBeTruthy();
    expect(report.data.checks.find(c => c.id === "r2_management_bucket")?.skip_reason).toBeTruthy();
    expect(report.issues[0]?.code).toBe("workspace_not_initialized");
    expect(report.next_action).toContain("workspace directory");
    expect(await readdir(root)).toEqual([]);
  });

  it("preserves management result when selected profile lacks R2 credentials without borrowing from other profiles", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\nprofile = "staging"\n`,
    );
    await mkdir(join(xdg, "podaerie"), { recursive: true });
    await writeFile(
      join(xdg, "podaerie", "credentials.toml"),
      [
        "[profiles.prod]",
        'admin_token = "SENTINEL_PROD_ADMIN"',
        'r2_access_key_id = "SENTINEL_PROD_KEY"',
        'r2_secret_access_key = "SENTINEL_PROD_SECRET"',
        "",
        "[profiles.staging]",
        'admin_token = "SENTINEL_STAGING_ADMIN"',
        "",
      ].join("\n"),
    );

    const probeManagement = vi.fn(async () => ({ status: "ok" as const, protocol_version: MANAGEMENT_PROTOCOL as 4, worker_version: PODAERIE_VERSION }));
    const probeR2 = vi.fn();

    const report = await collectDoctorReport(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg },
      probeManagement,
      probeR2,
    });

    expect(report.exit_code).toBe(1);
    expect(probeManagement).toHaveBeenCalledTimes(1);
    expect(probeR2).not.toHaveBeenCalled();
    expect(report.data.checks.find(c => c.id === "management_api")?.status).toBe("pass");
    expect(report.data.checks.find(c => c.id === "r2_management_bucket")?.status).toBe("skip");
    expect(report.issues.map(i => i.code)).toEqual(["r2_credentials_missing"]);
  });

  it("keeps independent management and R2 failures separate and avoids inferring protocol compatibility on 401", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\n`,
    );

    const authFail = await collectDoctorReport(root, {
      nodeVersion: "v24.0.0",
      env: {
        XDG_CONFIG_HOME: xdg,
        PODAERIE_ADMIN_TOKEN: "SENTINEL_BAD_ADMIN",
        PODAERIE_CLI_R2_ACCESS_KEY_ID: "SENTINEL_R2_KEY",
        PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "SENTINEL_R2_SECRET",
      },
      probeManagement: async () => ({ status: "auth_failed", http_status: 401 }),
      probeR2: async () => ({ status: "ok" }),
    });

    expect(authFail.exit_code).toBe(1);
    expect(authFail.data.checks.find(c => c.id === "management_api")?.status).toBe("fail");
    expect(authFail.data.checks.find(c => c.id === "management_api")?.details?.protocol_compatible).toBeNull();
    expect(authFail.data.checks.find(c => c.id === "r2_management_bucket")?.status).toBe("pass");
    expect(authFail.issues.map(i => i.code)).toEqual(["management_auth_failed"]);

    const restrictedBucket = await collectDoctorReport(root, {
      nodeVersion: "v24.0.0",
      env: {
        XDG_CONFIG_HOME: xdg,
        PODAERIE_ADMIN_TOKEN: "SENTINEL_GOOD_ADMIN",
        PODAERIE_CLI_R2_ACCESS_KEY_ID: "SENTINEL_R2_KEY",
        PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "SENTINEL_R2_SECRET",
      },
      probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: PODAERIE_VERSION }),
      probeR2: async () => ({ status: "access_denied" }),
    });

    expect(restrictedBucket.exit_code).toBe(1);
    expect(restrictedBucket.data.checks.find(c => c.id === "management_api")?.status).toBe("pass");
    expect(restrictedBucket.data.checks.find(c => c.id === "r2_management_bucket")?.status).toBe("fail");
    expect(restrictedBucket.issues.map(i => i.code)).toEqual(["r2_access_denied"]);
    expect(restrictedBucket.issues[0]?.next_action).toContain("bucket scope");
  });

  it.each([
    {
      name: "older Worker",
      cliVersion: "0.9.2",
      workerVersion: "0.9.1",
      expectedCode: "worker_version_outdated",
      expectedHint: "podaerie upgrade",
    },
    {
      name: "newer Worker",
      cliVersion: "0.9.1",
      workerVersion: "0.9.2",
      expectedCode: "cli_version_outdated",
      expectedHint: "npm install -g @podaerie/cli@latest",
    },
    {
      name: "missing pre-header Worker version",
      cliVersion: "0.9.2",
      workerVersion: null,
      expectedCode: "worker_version_unknown",
      expectedHint: "podaerie upgrade",
    },
  ])("emits non-fatal warning for $name while keeping management_api pass and exit_code 0", async ({
    cliVersion,
    workerVersion,
    expectedCode,
    expectedHint,
  }) => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\n`,
    );

    const report = await collectDoctorReport(root, {
      nodeVersion: "v24.0.0",
      cliVersion,
      env: {
        XDG_CONFIG_HOME: xdg,
        PODAERIE_ADMIN_TOKEN: "SENTINEL_ADMIN",
        PODAERIE_CLI_R2_ACCESS_KEY_ID: "SENTINEL_KEY",
        PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "SENTINEL_SECRET",
      },
      probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: workerVersion }),
      probeR2: async () => ({ status: "ok" }),
    });

    expect(report.exit_code).toBe(0);
    expect(report.next_action).toBeNull();
    const mgmt = report.data.checks.find(c => c.id === "management_api");
    expect(mgmt?.status).toBe("pass");
    expect(mgmt?.details?.worker_version).toBe(workerVersion);
    expect(report.issues).toEqual([
      expect.objectContaining({ code: expectedCode, severity: "warning", target: "management_api" }),
    ]);
    expect(report.issues[0]?.next_action).toContain(expectedHint);
    const rendered = renderDoctorText(report);
    expect(rendered.stdout[0]).toContain("1 warning");
    expect(rendered.stderr.join("\n")).toContain(`WARN ${expectedCode}`);
  });

  it("does not emit drift warnings for matching or non-semver (dev) Worker versions", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\n`,
    );

    for (const workerVersion of ["0.9.2", "dev"]) {
      const report = await collectDoctorReport(root, {
        nodeVersion: "v24.0.0",
        cliVersion: "0.9.2",
        env: {
          XDG_CONFIG_HOME: xdg,
          PODAERIE_ADMIN_TOKEN: "SENTINEL_ADMIN",
          PODAERIE_CLI_R2_ACCESS_KEY_ID: "SENTINEL_KEY",
          PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "SENTINEL_SECRET",
        },
        probeManagement: async () => ({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: workerVersion }),
        probeR2: async () => ({ status: "ok" }),
      });
      expect(report.exit_code).toBe(0);
      expect(report.issues).toEqual([]);
      expect(report.data.checks.find(c => c.id === "management_api")?.details?.worker_version).toBe(workerVersion);
    }
  });
});

describe("podaerie doctor CLI binary integration", () => {
  it("runs without cf, handles interrupted local recovery and pending receipts without modifying files, and keeps secrets out of stdout/stderr", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const cleanBin = await makeTempDir();
    const sAdmin = "SENTINEL_CLI_ADMIN_TOKEN_ABC";
    const sKey = "SENTINEL_CLI_R2_KEY_DEF";
    const sSecret = "SENTINEL_CLI_R2_SECRET_GHI";

    const nodeName = process.platform === "win32" ? "node.exe" : "node";
    await symlink(process.execPath, join(cleanBin, nodeName));

    let mgmtHits = 0;
    let r2Methods: string[] = [];
    let authStatus = 200;
    let workerVersionHeader: string | null = PODAERIE_VERSION;
    const mgmtServer = await serveFetch(async request => {
      mgmtHits++;
      if (authStatus === 401) return Response.json({ issues: [{ code: "unauthorized", message: "bad token" }] }, { status: 401 });
      if (new URL(request.url).pathname === "/v1/capabilities") {
        const headers: Record<string, string> = {};
        if (workerVersionHeader !== null) headers["PodAerie-Worker-Version"] = workerVersionHeader;
        return Response.json({ protocol_version: MANAGEMENT_PROTOCOL }, { headers });
      }
      return new Response("not found", { status: 404 });
    });

    const r2Server = await serveFetch(async request => {
      r2Methods.push(request.method);
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>pod-m</Name><KeyCount>1</KeyCount><MaxKeys>1</MaxKeys><IsTruncated>false</IsTruncated><Contents><Key>s-11111111/private-secret-object.mp3</Key></Contents></ListBucketResult>',
        { status: 200, headers: { "content-type": "application/xml" } },
      );
    });

    try {
      await mkdir(join(root, ".podaerie", "pending"), { recursive: true });
      const configContent = [
        `management_url = "${mgmtServer.url.origin}"`,
        `account_id = "${VALID_ACCOUNT}"`,
        'management_bucket = "pod-m"',
        `r2_endpoint = "${r2Server.url.origin}"`,
        'profile = "main"',
        "",
      ].join("\n");
      const reidentifyContent = JSON.stringify({
        version: 1,
        kind: "show",
        showId: "s-01234567",
        oldId: "s-01234567",
        newId: "s-12345678",
        files: ["show.toml"],
      });
      const pendingPath = join(root, ".podaerie", "pending", "12345678-1234-4234-8234-123456789abc.json");
      const pendingContent = '{"placeholder":true}';
      await writeFile(join(root, ".podaerie", "config.toml"), configContent);
      await writeFile(join(root, ".podaerie", "reidentify.json"), reidentifyContent);
      await writeFile(pendingPath, pendingContent);

      await mkdir(join(xdg, "podaerie"), { recursive: true });
      await writeFile(
        join(xdg, "podaerie", "credentials.toml"),
        `[profiles.main]\nadmin_token = "${sAdmin}"\nr2_access_key_id = "${sKey}"\nr2_secret_access_key = "${sSecret}"\n`,
      );

      // Isolated PATH without cf
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: cleanBin,
        XDG_CONFIG_HOME: xdg,
      };
      delete env.PODAERIE_PROFILE;
      delete env.PODAERIE_ADMIN_TOKEN;
      delete env.PODAERIE_CLI_R2_ACCESS_KEY_ID;
      delete env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY;

      // 1. Healthy run (even with interrupted reidentify.json and pending receipt, and no Shows, and no cf)
      const okJson = await runCli(["doctor", "--json"], root, env);
      expect(okJson.code).toBe(0);
      expect(okJson.stderr).toBe("");
      const parsedOk = JSON.parse(okJson.stdout);
      expect(parsedOk.version).toBe(1);
      expect(parsedOk.command).toBe("doctor");
      expect(parsedOk.exit_code).toBe(0);
      expect(parsedOk.issues).toEqual([]);
      expect(parsedOk.data.checks.find((c: { id: string }) => c.id === "management_api").details.worker_version).toBe(PODAERIE_VERSION);
      expect(r2Methods).toEqual(["GET"]);
      for (const forbidden of [sAdmin, sKey, sSecret, "private-secret-object.mp3"]) {
        expect(okJson.stdout).not.toContain(forbidden);
      }

      // 1b. Pre-header Worker emits non-fatal warning and preserves exit 0
      workerVersionHeader = null;
      const preHeaderJson = await runCli(["doctor", "--json"], root, env);
      expect(preHeaderJson.code).toBe(0);
      const parsedPreHeader = JSON.parse(preHeaderJson.stdout);
      expect(parsedPreHeader.data.checks.find((c: { id: string }) => c.id === "management_api").status).toBe("pass");
      expect(parsedPreHeader.data.checks.find((c: { id: string }) => c.id === "management_api").details.worker_version).toBeNull();
      expect(parsedPreHeader.issues).toEqual([
        expect.objectContaining({ code: "worker_version_unknown", severity: "warning" }),
      ]);
      expect(parsedPreHeader.next_action).toBeNull();
      workerVersionHeader = PODAERIE_VERSION;

      // Verify files untouched
      expect(await readFile(join(root, ".podaerie", "config.toml"), "utf8")).toBe(configContent);
      expect(await readFile(join(root, ".podaerie", "reidentify.json"), "utf8")).toBe(reidentifyContent);
      expect(await readFile(pendingPath, "utf8")).toBe(pendingContent);

      // 2. Partial failure (401 on management while R2 passes) in both text and JSON modes
      authStatus = 401;
      const failText = await runCli(["doctor"], root, env);
      expect(failText.code).toBe(1);
      expect(failText.stdout).toContain("[FAIL] management_api");
      expect(failText.stdout).toContain("[PASS] r2_management_bucket");
      expect(failText.stderr).toContain("management_auth_failed");
      for (const forbidden of [sAdmin, sKey, sSecret, "private-secret-object.mp3"]) {
        expect(failText.stdout).not.toContain(forbidden);
        expect(failText.stderr).not.toContain(forbidden);
      }

      const failJson = await runCli(["doctor", "--json"], root, env);
      expect(failJson.code).toBe(1);
      expect(failJson.stderr).toBe("");
      const parsedFail = JSON.parse(failJson.stdout);
      expect(parsedFail.exit_code).toBe(1);
      expect(parsedFail.issues.map((i: { code: string }) => i.code)).toEqual(["management_auth_failed"]);
      expect(parsedFail.data.checks.find((c: { id: string }) => c.id === "r2_management_bucket").status).toBe("pass");

      // 3. Invalid option exits 2 before making any remote request
      const hitsBeforeInvalid = mgmtHits;
      const r2CountBeforeInvalid = r2Methods.length;
      const invalidOpt = await runCli(["doctor", "--not-a-real-option"], root, env);
      expect(invalidOpt.code).toBe(2);
      expect(mgmtHits).toBe(hitsBeforeInvalid);
      expect(r2Methods.length).toBe(r2CountBeforeInvalid);

      const invalidOptJson = await runCli(["doctor", "--not-a-real-option", "--json"], root, env);
      expect(invalidOptJson.code).toBe(2);
      expect(JSON.parse(invalidOptJson.stdout).exit_code).toBe(2);
      expect(mgmtHits).toBe(hitsBeforeInvalid);
      expect(r2Methods.length).toBe(r2CountBeforeInvalid);
    } finally {
      await mgmtServer.stop(true);
      await r2Server.stop(true);
    }
  });
});
