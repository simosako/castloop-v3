import { expect, test } from "bun:test";
import { collectSnapshot, fetchSnapshotPage, RejectedOperationError, submitOperation, UncertainOperationError } from "../src/api";
import type { MutationV2 as Operation } from "@castloop/domain";

const id = "s-01234567";
const ref = { key: "key", etag: '"etag"', size: 1, sha256: "a".repeat(64) };
const episode = { episode_id: "e-01234567", sha256:ref.sha256,toml:"source", deleted: false };

test("rejects repeated cursors and duplicate or unordered snapshot entries", async () => {
  const page = { protocol_version: 2, show_id: id, revision: 1, entries:[{episode_id:null,deleted:true},episode], next_cursor: "same" };
  const later = { ...episode, episode_id: "e-12345678" };
  await expect(collectSnapshot(id, async cursor => cursor ? { ...page, entries:[later] } : page)).rejects.toThrow("pagination did not advance");
  await expect(collectSnapshot(id, async () => ({ ...page, entries:[page.entries[0],later,episode], next_cursor: null }))).rejects.toThrow("unordered");
  await expect(collectSnapshot(id, async () => ({ ...page, entries:[page.entries[0],episode,episode], next_cursor: null }))).rejects.toThrow("duplicate");
});

test("mutation distinguishes explicit rejection from an uncertain response", async () => {
  const operation: Operation = { protocol_version: 2, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 1, action: "show.delete", payload: { confirmed: true } };
  const accepted = { protocol_version: 2 as const, operation_id: operation.operation_id, accepted_revision: 2, acceptance: "accepted" as const, targets:[],validation_issues: [], delivery: "pending" as const };
  expect(await submitOperation("https://example.test", "token", id, operation, async () => Response.json(accepted))).toEqual(accepted);
  const reject = async () => Response.json({ protocol_version: 2, operation_id: operation.operation_id, acceptance: "rejected", issues: [{ code: "revision_conflict", message: "stale" }] }, { status: 409 });
  await expect(submitOperation("https://example.test", "token", id, operation, reject)).rejects.toBeInstanceOf(RejectedOperationError);
  const collision = async () => Response.json({ protocol_version: 2, operation_id: operation.operation_id, acceptance: "rejected", issues: [{ code: "identity_conflict", path: "episodes.e-01234567.id", message: "in use" }] }, { status: 409 });
  try { await submitOperation("https://example.test", "token", id, operation, collision); throw new Error("expected rejection"); }
  catch (error) { expect(error).toBeInstanceOf(RejectedOperationError); expect(error).toMatchObject({ path: "episodes.e-01234567.id", operationMatched: true }); }
  const unidentified = async () => Response.json({ protocol_version: 2, operation_id: null, acceptance: "rejected", issues: [{ code: "identity_conflict", path: "episodes.e-01234567.id", message: "in use" }] }, { status: 409 });
  try { await submitOperation("https://example.test", "token", id, operation, unidentified); throw new Error("expected rejection"); }
  catch (error) { expect(error).toMatchObject({ operationMatched: false }); }
  await expect(submitOperation("https://example.test", "token", id, operation, async () => { throw new Error("disconnected"); })).rejects.toBeInstanceOf(UncertainOperationError);
  await expect(submitOperation("https://example.test", "token", id, operation, async () => Response.json({ error: "unavailable" }, { status: 503 }))).rejects.toBeInstanceOf(UncertainOperationError);
  await expect(submitOperation("https://example.test", "token", id, operation, async () => Response.json({ ...accepted, operation_id: "wrong" }))).rejects.toBeInstanceOf(UncertainOperationError);
});

test("authenticates snapshot requests and translates revision drift", async () => {
  let authorization = "";
  const transport = async (_input: URL, options: RequestInit) => {
    authorization = new Headers(options?.headers).get("authorization") ?? "";
    return Response.json({ issues: [{ code: "snapshot_revision_changed", message: "changed" }] }, { status: 409 });
  };
  await expect(fetchSnapshotPage("https://example.test", "token", id, undefined, transport)).rejects.toThrow("run pull again");
  expect(authorization).toBe("Bearer token");
  await expect(fetchSnapshotPage("http://example.test", "token", id, undefined, transport)).rejects.toThrow("HTTPS");
});

test("unchanged requires a successful guarded response with the matching ID and a current revision", async () => {
  const operation = { protocol_version: 2 as const, operation_id: crypto.randomUUID(), expected_revision: 7,
    action: "metadata.batch" as const, payload: { show: { mode: "update" as const, original_sha256: ref.sha256, toml:"source" }, episodes: [] } };
  const unchanged = { protocol_version: 2, operation_id: operation.operation_id, accepted_revision:7, acceptance:"unchanged", validation_issues:[],delivery:"applied",targets:[{episode_id:null,sha256:ref.sha256}] };
  const submit = (body: object, status = 200) => submitOperation("https://example.test", "token", id, operation, async () => Response.json(body, { status }));
  expect(await submit(unchanged)).toMatchObject(unchanged);
  expect(await submit({ ...unchanged, accepted_revision: 8 })).toMatchObject({ revision: 8 });
  for (const change of [{ operation_id: crypto.randomUUID() }, {accepted_revision:6},{accepted_revision:"7"},{protocol_version:1},{targets:[]}])
    await expect(submit({ ...unchanged, ...change })).rejects.toBeInstanceOf(UncertainOperationError);
  await expect(submit(unchanged, 503)).rejects.toBeInstanceOf(UncertainOperationError);
});

test("check collects diagnostics from every page and rejects a changed revision",async()=>{
  const {fetchCheck}=await import("../src/api");
  const run=(revision:number)=>fetchCheck("https://example.test","token",id,async(url,options)=>{
    expect(new Headers(options.headers).get("Castloop-Protocol")).toBe("2");
    const second=url.searchParams.get("cursor")==="next";
    return Response.json({protocol_version:2,show_id:id,revision:second?revision:1,delivery_base:"https://example.test",
      outcomes:[],delivery_paths:[],cleanup_claims:[],probes:1,incomplete:second,next_cursor:second?null:"next",
      issues:second?[]:[{path:"cover",code:"source_missing",message:"missing",severity:"error"}]});
  });
  expect((await run(1)).issues.map(i=>i.code)).toEqual(["source_missing","check_incomplete"]);
  await expect(run(2)).rejects.toThrow("Run check again");
});
