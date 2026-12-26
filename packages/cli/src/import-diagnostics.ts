export type ImportIssue = {
  code:string; severity:"error"|"warning"|"info"; path:string; message:string;
  episode_id?:string; episode_number?:number; position?:number;
};

export function summary(issues:ImportIssue[]) {
  const counts = {error:0,warning:0,info:0};
  for (const issue of issues) counts[issue.severity]++;
  return counts;
}

export function reportIssues(issues:ImportIssue[], verbose=false, print:(line:string)=>void=console.log) {
  const groups = new Map<string,ImportIssue[]>();
  const label = (i:ImportIssue) => i.episode_number ? "#"+i.episode_number : i.episode_id ?? "Show";
  for (const i of issues) {
    const key = [i.severity,i.code,i.message].join("\n");
    if (verbose || i.severity==="error") {
      print([i.severity,i.code,label(i),i.position ? "(RSS "+i.position+")" : "",i.path,i.message].filter(Boolean).join(" "));
    } else {
      const group = groups.get(key) ?? [];
      group.push(i);
      groups.set(key,group);
    }
  }
  for (const group of groups.values()) {
    const i=group[0]!;
    const names=group.length<=5 ? " ("+group.map(label).join(", ")+")" : "";
    print(i.severity+" "+i.code+" ×"+group.length+names+" "+i.message);
  }
  const counts=summary(issues);
  print(counts.error+" errors, "+counts.warning+" warnings, "+counts.info+" informational notices");
}

export function awaitingMedia(issue:Pick<ImportIssue,"code"|"path">,missing:string[]) {
  return missing.includes(issue.path) && (
    (issue.code==="show_cover_missing" && issue.path==="show.artwork") ||
    (issue.code==="episode_audio_missing" && /^episodes\.e-[0-9abcdefghjkmnpqrstvwxyz]{8}\.audio$/.test(issue.path))
  );
}
