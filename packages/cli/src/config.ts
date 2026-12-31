import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseToml, stringifyToml } from "@podaerie/domain";
import { UsageError } from "./errors";

const configKeys = ["management_url", "account_id", "management_bucket", "delivery_bucket", "r2_endpoint", "delivery_base", "profile"] as const;
const secretKeys = ["admin_token", "r2_access_key_id", "r2_secret_access_key"] as const;
export const profileNamePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export type ConfigKey = typeof configKeys[number];
export type SecretKey = typeof secretKeys[number];
export type Config = Partial<Record<ConfigKey, string>>;
export type Secrets = Partial<Record<SecretKey, string>>;
export interface ParsedCredentials {
  legacy: Secrets;
  profiles: Record<string, Secrets>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validateProfileName(value: string): void {
  if (!profileNamePattern.test(value)) {
    throw new UsageError("profile must be 1–64 characters starting with lowercase alphanumeric, containing only a-z, 0-9, '.', '_' or '-'");
  }
}

function parseStringTable<K extends string>(text: string, keys: readonly K[]): Partial<Record<K, string>> {
  const object = parseToml(text);
  for (const [key, value] of Object.entries(object)) {
    if (!keys.includes(key as K) || typeof value !== "string") throw new Error(`Invalid configuration field: ${key}`);
  }
  return object as Partial<Record<K, string>>;
}

function validateOriginUrl(key: string, value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${key} must be an origin URL`); }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error(`${key} must be an HTTPS origin or local HTTP origin`);
  }
}

function validateConfigValue(key: ConfigKey, value: string): void {
  if (!value) throw new Error(`${key} cannot be empty`);
  if (key === "account_id" && !/^[a-f0-9]{32}$/.test(value)) throw new Error("account_id must be 32 lowercase hexadecimal characters");
  if ((key === "management_bucket" || key === "delivery_bucket") && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value)) throw new Error("Invalid R2 bucket name");
  if (key === "management_url" || key === "r2_endpoint" || key === "delivery_base") validateOriginUrl(key, value);
  if (key === "profile" && !profileNamePattern.test(value)) {
    throw new Error("profile must be 1–64 characters starting with lowercase alphanumeric, containing only a-z, 0-9, '.', '_' or '-'");
  }
}

function parseSecretsObject(object: Record<string, unknown>, context = ""): Secrets {
  const result: Secrets = {};
  for (const [key, value] of Object.entries(object)) {
    if (!secretKeys.includes(key as SecretKey) || typeof value !== "string") {
      throw new Error(`Invalid configuration field: ${context ? `${context}.${key}` : key}`);
    }
    result[key as SecretKey] = value;
  }
  return result;
}

export function parseCredentialsToml(text: string): ParsedCredentials {
  const raw = parseToml(text);
  const legacy: Secrets = {};
  const profiles: Record<string, Secrets> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "profiles") {
      if (!isPlainObject(value)) throw new Error("Invalid configuration field: profiles");
      for (const [name, table] of Object.entries(value)) {
        if (!profileNamePattern.test(name) || !isPlainObject(table)) {
          throw new Error(`Invalid configuration field: profiles.${name}`);
        }
        profiles[name] = parseSecretsObject(table, `profiles.${name}`);
      }
      continue;
    }
    if (!secretKeys.includes(key as SecretKey) || typeof value !== "string") {
      throw new Error(`Invalid configuration field: ${key}`);
    }
    legacy[key as SecretKey] = value;
  }
  return { legacy, profiles };
}

function stringifyCredentialsToml(data: ParsedCredentials): string {
  const output: Record<string, unknown> = {};
  for (const key of secretKeys) {
    if (data.legacy[key] !== undefined) output[key] = data.legacy[key];
  }
  const nonEmptyProfiles: Record<string, Secrets> = {};
  for (const name of Object.keys(data.profiles).sort()) {
    const entry = data.profiles[name];
    if (!entry) continue;
    const cleaned: Secrets = {};
    for (const key of secretKeys) {
      if (entry[key] !== undefined) cleaned[key] = entry[key];
    }
    if (Object.keys(cleaned).length > 0) nonEmptyProfiles[name] = cleaned;
  }
  if (Object.keys(nonEmptyProfiles).length > 0) output.profiles = nonEmptyProfiles;
  return stringifyToml(output);
}

async function atomicWrite(path: string, contents: string, mode: number): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { flag: "wx", mode });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
}

export function parseConfigToml(text: string): Config {
  const values = parseStringTable(text, configKeys);
  for (const key of configKeys) if (values[key] !== undefined) validateConfigValue(key, values[key]!);
  return values;
}

export async function readConfig(root: string): Promise<Config> {
  return parseConfigToml(await readFile(join(root, ".podaerie", "config.toml"), "utf8"));
}

export async function setConfigValue(root: string, key: string, value: string): Promise<void> {
  if (!configKeys.includes(key as ConfigKey)) throw new UsageError(`Unknown configuration key: ${key}`);
  try { validateConfigValue(key as ConfigKey, value); }
  catch (error) { throw new UsageError(error instanceof Error ? error.message : String(error)); }
  const values = await readConfig(root);
  values[key as ConfigKey] = value;
  await atomicWrite(join(root, ".podaerie", "config.toml"), stringifyToml(values), 0o600);
}

export function resolveProfile(config?: Config, environment: Readonly<Record<string, string | undefined>> = process.env, explicitProfile?: string): string | undefined {
  const selected = explicitProfile ?? (environment.PODAERIE_PROFILE || undefined) ?? config?.profile;
  if (selected !== undefined) validateProfileName(selected);
  return selected;
}

export async function resolveDeliveryBase(root: string, config?: Config): Promise<string | undefined> {
  let effectiveConfig = config;
  if (!effectiveConfig) {
    try { effectiveConfig = await readConfig(root); }
    catch { effectiveConfig = undefined; }
  }
  if (effectiveConfig?.delivery_base) return new URL(effectiveConfig.delivery_base).origin;
  try {
    const manifest = JSON.parse(await readFile(join(root, ".podaerie", "installation.json"), "utf8")) as { delivery_base?: unknown };
    if (typeof manifest.delivery_base === "string" && manifest.delivery_base) {
      validateOriginUrl("delivery_base", manifest.delivery_base);
      return new URL(manifest.delivery_base).origin;
    }
  } catch { /* Optional manifest fallback. */ }
  return undefined;
}

export function feedUrlFor(deliveryBase: string | undefined, showId: string): string | null {
  if (!deliveryBase) return null;
  return `${new URL(deliveryBase).origin}/${showId}/feed.xml`;
}

export function credentialsDirectory(environment: Readonly<Record<string, string | undefined>> = process.env): string {
  return join(environment.XDG_CONFIG_HOME || join(homedir(), ".config"), "podaerie");
}

export async function readCredentialsFile(directory: string): Promise<ParsedCredentials> {
  const path = join(directory, "credentials.toml");
  try { return parseCredentialsToml(await readFile(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { legacy: {}, profiles: {} }; throw error; }
}

export async function setSecret(directory: string, key: string, value: string, profile?: string): Promise<void> {
  if (!secretKeys.includes(key as SecretKey) || !value || /[\r\n\0]/.test(value)) throw new Error("Invalid credential name or value");
  if (profile !== undefined) validateProfileName(profile);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "credentials.toml");
  const data = await readCredentialsFile(directory);
  if (profile !== undefined) {
    data.profiles[profile] = { ...(data.profiles[profile] ?? {}), [key as SecretKey]: value };
  } else {
    data.legacy[key as SecretKey] = value;
  }
  await atomicWrite(path, stringifyCredentialsToml(data), 0o600);
  if (process.platform !== "win32") await chmod(path, 0o600);
}

export async function readSecrets(directory: string, environment: Readonly<Record<string, string | undefined>> = process.env, profile?: string): Promise<Secrets> {
  const effectiveProfile = (environment.PODAERIE_PROFILE || undefined) ?? profile;
  if (effectiveProfile !== undefined) validateProfileName(effectiveProfile);
  const data = await readCredentialsFile(directory);
  const values: Secrets = effectiveProfile !== undefined ? (data.profiles[effectiveProfile] ?? {}) : data.legacy;
  return {
    admin_token: environment.PODAERIE_ADMIN_TOKEN ?? values.admin_token,
    r2_access_key_id: environment.PODAERIE_CLI_R2_ACCESS_KEY_ID ?? values.r2_access_key_id,
    r2_secret_access_key: environment.PODAERIE_CLI_R2_SECRET_ACCESS_KEY ?? values.r2_secret_access_key,
  };
}

export async function listSecretProfiles(directory: string): Promise<{ legacy: SecretKey[] | null; profiles: { name: string; keys: SecretKey[] }[] }> {
  const data = await readCredentialsFile(directory);
  const legacyKeys = secretKeys.filter(key => data.legacy[key] !== undefined);
  const profiles = Object.keys(data.profiles).sort().map(name => ({
    name,
    keys: secretKeys.filter(key => data.profiles[name]?.[key] !== undefined),
  })).filter(entry => entry.keys.length > 0);
  return { legacy: legacyKeys.length > 0 ? legacyKeys : null, profiles };
}

/** Read one secret without echo; noninteractive users can use environment overrides. */
export async function promptSecret(label: string, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): Promise<string> {
  if (!input.isTTY || !output.isTTY || !input.setRawMode) throw new Error("A terminal is required; use environment variables for noninteractive use");
  const wasRaw = input.isRaw;
  output.write(`${label}: `);
  input.setRawMode(true);
  input.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      try { input.setRawMode(wasRaw); }
      catch (restoreError) { error ??= restoreError instanceof Error ? restoreError : new Error("Could not restore terminal mode"); }
      input.pause();
      output.write("\n");
      if (error) reject(error); else resolve(value);
    };
    const onEnd = () => finish(new Error("Terminal input ended before the credential was entered"));
    const onError = (error: Error) => finish(error);
    const onData = (chunk: Buffer) => {
      for (const byte of chunk) {
        if (byte === 3 || byte === 4 || byte === 27) { finish(new Error("Cancelled")); return; }
        if (byte === 13 || byte === 10) { finish(); return; }
        if (byte === 8 || byte === 127) value = value.slice(0, -1);
        else if (byte >= 32 && byte <= 126) value += String.fromCharCode(byte);
      }
    };
    input.on("data", onData);
    input.on("end", onEnd);
    input.on("error", onError);
  });
}
