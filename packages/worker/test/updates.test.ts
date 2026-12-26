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
