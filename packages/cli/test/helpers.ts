import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable, type Writable } from "node:stream";

export interface TestServer {
  url: URL;
  port: number;
  stop: (closeActiveConnections?: boolean) => Promise<void>;
}

type FetchHandler = (request: Request) => Response | Promise<Response>;

export async function serveFetch(
  handlerOrOptions: FetchHandler | { hostname?: string; port?: number; fetch: FetchHandler },
): Promise<TestServer> {
  const handler = typeof handlerOrOptions === "function" ? handlerOrOptions : handlerOrOptions.fetch;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const addr = server.address() as AddressInfo;
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${addr.port}`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else {
          headers.set(key, value);
        }
      }
      const method = (req.method ?? "GET").toUpperCase();
      let body: Uint8Array | undefined;
      if (method !== "GET" && method !== "HEAD") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        }
        body = Buffer.concat(chunks);
      }
      const request = new Request(url, {
        method,
        headers,
        body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      });
      const response = await handler(request);
      const outHeaders: Record<string, string | string[]> = {};
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") return;
        outHeaders[key] = value;
      });
      const setCookies = response.headers.getSetCookie?.() ?? [];
      if (setCookies.length > 0) outHeaders["set-cookie"] = setCookies;
      res.writeHead(response.status, response.statusText, outHeaders);
      if (method === "HEAD" || response.body === null) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on("error", () => res.destroy());
      nodeStream.pipe(res);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" });
      }
      res.end(error instanceof Error ? error.message : String(error));
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const url = new URL(`http://127.0.0.1:${addr.port}/`);
  return {
    url,
    port: addr.port,
    stop: () => {
      server.closeAllConnections();
      return new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}

export interface SpawnResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function spawnCapture(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string | Buffer } = {},
): Promise<SpawnResult> {
  return new Promise((resolveResult, reject) => {
    const stdio: ["pipe" | "ignore", "pipe", "pipe"] = [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"];
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolveResult({
        code: code ?? (signal ? 1 : 0),
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.end(options.stdin);
    }
  });
}

export function spawnLive(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): {
  child: ChildProcessByStdio<null, Readable, Readable>;
  exited: Promise<SpawnResult>;
} {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
  const exited = new Promise<SpawnResult>((resolveResult, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolveResult({
        code: code ?? (signal ? 1 : 0),
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
  return { child, exited };
}
