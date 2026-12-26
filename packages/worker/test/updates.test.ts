import { expect, test, vi } from "vitest";
import { fixture, id, ep, text, base, copier } from "./publication-fixture";
import { selectedEpisode } from "../src/versions";
import { managementRead } from "../src/management";
import { acceptMutation } from "../src/acceptance";
import { env } from "cloudflare:workers";
const due = Date.UTC(2090, 0, 1);
for (const crossing of ["before", "overdue", "publishing", "published", "failed", "other", "expired"])
  for (const force of [false, true])
    test("schedule rechecks " + crossing + " force=" + force, () =>
      fixture(async (f) => {
        const at = new Date(due).toISOString(),
          proposed = due + 60000;
        await f.create(ep, at);
        await f.audio();
        const edit = {
          mode: "update" as const,
          episode_id: ep,
          original_sha256: selectedEpisode(f.sql, ep, "current")!.sha256,
          toml: text(ep, new Date(proposed).toISOString()),
          intent: "schedule" as const,
          proposed_at_ms: proposed,
          ...(force ? { confirm_withdrawal: true as const } : {}),
        };
        const payload = { episodes: [edit] };
        expect(await managementRead(f.storage, id, "preview", "", { protocol_version: 4, payload })).toMatchObject({
          changes: [{ consent: "none" }],
        });
        const op = { ...base(f.revision()), action: "metadata.batch" as const, payload };
        if (crossing === "other") await f.create("e-00000001");
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(crossing === "expired" ? proposed : crossing === "before" ? due - 1 : due + 1);
        try {
          if (crossing === "publishing") f.sql.exec("UPDATE episodes SET status='publishing'");
          if (crossing === "failed") await copier.setFailure(ep);
          if (crossing === "published" || crossing === "failed") await f.instance.alarm();
          const result = acceptMutation(f.storage, env.MANAGEMENT_BUCKET, env.DELIVERY_BASE, id, op);
          if (["publishing", "failed", "expired"].includes(crossing) || (crossing === "published" && !force))
            await expect(result).rejects.toThrow(/unresolved|future|force/);
          else await expect(result).resolves.toMatchObject({ acceptance: "accepted" });
        } finally {
          clock.mockRestore();
        }
      }),
    );

test("Episode artwork preserves audio, guards same-name changes and clears back to inheritance", () =>
  fixture(async f => {
    await f.create();
    await f.audio();
    const current = () => selectedEpisode(f.sql,ep,"current")!;
    const before = current();
    await expect(f.edit(text()+'\nartwork="missing.png"')).rejects.toThrow("upload-cover");
    const op = base(f.revision());
    const key = [id,ep,"_versions",op.operation_id,"photo.png"].join("/");
    const sha256 = "c".repeat(64);
    const image = await env.MANAGEMENT_BUCKET.put(key,"bytes",{customMetadata:{sha256}});
    const upload = {...op,action:"cover.set",payload:{episode_id:ep,logical_name:"photo.png",
      cover:{key,sha256,size:5,etag:image!.httpEtag},facts:{mime:"image/png",width:1400,height:1400,color:"rgb",alpha:false}}};
    await f.submit(upload);
    expect(await f.submit(upload)).toMatchObject({acceptance:"already_accepted"});
    await expect(f.submit({...upload,operation_id:crypto.randomUUID()})).rejects.toThrow(/revision/i);
    expect(current()).toMatchObject({asset:before.asset,guid:before.guid,cover:key,metadata:{artwork:"photo.png"}});
    await f.edit(text()+'\nauthor="Guest"');
    expect(current()).toMatchObject({asset:before.asset,cover:null});
    expect(await managementRead(f.storage,id,"episodes/"+ep,"")).toMatchObject({
      author:{value:"Guest",source:"episode"},artwork:{value:"cover.png",source:"show"}});
  }));

test("clearing a missing replacement cover previews the same audio retention as publication", () =>
  fixture(async (f) => {
    await f.create();
    await f.audio();
    await f.artwork();
    const op = base(f.revision());
    const key = [id, ep, "_versions", op.operation_id, "custom.png"].join("/");
    const sha256 = "d".repeat(64);
    const obj = await env.MANAGEMENT_BUCKET.put(key, "image", { customMetadata: { sha256 } });
    await acceptMutation(f.storage, env.MANAGEMENT_BUCKET, env.DELIVERY_BASE, id, {
      ...op, action: "cover.set", payload: {
        episode_id: ep, logical_name: "custom.png",
        cover: { key, etag: obj!.httpEtag, size: 5, sha256 },
        facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false },
      },
    });
    await env.MANAGEMENT_BUCKET.delete(key);
    await f.recover(ep);
    expect(f.sql.exec("SELECT record_json FROM publication_outcomes WHERE target=?", ep).one().record_json)
      .toContain("episode_cover_missing");
    const payload = { episodes: [{
      episode_id: ep, mode: "update" as const, original_sha256: selectedEpisode(f.sql, ep, "current")!.sha256,
      toml: text(), intent: "edit" as const, proposed_at_ms: null,
    }] };
    const audio = () => f.sql.exec("SELECT object_key FROM delivery_refs WHERE target=?", ep).one().object_key;
    const before = audio();
    expect(await managementRead(f.storage, id, "preview", "", { protocol_version: 4, payload })).toMatchObject({
      changes: [{ audio: "none", artwork: "remove", feed: "write" }],
    });
    await f.batch(payload.episodes);
    expect(audio()).toBe(before);
    expect(f.sql.exec("SELECT status FROM episodes WHERE episode_id=?", ep).one().status).toBe("published");
    expect(f.sql.exec("SELECT * FROM delivery_refs WHERE target=?", "cover/" + ep).toArray()).toEqual([]);
  }));
