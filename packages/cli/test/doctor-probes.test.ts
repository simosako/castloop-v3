import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { MANAGEMENT_PROTOCOL } from "@podaerie/domain";
import { probeManagementCapabilities, RejectedOperationError, requireGuards } from "../src/api";
import { probeR2ManagementBucket, type R2Connection } from "../src/r2";
import { serveFetch } from "./helpers";

const VALID_R2_CONFIG: R2Connection = {
  accountId: "0123456789abcdef0123456789abcdef",
  bucket: "pod-m",
  accessKeyId: "SENTINEL_R2_ACCESS_KEY",
  secretAccessKey: "SENTINEL_R2_SECRET_KEY",
};

describe("probeManagementCapabilities", () => {
  it("succeeds on valid authenticated protocol 4 capabilities", async () => {
    let seenMethod = "";
    let seenRedirect = "";
    let seenAuth = "";
    let seenProtocol = "";
    let seenUrl = "";
    const result = await probeManagementCapabilities("https://mgmt.example.com", "SENTINEL_VALID_TOKEN", {
      transport: async (url, init) => {
        seenUrl = url.toString();
        seenMethod = init.method ?? "";
        seenRedirect = init.redirect ?? "";
        const headers = new Headers(init.headers);
        seenAuth = headers.get("authorization") ?? "";
        seenProtocol = headers.get("podaerie-protocol") ?? "";
        return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      },
    });

    expect(result).toEqual({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: null });
    expect(seenUrl).toBe("https://mgmt.example.com/v1/capabilities");
    expect(seenMethod).toBe("GET");
    expect(seenRedirect).toBe("manual");
    expect(seenAuth).toBe("Bearer SENTINEL_VALID_TOKEN");
    expect(seenProtocol).toBe(String(MANAGEMENT_PROTOCOL));

    const versioned = await probeManagementCapabilities("https://mgmt.example.com", "SENTINEL_VALID_TOKEN", {
      transport: async () => Response.json(
        { protocol_version: MANAGEMENT_PROTOCOL },
        { headers: { "PodAerie-Worker-Version": "0.9.2" } },
      ),
    });
    expect(versioned).toEqual({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: "0.9.2" });

    const unsafeHeader = await probeManagementCapabilities("https://mgmt.example.com", "SENTINEL_VALID_TOKEN", {
      transport: async () => Response.json(
        { protocol_version: MANAGEMENT_PROTOCOL },
        { headers: { "PodAerie-Worker-Version": "0.9.2 secret token" } },
      ),
    });
    expect(unsafeHeader).toEqual({ status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: null });
  });

  it("distinguishes rejected/expired tokens (401) and forbidden requests (403) without inferring protocol", async () => {
    const rejected = await probeManagementCapabilities("https://mgmt.example.com", "expired-token", {
      transport: async () => Response.json({ protocol_version: 99, issues: [{ code: "unauthorized", message: "token expired" }] }, { status: 401 }),
    });
    expect(rejected).toEqual({ status: "auth_failed", http_status: 401 });

    const forbidden = await probeManagementCapabilities("https://mgmt.example.com", "valid-token", {
      transport: async () => new Response("Cloudflare Access Denied", { status: 403 }),
    });
    expect(forbidden).toEqual({ status: "forbidden", http_status: 403 });
  });

  it("distinguishes confirmed incompatible protocol version from 404 and malformed responses", async () => {
    const mismatch = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => Response.json({ protocol_version: 3 }),
    });
    expect(mismatch).toEqual({ status: "protocol_mismatch", observed_protocol: 3, expected_protocol: MANAGEMENT_PROTOCOL });

    const missing = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => new Response("Not Found", { status: 404 }),
    });
    expect(missing).toEqual({ status: "capabilities_missing", http_status: 404 });

    const malformedJson = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => new Response("<html>not json</html>", { status: 200 }),
    });
    expect(malformedJson).toEqual({ status: "malformed_response", http_status: 200 });

    const unexpectedShape = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => Response.json({ ok: true }),
    });
    expect(unexpectedShape).toEqual({ status: "malformed_response", http_status: 200 });

    const extraFieldsOnV4 = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => Response.json({ protocol_version: MANAGEMENT_PROTOCOL, extra: "unexpected" }),
    });
    expect(extraFieldsOnV4).toEqual({ status: "malformed_response", http_status: 200 });

    const oversized = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => new Response(" ".repeat(70 * 1024), { status: 200 }),
    });
    expect(oversized).toEqual({ status: "malformed_response", http_status: 200 });
  });

  it("rejects HTTP redirects without following or forwarding credentials", async () => {
    let targetHits = 0;
    const target = await serveFetch(async () => {
      targetHits++;
      return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
    });
    const redirector = await serveFetch(async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: `${target.url.origin}/v1/capabilities?secret=SHOULD_NOT_LEAK` },
      });
    });

    try {
      const result = await probeManagementCapabilities(redirector.url.origin, "SENTINEL_TOKEN");
      expect(result).toEqual({ status: "redirect", http_status: 302 });
      expect(targetHits).toBe(0);
    } finally {
      redirector.stop(true);
      target.stop(true);
    }
  });

  it("handles server errors, network errors, and finite timeouts", async () => {
    const serverError = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => new Response("boom", { status: 503 }),
    });
    expect(serverError).toEqual({ status: "server_error", http_status: 503 });

    const unreachable = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      transport: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(unreachable).toEqual({ status: "unreachable" });

    const timedOut = await probeManagementCapabilities("https://mgmt.example.com", "token", {
      timeoutMs: 30,
      transport: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    });
    expect(timedOut).toEqual({ status: "timeout" });
  });

  it("keeps existing requireGuards behavior unchanged on 404 and malformed 200", async () => {
    let mode: "404" | "malformed" = "404";
    const server = await serveFetch(async () => {
      if (mode === "404") return new Response("missing", { status: 404 });
      return new Response("not-json", { status: 200 });
    });
    try {
      await expect(requireGuards(server.url.origin, "token")).rejects.toMatchObject({
        code: "unsupported_worker",
        status: 501,
      });
      mode = "malformed";
      try {
        await requireGuards(server.url.origin, "token");
        throw new Error("expected failure");
      } catch (error) {
        expect(error).toBeInstanceOf(RejectedOperationError);
        expect((error as RejectedOperationError).code).toBe("unsupported_worker");
      }
    } finally {
      server.stop(true);
    }
  });
});

describe("probeR2ManagementBucket", () => {
  it("sends one bounded ListObjectsV2 (MaxKeys=1), succeeds on empty or populated bucket, ignores keys, and performs no reads/writes", async () => {
    const commands: unknown[] = [];
    const send = vi.fn(async (cmd: unknown, opts?: { abortSignal?: AbortSignal }) => {
      commands.push(cmd);
      expect(opts?.abortSignal).toBeInstanceOf(AbortSignal);
      return { Contents: [], IsTruncated: false };
    });
    const destroy = vi.fn();

    const emptyResult = await probeR2ManagementBucket(VALID_R2_CONFIG, { client: { send: send as never, destroy } });
    expect(emptyResult).toEqual({ status: "ok" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(commands[0]).toBeInstanceOf(ListObjectsV2Command);
    expect((commands[0] as ListObjectsV2Command).input).toEqual({ Bucket: "pod-m", MaxKeys: 1 });
    expect(destroy).not.toHaveBeenCalled(); // Caller-owned injected client is not destroyed.

    // Populated bucket with sensitive object keys: returns only { status: "ok" } and never exposes keys.
    const sendPopulated = vi.fn(async () => ({
      Contents: [{ Key: "s-secret12/e-secret34/_versions/private-audio.mp3" }],
      IsTruncated: true,
      NextContinuationToken: "SENTINEL_CONTINUATION",
    }));
    const populatedResult = await probeR2ManagementBucket(VALID_R2_CONFIG, {
      client: { send: sendPopulated as never, destroy },
    });
    expect(populatedResult).toEqual({ status: "ok" });
    expect(JSON.stringify(populatedResult)).not.toContain("private-audio");
    expect(JSON.stringify(populatedResult)).not.toContain("SENTINEL_CONTINUATION");
  });

  it("classifies denied access, auth failure, missing bucket, timeout, connectivity, 5xx, and ambiguous errors", async () => {
    const runWithError = (err: unknown, timeoutMs = 5000) => {
      const send = vi.fn(async () => {
        throw err;
      });
      return probeR2ManagementBucket(VALID_R2_CONFIG, {
        timeoutMs,
        client: { send: send as never, destroy: vi.fn() },
      });
    };

    expect(await runWithError(Object.assign(new Error("Access Denied for SENTINEL_KEY"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }))).toEqual({
      status: "access_denied",
    });

    expect(await runWithError(Object.assign(new Error("Invalid key SENTINEL"), { name: "InvalidAccessKeyId", $metadata: { httpStatusCode: 403 } }))).toEqual({
      status: "auth_failed",
    });

    expect(await runWithError(Object.assign(new Error("NoSuchBucket pod-m"), { name: "NoSuchBucket", $metadata: { httpStatusCode: 404 } }))).toEqual({
      status: "bucket_not_found",
    });

    expect(await runWithError(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }))).toEqual({
      status: "unreachable",
    });

    expect(await runWithError(Object.assign(new Error("Service Unavailable"), { $metadata: { httpStatusCode: 503 } }))).toEqual({
      status: "service_error",
      http_status: 503,
    });

    expect(await runWithError(new Error("Opaque SDK failure with SENTINEL_R2_SECRET_KEY"))).toEqual({
      status: "probe_failed",
    });

    const slowSend = vi.fn(
      (_cmd: unknown, opts?: { abortSignal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts?.abortSignal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );
    const timeoutResult = await probeR2ManagementBucket(VALID_R2_CONFIG, {
      timeoutMs: 30,
      client: { send: slowSend as never, destroy: vi.fn() },
    });
    expect(timeoutResult).toEqual({ status: "timeout" });
  });
});
