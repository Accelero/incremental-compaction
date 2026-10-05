import type { Feedback } from "./protocol.ts";
/** Renderer-independent text. No feedback is appended to model-visible tool content. */
export function feedbackLines(events: Feedback[], expanded: boolean): string[] {
  return events.flatMap(event => {
    const state = event.result?.status ?? "running";
    const result = event.result;
    const title = `${event.synthetic ? "[synthetic] " : ""}${event.presentation.label}: ${event.presentation.summary} · ${state}${result ? ` · ${Math.round(result.duration_ms)}ms · exit ${result.exit_code}` : ""}`;
    if (!expanded) return [title];
    return [title, ...event.input.files.map(f => `  ${f.path}${f.lines ? `:${f.lines.start}-${f.lines.end}` : ""}`),
      ...event.result?.files?.map(f => `  ${f.action ?? "read"} ${f.path}${f.additions !== undefined ? ` +${f.additions}` : ""}${f.deletions !== undefined ? ` -${f.deletions}` : ""}`) ?? [],
      event.result?.summary ?? event.progress?.summary ?? "", event.error ? `${event.error.code}: ${event.error.message}` : "",
      ...[...event.content?.diffs ?? [], ...event.content?.previews ?? []].map(p => `${p.path}\n${p.text}${p.truncated ? "\n[preview truncated]" : ""}${p.omitted_reason ? `\n[preview omitted: ${p.omitted_reason}]` : ""}`)].filter(Boolean);
  });
}
