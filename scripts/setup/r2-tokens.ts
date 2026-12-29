import { createHash } from "node:crypto";
import { promptSecret } from "../../packages/cli/src/config";
import type { ResourceNames } from "./args";

export interface R2KeyPair {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface R2CredentialsBundle {
  cli: R2KeyPair;
  copier: R2KeyPair;
  mode: "auto" | "manual";
}

export interface PermissionGroup {
  id: string;
  name: string;
  scopes?: string[];
}

export interface AccountTokenPolicy {
  effect: "allow" | "deny";
  permission_groups: Array<{ id: string }>;
  resources: Record<string, string>;
}

export interface CreatedAccountToken {
  id: string;
  value: string;
  name?: string;
}

export interface TokenProvisioner {
  listAccountTokenPermissionGroups(): Promise<PermissionGroup[]>;
  createAccountToken(name: string, policies: AccountTokenPolicy[]): Promise<CreatedAccountToken>;
}

const R2_BUCKET_READ_NAME = "Workers R2 Storage Bucket Item Read";
const R2_BUCKET_WRITE_NAME = "Workers R2 Storage Bucket Item Write";

export function bucketResourceKey(accountId: string, bucketName: string, jurisdiction = "default"): string {
  return `com.cloudflare.edge.r2.bucket.${accountId}_${jurisdiction}_${bucketName}`;
}

export function deriveR2SecretAccessKey(tokenValue: string): string {
  if (!tokenValue) throw new Error("Account API token response did not include a token value");
  return createHash("sha256").update(tokenValue, "utf8").digest("hex");
}

export function resolveR2PermissionGroupIds(groups: readonly PermissionGroup[]): { readId: string; writeId: string } {
  const find = (target: string) =>
    groups.find((group) => group.name.trim().toLowerCase() === target.toLowerCase())?.id;
  const readId = find(R2_BUCKET_READ_NAME);
  const writeId = find(R2_BUCKET_WRITE_NAME);
  if (!readId || !writeId) {
    const missing = [!readId && R2_BUCKET_READ_NAME, !writeId && R2_BUCKET_WRITE_NAME].filter(Boolean).join(", ");
    throw new Error(`Cloudflare account permission groups missing required R2 groups: ${missing}`);
  }
  return { readId, writeId };
}

export function buildCliTokenPolicies(
  accountId: string,
  managementBucket: string,
  perms: { readId: string; writeId: string },
): AccountTokenPolicy[] {
  return [
    {
      effect: "allow",
      permission_groups: [{ id: perms.readId }, { id: perms.writeId }],
      resources: { [bucketResourceKey(accountId, managementBucket)]: "*" },
    },
  ];
}

export function buildCopierTokenPolicies(
  accountId: string,
  managementBucket: string,
  deliveryBucket: string,
  perms: { readId: string; writeId: string },
): AccountTokenPolicy[] {
  return [
    {
      effect: "allow",
      permission_groups: [{ id: perms.readId }],
      resources: { [bucketResourceKey(accountId, managementBucket)]: "*" },
    },
    {
      effect: "allow",
      permission_groups: [{ id: perms.readId }, { id: perms.writeId }],
      resources: { [bucketResourceKey(accountId, deliveryBucket)]: "*" },
    },
  ];
}

export function isTokenPermissionError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /(?:401|403|9109|10000|forbidden|unauthorized|authentication error|not authorized|permission|unable to authenticate|insufficient)/i.test(
    text,
  );
}

export function manualR2GuidanceText(accountId: string, names: ResourceNames): string {
  return [
    "Manual R2 S3 credentials required.",
    `Create two R2 API tokens in the Cloudflare dashboard: https://dash.cloudflare.com/${accountId}/r2/api-tokens`,
    `  1. CLI R2 key (CASTLOOP_CLI_R2_*):`,
    `     - Bucket: ${names.managementBucket} (Object Read & Write)`,
    `  2. Copier R2 key (CASTLOOP_WORKER_R2_*):`,
    `     - Preferred: ${names.managementBucket} (Object Read) + ${names.deliveryBucket} (Object Read & Write)`,
    `     - Dashboard fallback if split permissions are unavailable: Object Read & Write on both ${names.managementBucket} and ${names.deliveryBucket}`,
    "You can either export CASTLOOP_CLI_R2_ACCESS_KEY_ID / CASTLOOP_CLI_R2_SECRET_ACCESS_KEY and",
    "CASTLOOP_WORKER_R2_ACCESS_KEY_ID / CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY, or enter them at the prompts below.",
  ].join("\n");
}

function validateNonEmptyCredential(label: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error(`Invalid or empty ${label}`);
  }
  return trimmed;
}

export async function readManualR2Credentials(options: {
  accountId: string;
  names: ResourceNames;
  env?: Readonly<Record<string, string | undefined>>;
  prompt?: (label: string) => Promise<string>;
  log?: (message: string) => void;
}): Promise<R2CredentialsBundle> {
  const env = options.env ?? process.env;
  const prompt = options.prompt ?? ((label: string) => promptSecret(label));
  const log = options.log ?? console.log;

  const envCliId = env.CASTLOOP_CLI_R2_ACCESS_KEY_ID?.trim();
  const envCliSecret = env.CASTLOOP_CLI_R2_SECRET_ACCESS_KEY?.trim();
  const envWorkerId = env.CASTLOOP_WORKER_R2_ACCESS_KEY_ID?.trim();
  const envWorkerSecret = env.CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY?.trim();

  if (!envCliId || !envCliSecret || !envWorkerId || !envWorkerSecret) {
    log(manualR2GuidanceText(options.accountId, options.names));
  }

  const cliAccessKeyId = validateNonEmptyCredential(
    "CASTLOOP_CLI_R2_ACCESS_KEY_ID",
    envCliId || (await prompt("CLI R2 Access Key ID (management bucket R/W)")),
  );
  const cliSecretAccessKey = validateNonEmptyCredential(
    "CASTLOOP_CLI_R2_SECRET_ACCESS_KEY",
    envCliSecret || (await prompt("CLI R2 Secret Access Key")),
  );
  const copierAccessKeyId = validateNonEmptyCredential(
    "CASTLOOP_WORKER_R2_ACCESS_KEY_ID",
    envWorkerId || (await prompt("Copier R2 Access Key ID (management R + delivery R/W)")),
  );
  const copierSecretAccessKey = validateNonEmptyCredential(
    "CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY",
    envWorkerSecret || (await prompt("Copier R2 Secret Access Key")),
  );

  return {
    cli: { accessKeyId: cliAccessKeyId, secretAccessKey: cliSecretAccessKey },
    copier: { accessKeyId: copierAccessKeyId, secretAccessKey: copierSecretAccessKey },
    mode: "manual",
  };
}

export async function provisionR2Credentials(options: {
  accountId: string;
  names: ResourceNames;
  manualR2Keys: boolean;
  provisioner: TokenProvisioner;
  env?: Readonly<Record<string, string | undefined>>;
  prompt?: (label: string) => Promise<string>;
  log?: (message: string) => void;
}): Promise<R2CredentialsBundle> {
  const log = options.log ?? console.log;
  if (options.manualR2Keys) {
    return readManualR2Credentials({
      accountId: options.accountId,
      names: options.names,
      env: options.env,
      prompt: options.prompt,
      log,
    });
  }

  try {
    const groups = await options.provisioner.listAccountTokenPermissionGroups();
    const perms = resolveR2PermissionGroupIds(groups);

    log(`Creating least-privilege CLI R2 token (${options.names.prefix}-cli-r2)...`);
    const cliToken = await options.provisioner.createAccountToken(
      `${options.names.prefix}-cli-r2`,
      buildCliTokenPolicies(options.accountId, options.names.managementBucket, perms),
    );
    if (!cliToken.id || !cliToken.value) {
      throw new Error("Cloudflare API did not return id/value for the CLI R2 token");
    }

    log(`Creating least-privilege Copier R2 token (${options.names.prefix}-copier-r2)...`);
    const copierToken = await options.provisioner.createAccountToken(
      `${options.names.prefix}-copier-r2`,
      buildCopierTokenPolicies(options.accountId, options.names.managementBucket, options.names.deliveryBucket, perms),
    );
    if (!copierToken.id || !copierToken.value) {
      throw new Error("Cloudflare API did not return id/value for the Copier R2 token");
    }

    return {
      cli: {
        accessKeyId: cliToken.id,
        secretAccessKey: deriveR2SecretAccessKey(cliToken.value),
      },
      copier: {
        accessKeyId: copierToken.id,
        secretAccessKey: deriveR2SecretAccessKey(copierToken.value),
      },
      mode: "auto",
    };
  } catch (error) {
    if (!isTokenPermissionError(error)) {
      throw error;
    }
    log(
      "Automatic R2 token creation was declined by Cloudflare (missing Account API Tokens permission). Falling back to manual R2 credentials.",
    );
    return readManualR2Credentials({
      accountId: options.accountId,
      names: options.names,
      env: options.env,
      prompt: options.prompt,
      log,
    });
  }
}

export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result;
}
