/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { assertSourceOwnership, copyMediaObject, verifySourceRef } from "../src/objects";

const showId = "s-01234567";
const operationId = "12345678-1234-4234-8234-123456789abc";
test("rejects a media reference whose stored digest differs or is missing", async () => {
  const episodeId = "e-01234567", key = `${showId}/${episodeId}/_versions/${operationId}/audio.mp3`;
  const audioOwner = { kind: "audio" as const, showId, episodeId, operationId };
  const sha256 = "a".repeat(64);
  const object = await env.MANAGEMENT_BUCKET.put(key, "audio", { customMetadata: { sha256 } });
  const ref = { key, etag: object!.httpEtag, size: object!.size, sha256 };
  expect((await verifySourceRef(env.MANAGEMENT_BUCKET, ref, audioOwner)).key).toBe(key);
  await expect(verifySourceRef(env.MANAGEMENT_BUCKET, { ...ref, sha256: "b".repeat(64) }, audioOwner)).rejects.toThrow("digest");
  const withoutDigest = await env.MANAGEMENT_BUCKET.put(key, "audio");
  await expect(verifySourceRef(env.MANAGEMENT_BUCKET, { ...ref, etag: withoutDigest!.httpEtag }, audioOwner)).rejects.toThrow("digest");
});

test("media promotion signs one conditional server-side copy and validates its XML result", async () => {
  const config = { accountId: "a".repeat(32), sourceBucket: "private-bucket", deliveryBucket: "public-bucket", accessKeyId: "test", secretAccessKey: "test" };
  const key = `${showId}/e-01234567/_versions/${operationId}/audio.mp3`;
  const ref = { key, etag: '"opaque-etag"', size: 10, sha256: "a".repeat(64) };
  let count = 0;
  const success = async (request: Request) => {
    count++;
    expect(request.method).toBe("PUT");
    expect(request.body).toBeNull();
    expect(request.headers.get("x-amz-copy-source")).toBe(`/private-bucket/${key}`);
    expect(request.headers.get("x-amz-copy-source-if-match")).toBe(ref.etag);
    expect(request.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
    expect(request.headers.get("cache-control")).toContain("s-maxage=2592000");
    return new Response('<?xml version="1.0"?><CopyObjectResult><ETag>"copied"</ETag></CopyObjectResult>');
  };
  await copyMediaObject(config, ref, `${showId}/e-01234567/audio.mp3`, "audio/mpeg", success);
  expect(count).toBe(1);
  const failure = async () => { count++; return new Response("<Error><Code>PreconditionFailed</Code></Error>"); };
  await expect(copyMediaObject(config, ref, `${showId}/e-01234567/audio.mp3`, "audio/mpeg", failure)).rejects.toThrow("successful object result");
  expect(count).toBe(2);
  await expect(copyMediaObject(config, ref, "s-76543210/e-01234567/audio.mp3", "audio/mpeg", success)).rejects.toThrow("owner");
  expect(count).toBe(2);
});
