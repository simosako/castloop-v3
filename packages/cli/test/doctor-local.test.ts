import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectDoctorLocal } from "../src/doctor-local";

const dirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "podaerie-doctor-local-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

const VALID_ACCOUNT = "0123456789abcdef0123456789abcdef";

describe("inspectDoctorLocal", () => {
  it("reports missing workspace without creating any files", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();

    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v22.23.0",
      env: { XDG_CONFIG_HOME: xdg },
    });

    expect(result.runtime.supported).toBe(true);
    expect(result.workspace.initialized).toBe(false);
    expect(result.issues.map(i => i.code)).toEqual(["workspace_not_initialized"]);
    expect(result.checks.find(c => c.id === "workspace_config")?.status).toBe("fail");
    expect(result.checks.find(c => c.id === "credentials")?.status).toBe("skip");
    expect(result.resolved.managementReady).toBe(false);
    expect(result.resolved.r2Ready).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  it("flags unsupported Node.js versions", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();

    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v22.22.9",
      env: { XDG_CONFIG_HOME: xdg },
    });

    expect(result.runtime.supported).toBe(false);
    expect(result.checks.find(c => c.id === "runtime")?.status).toBe("fail");
    expect(result.issues[0]?.code).toBe("node_version_unsupported");
  });

  it("detects malformed config.toml without leaking raw values", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const sentinel = "SENTINEL_BAD_CONFIG_SECRET_999";
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://user:${sentinel}@example.com/path"\n`,
    );

    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg },
    });

    const serialized = JSON.stringify({
      runtime: result.runtime,
      workspace: result.workspace,
      credentials: result.credentials,
      checks: result.checks,
      issues: result.issues,
    });
    expect(result.issues.map(i => i.code)).toEqual(["config_malformed"]);
    expect(serialized).not.toContain(sentinel);
    expect(result.resolved.managementReady).toBe(false);
    expect(result.resolved.r2Ready).toBe(false);
  });

  it("detects malformed credentials.toml without leaking sentinel secrets", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const sentinel = "SENTINEL_BROKEN_CREDS_TOKEN_888";
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\n`,
    );
    await mkdir(join(xdg, "podaerie"), { recursive: true });
    await writeFile(
      join(xdg, "podaerie", "credentials.toml"),
      `admin_token = "${sentinel}"\nunknown_bad_key = "${sentinel}"\n`,
    );

    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg },
    });

    const serialized = JSON.stringify({
      runtime: result.runtime,
      workspace: result.workspace,
      credentials: result.credentials,
      checks: result.checks,
      issues: result.issues,
    });
    expect(result.issues.map(i => i.code)).toEqual(["credentials_malformed"]);
    expect(result.credentials.file_status).toBe("malformed");
    expect(serialized).not.toContain(sentinel);
    expect(result.resolved.managementReady).toBe(false);
    expect(result.resolved.r2Ready).toBe(false);
  });

  it("loads legacy top-level credentials when no profile is configured", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const sAdmin = "SENTINEL_LEGACY_ADMIN";
    const sKey = "SENTINEL_LEGACY_R2_KEY";
    const sSecret = "SENTINEL_LEGACY_R2_SECRET";

    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\n`,
    );
    await mkdir(join(xdg, "podaerie"), { recursive: true });
    await writeFile(
      join(xdg, "podaerie", "credentials.toml"),
      `admin_token = "${sAdmin}"\nr2_access_key_id = "${sKey}"\nr2_secret_access_key = "${sSecret}"\n`,
    );

    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg },
    });

    expect(result.issues).toEqual([]);
    expect(result.workspace.profile).toBeNull();
    expect(result.workspace.profile_source).toBe("default");
    expect(result.credentials.admin_token).toEqual({ present: true, source: "legacy" });
    expect(result.credentials.r2_access_key_id).toEqual({ present: true, source: "legacy" });
    expect(result.credentials.r2_secret_access_key).toEqual({ present: true, source: "legacy" });
    expect(result.resolved.managementReady).toBe(true);
    expect(result.resolved.r2Ready).toBe(true);

    const publicReport = JSON.stringify({
      runtime: result.runtime,
      workspace: result.workspace,
      credentials: result.credentials,
      checks: result.checks,
      issues: result.issues,
    });
    for (const secret of [sAdmin, sKey, sSecret]) {
      expect(publicReport).not.toContain(secret);
    }
  });

  it("isolates named profiles and never borrows R2 credentials from legacy or another profile", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const sAdmin = "SENTINEL_STAGING_ADMIN";
    const sProdKey = "SENTINEL_PROD_R2_KEY";
    const sProdSecret = "SENTINEL_PROD_R2_SECRET";
    const sLegacyKey = "SENTINEL_LEGACY_R2_KEY";
    const sLegacySecret = "SENTINEL_LEGACY_R2_SECRET";

    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\nprofile = "staging"\n`,
    );
    await mkdir(join(xdg, "podaerie"), { recursive: true });
    await writeFile(
      join(xdg, "podaerie", "credentials.toml"),
      [
        `r2_access_key_id = "${sLegacyKey}"`,
        `r2_secret_access_key = "${sLegacySecret}"`,
        "",
        "[profiles.prod]",
        `r2_access_key_id = "${sProdKey}"`,
        `r2_secret_access_key = "${sProdSecret}"`,
        "",
        "[profiles.staging]",
        `admin_token = "${sAdmin}"`,
        "",
      ].join("\n"),
    );

    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg },
    });

    expect(result.workspace.profile).toBe("staging");
    expect(result.workspace.profile_source).toBe("config");
    expect(result.credentials.admin_token).toEqual({ present: true, source: "profile" });
    expect(result.credentials.r2_access_key_id).toEqual({ present: false, source: "missing" });
    expect(result.credentials.r2_secret_access_key).toEqual({ present: false, source: "missing" });
    expect(result.resolved.managementReady).toBe(true);
    expect(result.resolved.r2Ready).toBe(false);
    expect(result.resolved.secrets?.r2_access_key_id).toBeUndefined();
    expect(result.resolved.secrets?.r2_secret_access_key).toBeUndefined();
    expect(result.issues.map(i => i.code)).toEqual(["r2_credentials_missing"]);
    expect(result.issues[0]?.message).toContain("r2_access_key_id and r2_secret_access_key");

    const publicReport = JSON.stringify({
      runtime: result.runtime,
      workspace: result.workspace,
      credentials: result.credentials,
      checks: result.checks,
      issues: result.issues,
    });
    for (const secret of [sAdmin, sProdKey, sProdSecret, sLegacyKey, sLegacySecret]) {
      expect(publicReport).not.toContain(secret);
    }
  });

  it("applies PODAERIE_* environment precedence including empty-string overrides and PODAERIE_PROFILE", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    const sFileAdmin = "SENTINEL_FILE_ADMIN";
    const sEnvAdmin = "SENTINEL_ENV_ADMIN";
    const sProdKey = "SENTINEL_PROD_KEY";
    const sProdSecret = "SENTINEL_PROD_SECRET";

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
        `admin_token = "${sFileAdmin}"`,
        `r2_access_key_id = "${sProdKey}"`,
        `r2_secret_access_key = "${sProdSecret}"`,
        "",
      ].join("\n"),
    );

    // PODAERIE_PROFILE overrides config.profile; empty PODAERIE_CLI_R2_SECRET_ACCESS_KEY masks file value.
    const result = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: {
        XDG_CONFIG_HOME: xdg,
        PODAERIE_PROFILE: "prod",
        PODAERIE_ADMIN_TOKEN: sEnvAdmin,
        PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "",
      },
    });

    expect(result.workspace.profile).toBe("prod");
    expect(result.workspace.profile_source).toBe("env");
    expect(result.credentials.admin_token).toEqual({ present: true, source: "env" });
    expect(result.credentials.r2_access_key_id).toEqual({ present: true, source: "profile" });
    expect(result.credentials.r2_secret_access_key).toEqual({ present: false, source: "env_empty" });
    expect(result.resolved.managementReady).toBe(true);
    expect(result.resolved.secrets?.admin_token).toBe(sEnvAdmin);
    expect(result.resolved.r2Ready).toBe(false);
    expect(result.issues.map(i => i.code)).toEqual(["r2_credentials_missing"]);
    expect(result.issues[0]?.message).toContain("PODAERIE_CLI_R2_SECRET_ACCESS_KEY");

    const publicReport = JSON.stringify({
      runtime: result.runtime,
      workspace: result.workspace,
      credentials: result.credentials,
      checks: result.checks,
      issues: result.issues,
    });
    for (const secret of [sFileAdmin, sEnvAdmin, sProdKey, sProdSecret]) {
      expect(publicReport).not.toContain(secret);
    }
  });

  it("rejects invalid PODAERIE_PROFILE and control characters in secrets without leaking values", async () => {
    const root = await makeTempDir();
    const xdg = await makeTempDir();
    await mkdir(join(root, ".podaerie"), { recursive: true });
    await writeFile(
      join(root, ".podaerie", "config.toml"),
      `management_url = "https://mgmt.example.com"\naccount_id = "${VALID_ACCOUNT}"\nmanagement_bucket = "pod-m"\n`,
    );

    const badProfile = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: { XDG_CONFIG_HOME: xdg, PODAERIE_PROFILE: "../SENTINEL_BAD_PROFILE" },
    });
    expect(badProfile.issues.map(i => i.code)).toEqual(["profile_invalid"]);
    expect(JSON.stringify(badProfile.issues)).not.toContain("SENTINEL_BAD_PROFILE");

    const badControl = await inspectDoctorLocal(root, {
      nodeVersion: "v24.0.0",
      env: {
        XDG_CONFIG_HOME: xdg,
        PODAERIE_ADMIN_TOKEN: "SENTINEL_NEWLINE\nTOKEN",
        PODAERIE_CLI_R2_ACCESS_KEY_ID: "SENTINEL_KEY",
        PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "SENTINEL_SECRET\rVALUE",
      },
    });
    expect(badControl.issues.map(i => i.code)).toEqual(["admin_token_invalid", "r2_credentials_invalid"]);
    expect(badControl.resolved.managementReady).toBe(false);
    expect(badControl.resolved.r2Ready).toBe(false);
    expect(JSON.stringify(badControl.issues)).not.toContain("SENTINEL_");
  });
});
