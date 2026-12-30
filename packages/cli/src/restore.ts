import { MANAGEMENT_PROTOCOL, showIdPattern, holdV4Schema } from "@podaerie/domain";
import { managementRequest, requireGuards } from "./api";
import { readConfig, readSecrets, credentialsDirectory } from "./config";
import { confirmAction, CancelledOperation } from "./operations";
import { UsageError } from "./errors";
import { resolveShowId } from "./workspace";

type Options = {
  approved?: { revision:number; copies:number; episodes:string[] };
  yes?: boolean;
  json?: boolean;
  status?: boolean;
  time?: string;
  bookmark?: string;
  undo?: boolean;
  cancel?: boolean;
  getBookmark?: boolean;
};
export async function recoveryCommand(explicitShow: string | undefined, mode: "restore" | "restore-resume" | "recover", options: Options) {
  const show = await resolveShowId(process.cwd(), explicitShow);
  const config = await readConfig(process.cwd());
  const url = config.management_url;
  const { admin_token: token } = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!url || !token) throw Error("Configure the management URL and admin token");
  await requireGuards(url, token, show);
  const post = async (route: string, input: object) => {
    const result = (await managementRequest(url, token, show, route, { protocol_version: MANAGEMENT_PROTOCOL, ...input })) as Record<string, unknown>;
    if (result?.protocol_version !== MANAGEMENT_PROTOCOL) throw Error("Unexpected recovery response");
    return result;
  };
  const status = () => post("restore", { action: "status" });
  const report = (data: object) => {
    if (options.approved) return;
    if (options.json) console.log(JSON.stringify({ version: 1, show_id: show, data, exit_code: 0 }));
    else console.log(JSON.stringify(data, null, 2));
  };
  async function confirm(message: string) {
    if (options.json && !options.yes) throw new CancelledOperation("Pass --yes to confirm in JSON mode");
    await confirmAction(message, options.yes);
  }
  if (mode === "restore") {
    const { time, bookmark, undo, cancel, getBookmark } = options;
    if ([time, bookmark, undo, cancel, getBookmark, options.status].filter((x) => x !== undefined).length !== 1)
      throw new UsageError("Choose one of --time, --bookmark, --get-bookmark, --status, --undo or --cancel");
    if (getBookmark) return report(await post("restore", { action: "bookmark" }));
    const before = await status();
    if (options.status) return report(before);
    const action = cancel ? "cancel" : undo ? "undo" : "start";
    await confirm(`${action} recovery of ${show} ${time ?? bookmark ?? ""}? Updates and alarms pause during recovery.`);
    const body = undo || cancel ? { hold_id: holdV4Schema.parse(before).hold_id } : { time, bookmark };
    try {
      return report(await post("restore", { action, confirmed: true, ...body }));
    } catch (error) {
      if (cancel) throw error;
      // A successful ctx.abort disconnects this RPC. Never replay a rewind.
      const after = await status();
      if (after.hold_id && after.hold_id !== before.hold_id && after.outcome === "applied") return report(after);
      throw Error(`Rewind unconfirmed. Run podaerie restore ${show} --status before retrying. ${String(error)}`);
    }
  }
  const hold = holdV4Schema.parse(mode === "recover" ? await post(mode, { action: "current" }) : await status());
  if (!hold.allowed_actions.includes("preview")) throw Error("Check restore status before proceeding");
  const preview = await post(mode, { action: "preview", hold_id: hold.hold_id });
  const { hold_id, attempt_id, revision, evaluation_time_ms, expected_count } = preview;
  if (hold_id !== hold.hold_id || !attempt_id || !Number.isSafeInteger(expected_count) || !Array.isArray(preview.episodes))
    throw Error("Invalid rebuild preview");
  if (options.approved && (revision !== options.approved.revision || expected_count !== options.approved.copies ||
      !preview.publish || preview.episodes.join() !== options.approved.episodes.join()))
    throw Error("Publication set changed. Inspect the Show before restarting recovery.");
  const bound = { hold_id, attempt_id, revision, evaluation_time_ms };
  async function batches(action: "verify" | "copy") {
    let offset = 0;
    do {
      const r = await post(mode, { ...bound, action, offset });
      if (
        r.attempt_id !== attempt_id ||
        typeof r.offset !== "number" ||
        !Number.isSafeInteger(r.offset) ||
        (r.offset <= offset && expected_count !== 0) ||
        r.offset > Number(expected_count)
      )
        throw Error("Unexpected recovery offset");
      offset = r.offset;
    } while (offset !== expected_count);
  }
  await batches("verify");
  if (!options.json && !options.approved) console.log("Episodes to publish", preview.episodes.join(", ") || "(none)");
  await confirm(
    `Reset public delivery for ${show} at revision ${revision} with downtime? Feed enabled: ${preview.publish}. ${expected_count} media objects. Withdrawn Episodes may return.`,
  );
  await post(mode, { ...bound, action: "reset", confirm_publication: true, confirm_downtime: true });
  if (expected_count) await batches("copy");
  report(await post(mode, { ...bound, action: "finalize" }));
}
