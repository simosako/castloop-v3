import { randomBytes } from "node:crypto";
import { copyFile, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dir, "../..");
export const credentials = [
  "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN",
  "CASTLOOP_CLI_R2_ACCESS_KEY_ID", "CASTLOOP_CLI_R2_SECRET_ACCESS_KEY",
  "CASTLOOP_WORKER_R2_ACCESS_KEY_ID", "CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY",
];

export function validateEnvironment(env: Readonly<Record<string, string | undefined>>) {
  const missing = credentials.filter(key => !env[key]?.trim());
  if (missing.length) throw Error("Missing " + missing.join(", "));
  if (!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID!)) throw Error("Invalid CLOUDFLARE_ACCOUNT_ID");
}

export function workerOrigin(output: string, name: string) {
  const origin = output.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/g)
    ?.find(url => new URL(url).hostname.split(".")[0] === name);
  if (!origin) throw Error("Missing workers.dev URL for " + name);
  return origin;
}

export function ownedKeys(objects: {key: string}[], show?: string) {
  if (objects.length && (!show || !/^s-[0-9a-z]{8}$/.test(show) ||
    objects.some(item => !item.key.startsWith(show + "/")))) throw Error("Unexpected R2 keys, refusing deletion");
  return objects.map(item => item.key);
}

export async function command(args: string[], cwd: string, env: NodeJS.ProcessEnv, expected = 0) {
  const child = Bun.spawn(args, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 180_000 });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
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
  deliveryUrl = "";
  managementUrl = "";
  interrupted = false;

  constructor(readonly directory: string) {}
  check() { if (this.interrupted) throw Error("Interrupted"); }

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
    return { workers, namespaces, buckets: new Set<string>(buckets.map((b: {name: string}) => b.name)) };
  }

  private async assertEmpty() {
    const {workers, namespaces, buckets} = await this.inventory();
    if (workers.size || namespaces.size || buckets.size) throw Error("Cloud resources exist for " + this.prefix);
  }

  private async deploy(role: keyof typeof entrypoints, name: string, secrets?: Record<string, string>) {
    this.check();
    console.log("Deploying", role);
    const path = (file: string) => join(this.directory, file);
    const config = role === "delivery" ? "delivery/wrangler" : role === "copier" ? "worker/wrangler.copier" : "worker/wrangler";
    const {compatibility_date} = JSON.parse(await readFile(join(root, "packages", config + ".jsonc"), "utf8"));
    await writeFile(path("run.json"), JSON.stringify({ prefix: this.prefix, role, deliveryUrl: this.deliveryUrl, compatibilityDate: compatibility_date }));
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
      return await this.cf(...args);
    } finally {
      if (secrets) await unlink(path("secrets.json"));
    }
  }

  async create() {
    const auth = JSON.parse(await this.cf("auth", "whoami"));
    if (!auth.authenticated || !auth.tokenValid || !auth.accounts.some((a: {id: string}) =>
      a.id === process.env.CLOUDFLARE_ACCOUNT_ID)) throw Error("Account or authentication mismatch");
    await this.assertEmpty();
    await mkdir(join(this.directory, "node_modules"));
    await symlink(join(root, "node_modules/wrangler"), join(this.directory, "node_modules/wrangler"), "dir");
    await writeFile(join(this.directory, "package.json"), JSON.stringify({
      type: "module", devDependencies: { wrangler: (await Bun.file(join(root, "package.json")).json()).devDependencies.wrangler },
    }));
    await copyFile(join(import.meta.dir, "cloudflare.config.ts.template"), join(this.directory, "cloudflare.config.ts"));
    for (const name of [this.management, this.delivery]) {
      this.check();
      await this.cf("r2", "buckets", "create", "--name", name);
      this.buckets.add(name);
    }
    this.deliveryUrl = workerOrigin(await this.deploy("placeholder", this.delivery), this.delivery);
    await this.deploy("copier", this.copier, {
      CASTLOOP_WORKER_R2_ACCESS_KEY_ID: process.env.CASTLOOP_WORKER_R2_ACCESS_KEY_ID!,
      CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY: process.env.CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY!,
    });
    this.managementUrl = workerOrigin(await this.deploy("management", this.management, { ADMIN_TOKEN: this.admin }), this.management);
    await this.deploy("delivery", this.delivery);
  }

  async cleanup() {
    if (!this.workers.size && !this.buckets.size) return;
    console.log("Cleaning up", this.prefix);
    const errors: string[] = [];
    const attempt = async (fn: () => Promise<void>) => {
      try { await fn(); } catch (e) { errors.push(String(e)); }
    };
    const deployed = await this.list("workers");
    for (const name of [this.delivery, this.management, this.copier]) {
      if (!this.workers.has(name) || !deployed.has(name)) continue;
      await attempt(async () => {
        const refs = name === this.copier ? [] : ["--delete-with-references"];
        await this.cf("workers", "delete", name, "--force", ...refs);
      });
    }
    for (const name of this.buckets) await attempt(async () => {
      const objects = JSON.parse(await this.cf("r2", "objects", "list", "--bucket-name", name));
      const keys = ownedKeys(objects, this.show);
      if (keys.length) await this.cf("r2", "objects", "bulk-delete", "--bucket-name", name, "--body", JSON.stringify(keys), "--force");
      await this.cf("r2", "buckets", "delete", name, "--force");
    });
    await attempt(() => this.assertEmpty());
    if (errors.length) throw Error(errors.join("\n"));
    console.log("Verified removal of Workers, Durable Object namespaces and buckets");
  }
}
