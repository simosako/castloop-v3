import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ShowDO } from "../src";
import { selectedShow, selectedEpisode } from "../src/versions";
import { newGuid, audioFilename, type AudioMime } from "@castloop/domain";
export const id = "s-01234567",
  ep = "e-01234567";
export const base = (expected_revision: number) => ({
  expected_revision,
  operation_id: crypto.randomUUID(),
  protocol_version: 4 as const,
});
export const showText = `schema_version=1
id="${id}"
publish=true
title="Test"
description="Description"
website="https://example.com"
language="en"
timezone="UTC"
artwork="cover.png"
categories=[{name="Technology"}]
explicit=false`;
export const text = (eid = ep, time = "2020-01-01T00:00:00Z") => `schema_version=1
id="${eid}"
show_id="${id}"
publish=true
title="Episode"
description="Details"
timezone="UTC"
published_at=${time}`;
export const copier = env.COPIER as unknown as {
  reset(): Promise<void>;
  history(): Promise<string[]>;
  setFailure(path: string): Promise<void>;
};
export const feed = async () => (await env.DELIVERY_BUCKET.get(id + "/feed.xml"))?.text();
async function put(key: string) {
  const sha256 = "a".repeat(64);
  const object = await env.MANAGEMENT_BUCKET.put(key, "media", { customMetadata: { sha256 } });
  return { key, sha256, etag: object!.httpEtag, size: 5 };
}
async function setup(instance: ShowDO, storage: DurableObjectStorage) {
  const sql = storage.sql;
  await env.MANAGEMENT_BUCKET.delete(id + "/_maintenance/restore.json");
  const revision = () => Number(sql.exec("SELECT revision FROM show_control").toArray()[0]?.revision ?? 0);
  const submit = async (op: object) => {
    const r = await instance.operation(id, { ...base(revision()), ...op });
    if (!r.ok) throw Error(r.message);
    return r.data;
  };
  const batch = (episodes: object[], show?: object) =>
    submit({
      action: "metadata.batch",
      payload: { episodes, ...(show ? { show } : {}), ...(show && revision() > 0 ? { confirm_show_stop: true } : {}) },
    });
  const editShow = (toml: string) => batch([], { mode: "update", toml, original_sha256: selectedShow(sql, "current")!.sha256 });
  const edit = (toml: string, eid = ep) =>
    batch([
      {
        episode_id: eid,
        mode: "update",
        toml,
        original_sha256: selectedEpisode(sql, eid, "current")!.sha256,
        intent: "edit",
        proposed_at_ms: null,
      },
    ]);
  const create = (eid = ep, time?: string) => batch([{ episode_id: eid, mode: "create", toml: text(eid, time), guid: newGuid() }]);
  const audio = async (eid = ep, mime: AudioMime = "audio/mpeg") => {
    const op = base(revision());
    return submit({
      ...op,
      action: "audio.set",
      payload: {
        episode_id: eid,
        audio: await put(id + "/" + eid + "/_versions/" + op.operation_id + "/" + audioFilename(mime)),
        facts: { mime, duration_ms: 1000 },
      },
    });
  };
  const artwork = async (eid=ep,name="custom.png",hash="c".repeat(64)) => {
    const op=base(revision());
    const key=[id,eid,"_versions",op.operation_id,name].join("/");
    const obj=await env.MANAGEMENT_BUCKET.put(key,"image",{customMetadata:{sha256:hash}});
    await submit({...op,action:"cover.set",payload:{episode_id:eid,logical_name:name,
      cover:{key,etag:obj!.httpEtag,size:5,sha256:hash},facts:{mime:"image/png",width:1400,height:1400,color:"rgb",alpha:false}}});
    return key;
  };
  const recover = (episode_id?: string) => instance.recover(id, { ...base(revision()), episode_id });
  await copier.reset();
  await batch([], { mode: "create", toml: showText });
  const op = base(1);
  await submit({
    ...op,
    action: "cover.set",
    payload: {
      logical_name: "cover.png",
      cover: await put(id + "/_versions/" + op.operation_id + "/cover.png"),
      facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false },
    },
  });
  return { sql, revision, submit, batch, editShow, edit, create, audio, artwork, recover, storage, instance };
}
export function fixture(run: (context: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  return runInDurableObject(env.SHOWS.get(env.SHOWS.newUniqueId()), async (instance: ShowDO, state) =>
    run(await setup(instance, state.storage)),
  );
}
