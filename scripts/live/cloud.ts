import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, open, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const root = resolve(SCRIPT_DIR, "../..");
export const credentials = [
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "PODAERIE_CLI_R2_ACCESS_KEY_ID",
  "PODAERIE_CLI_R2_SECRET_ACCESS_KEY",
  "PODAERIE_WORKER_R2_ACCESS_KEY_ID",
  "PODAERIE_WORKER_R2_SECRET_ACCESS_KEY",
];

export function liveMode(args: string[]) {
  if (args.length === 0) return "smoke";
  if (args.length !== 1 || !["--recovery", "--scale"].includes(args[0]!)) throw Error("Expected --recovery or --scale");
  return args[0]!.slice(2);
}

export function validateEnvironment(env: Readonly<Record<string, string | undefined>>) {
  const missing = credentials.filter((key) => !env[key]?.trim());
  if (missing.length) throw Error("Missing " + missing.join(", "));
  if (!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID!)) throw Error("Invalid CLOUDFLARE_ACCOUNT_ID");
}

export function workerOrigin(output: string, name: string) {
  const origin = output
    .match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/g)
    ?.find((url) => new URL(url).hostname.split(".")[0] === name);
  if (!origin) throw Error("Missing workers.dev URL for " + name);
  return origin;
}

export function ownedKeys(objects: { key: string }[], show?: string, second?: string) {
  if (
    objects.length &&
    (!show ||
      !/^s-[0-9a-z]{8}$/.test(show) ||
      objects.some(
        (item) => !item.key.startsWith(show + "/") && !(second && /^s-[0-9a-z]{8}$/.test(second) && item.key.startsWith(second + "/")),
      ))
  )
    throw Error("Unexpected R2 keys, refusing deletion");
  return objects.map((item) => item.key);
}

export async function allKeys(list: (after?: string) => Promise<{ key: string }[]>, show?: string, second?: string) {
  const keys: string[] = [];
  for (;;) {
    const page = ownedKeys(await list(keys.at(-1)), show, second);
    if (!page.length) return keys;
    for (const key of page) {
      if (keys.length && key <= keys.at(-1)!) throw Error("R2 pagination did not advance");
      keys.push(key);
    }
  }
}

export async function command(args: string[], cwd: string, env: NodeJS.ProcessEnv, expected = 0) {
  const [cmd, ...rest] = args;
  if (!cmd) throw Error("Missing command");
  const timeoutMs = args.some((arg) => arg === "check" || arg === "publish" || arg === "recover" || arg === "restore-resume") ? 900_000 : 180_000;
  const { code, out, err } = await new Promise<{ code: number; out: string; err: string }>((resolveResult, reject) => {
    const child = spawn(cmd, rest, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 2_000);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();
    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      reject(error);
    });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const outStr = Buffer.concat(stdoutChunks).toString("utf8");
      const errStr = Buffer.concat(stderrChunks).toString("utf8");
      if (timedOut) {
        const timeoutMsg = `Command timed out after ${timeoutMs}ms`;
        resolveResult({ code: exitCode ?? 124, out: outStr, err: errStr ? `${errStr}\n${timeoutMsg}` : timeoutMsg });
        return;
      }
      resolveResult({ code: exitCode ?? (signal ? 1 : 0), out: outStr, err: errStr });
    });
  });
  if (code !== expected) {
    const label = args.slice(0, 3).join(" ");
    throw Error(`${label} exited ${code}, expected ${expected}. ${(err || out).slice(-900)}`);
  }
  return args[0] === "cf" && args[1] === "deploy" ? out + "\n" + err : out;
}

const entrypoints = {
  placeholder: "export default { fetch() { return new Response(null, {status:404}) } }",
  copier: 'export {default} from "../../packages/worker/src/copier"',
  management: 'export {default,ShowDO,Notifier,Routing} from "../../packages/worker/src/index"',
  delivery: 'export {default} from "../../packages/delivery/src/index"',
};

export class Installation {
  readonly prefix = "cl-live-" + randomBytes(8).toString("hex");
  readonly admin = randomBytes(32).toString("hex");
  readonly management = this.prefix + "-m";
  readonly delivery = this.prefix + "-d";
  readonly copier = this.prefix + "-c";
  readonly workers = new Set<string>();
  readonly buckets = new Set<string>();
  show?: string;
  second?: string;
  async persist() {
    await writeFile(
      join(this.directory, "resources.json"),
      JSON.stringify({
        account: process.env.CLOUDFLARE_ACCOUNT_ID,
        prefix: this.prefix,
        show: this.show,
        second: this.second,
        workers: [this.management, this.delivery, this.copier],
        buckets: [this.management, this.delivery],
      }),
      { mode: 0o600 },
    );
  }
  async download(show: string) {
    const path = join(this.directory, "show.sqlite");
    await this.cf("durable-objects", "export", "--worker", this.management, "--class", "ShowDO", "--name", show, "--output", path);
    const info = await stat(path);
    const handle = await open(path, "r");
    let magic = "";
    try {
      const header = Buffer.alloc(15);
      const { bytesRead } = await handle.read(header, 0, 15, 0);
      magic = header.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
    if (magic !== "SQLite format 3") throw Error("Invalid SQLite download");
    console.log("SQLite download", info.size, "bytes");
  }
  deliveryUrl = "";
  managementUrl = "";
  interrupted = false;

  constructor(readonly directory: string) {}
  check() {
    if (this.interrupted) throw Error("Interrupted");
  }

  private cf(...args: string[]) {
    const env = { ...process.env, CI: "true" };
    for (const name of credentials.slice(2)) delete (env as NodeJS.ProcessEnv)[name];
    return command(["cf", ...args], args[0] === "deploy" ? this.directory : root, env);
  }

  private async list(...args: string[]) {
    const names = new Set<string>();
    for (let page = 1; ; page++) {
      const items = JSON.parse(await this.cf(...args, "list", "--per-page", "100", "--page", String(page)));
      if (!Array.isArray(items)) throw Error("Unexpected cf list output");
      for (const item of items) {
        if (typeof item.name !== "string") throw Error("Missing resource name");
        if (item.name.startsWith(this.prefix)) names.add(item.name);
      }
      if (items.length < 100) return names;
    }
  }

  private async inventory() {
    const workers = await this.list("workers");
    const namespaces = await this.list("durable-objects", "namespaces");
    const { buckets } = JSON.parse(await this.cf("r2", "buckets", "list", "--name-contains", this.prefix));
    return { workers, namespaces, buckets: new Set<string>(buckets.map((b: { name: string }) => b.name)) };
  }

  private async assertEmpty() {
    const { workers, namespaces, buckets } = await this.inventory();
    if (workers.size || namespaces.size || buckets.size) throw Error("Cloud resources exist for " + this.prefix);
  }

  private async deploy(role: keyof typeof entrypoints, name: string, secrets?: Record<string, string>) {
    this.check();
    console.log("Deploying", role);
    const path = (file: string) => join(this.directory, file);
    const config = role === "delivery" ? "delivery/wrangler" : role === "copier" ? "worker/wrangler.copier" : "worker/wrangler";
    const { compatibility_date } = JSON.parse(await readFile(join(root, "packages", config + ".jsonc"), "utf8"));
    await writeFile(
      path("run.json"),
      JSON.stringify({ prefix: this.prefix, role, deliveryUrl: this.deliveryUrl, compatibilityDate: compatibility_date }),
    );
    await writeFile(path("entry.ts"), entrypoints[role]);
    const args = ["deploy", "--no-provision"];
    if (secrets) {
      await writeFile(path("secrets.json"), JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
      args.push("--secrets-file", "secrets.json");
    }
    try {
      await this.cf(...args, "--dry-run");
      this.check();
      // A timeout can occur after upload and before cf returns the deployment URL.
      this.workers.add(name);
      try {
        return await this.cf(...args);
      } catch (error) {
        if (!String(error).includes("[10007]")) throw error;
        await delay(4000);
        this.check();
        return await this.cf(...args);
      }
    } finally {
      if (secrets) await unlink(path("secrets.json"));
    }
  }

  async create() {
    const auth = JSON.parse(await this.cf("auth", "whoami"));
    if (
      !auth.authenticated ||
      !auth.tokenValid ||
      !auth.accounts.some((a: { id: string }) => a.id === process.env.CLOUDFLARE_ACCOUNT_ID)
    )
      throw Error("Account or authentication mismatch");
    await this.assertEmpty();
    await this.persist();
    await mkdir(join(this.directory, "node_modules"));
    await symlink(join(root, "node_modules/wrangler"), join(this.directory, "node_modules/wrangler"), "dir");
    await writeFile(
      join(this.directory, "package.json"),
      JSON.stringify({
        type: "module",
        devDependencies: { wrangler: JSON.parse(await readFile(join(root, "package.json"), "utf8")).devDependencies.wrangler },
      }),
    );
    await copyFile(join(SCRIPT_DIR, "cloudflare.config.ts.template"), join(this.directory, "cloudflare.config.ts"));
    for (const name of [this.management, this.delivery]) {
      this.check();
      await this.cf("r2", "buckets", "create", "--name", name);
      this.buckets.add(name);
    }
    this.deliveryUrl = workerOrigin(await this.deploy("placeholder", this.delivery), this.delivery);
    await this.deploy("copier", this.copier, {
      PODAERIE_WORKER_R2_ACCESS_KEY_ID: process.env.PODAERIE_WORKER_R2_ACCESS_KEY_ID!,
      PODAERIE_WORKER_R2_SECRET_ACCESS_KEY: process.env.PODAERIE_WORKER_R2_SECRET_ACCESS_KEY!,
    });
    this.managementUrl = workerOrigin(await this.deploy("management", this.management, { ADMIN_TOKEN: this.admin }), this.management);
    await this.deploy("delivery", this.delivery);
  }

  async cleanup() {
    if (!this.workers.size && !this.buckets.size) return;
    console.log("Cleaning up", this.prefix);
    const errors: string[] = [];
    const attempt = async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        errors.push(String(e));
      }
    };
    const keysFor = (name: string) =>
      allKeys(
        async (after) =>
          JSON.parse(
            await this.cf(
              "r2",
              "objects",
              "list",
              "--bucket-name",
              name,
              "--per-page",
              "500",
              ...(after ? ["--start-after", after] : []),
            ),
          ),
        this.show,
        this.second,
      );
    const existing = await this.inventory();
    const inventory = new Map<string, string[]>();
    for (const bucket of this.buckets) if (existing.buckets.has(bucket)) inventory.set(bucket, await keysFor(bucket));
    const deployed = existing.workers;
    for (const name of [this.delivery, this.management, this.copier]) {
      if (!this.workers.has(name) || !deployed.has(name)) continue;
      await attempt(async () => {
        const refs = name === this.copier ? [] : ["--delete-with-references"];
        await this.cf("workers", "delete", name, "--force", ...refs);
      });
    }
    for (const name of inventory.keys())
      await attempt(async () => {
        const keys = inventory.get(name)!;
        for (let i = 0; i < keys.length; i += 200)
          await this.cf(
            "r2",
            "objects",
            "bulk-delete",
            "--bucket-name",
            name,
            "--body",
            JSON.stringify(keys.slice(i, i + 200)),
            "--force",
          );
        if ((await keysFor(name)).length) throw Error("Bucket is still populated");
        await this.cf("r2", "buckets", "delete", name, "--force");
      });
    await attempt(() => this.assertEmpty());
    if (errors.length) throw Error(errors.join("\n"));
    console.log("Verified removal of Workers, Durable Object namespaces and buckets");
  }
}
