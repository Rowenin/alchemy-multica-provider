import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { projectResourceRecord, wireFields } from "./Api.ts";
import type { makeClient } from "./Client.ts";
import { projectResourceInput, type ProjectResourceProps } from "./relationships.ts";

type Attachment = typeof projectResourceRecord.Type;
type Key = Pick<Attachment, "projectId" | "id">;
type Desired = ReturnType<typeof projectResourceInput>;

function matchesRef(row: Attachment, desired: Desired) {
  const a = row.resourceRef;
  const b = desired.resourceRef;
  if ("url" in a && "url" in b)
    return a.url === b.url.trim() && (a.ref ?? "") === (b.ref ?? "").trim() &&
      (a.defaultBranchHint ?? "") === (b.defaultBranchHint ?? "").trim();
  return "daemonId" in a && "daemonId" in b && a.daemonId === b.daemonId.trim() &&
    a.localPath === b.localPath.trim() && (a.executionMode ?? "in_place") === (b.executionMode ?? "in_place");
}

export function attachmentLifecycle(client: ReturnType<typeof makeClient>) {
  const list = (projectId: string) =>
    client.callAs(S.Struct({ resources: S.Array(projectResourceRecord) }))("ListProjectResources", {
      params: { id: projectId },
    }).pipe(Effect.map((data) => data.resources), Effect.catchIf((e) => e.status === 404, () => Effect.succeed([])));
  const lookup = (key: Key) => list(key.projectId).pipe(Effect.map((rows) => rows.find((row) => row.id === key.id)));
  const remove = (key: Key) => client.call("DeleteProjectResource", {
    params: { id: key.projectId, resourceId: key.id },
  }).pipe(Effect.asVoid, Effect.catchIf((e) => e.status === 404, () => Effect.undefined));
  const recover = (props: ProjectResourceProps) => {
    const desired = projectResourceInput(props);
    return list(desired.projectId).pipe(Effect.map((rows) => rows.find((row) => matchesRef(row, desired))));
  };
  return {
    lookup,
    read: ({ output, olds }: { output?: Attachment; olds?: ProjectResourceProps }) =>
      output ? lookup(output) : olds ? recover(olds) : Effect.undefined,
    diff: ({ output, news }: { output?: Attachment; news: Input<ProjectResourceProps> }) => Effect.sync(() => {
      if (!output || !isResolved(news)) return;
      const desired = projectResourceInput(news);
      if (desired.projectId !== output.projectId || desired.resourceType !== output.resourceType)
        return { action: "replace" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output, olds }: { news: ProjectResourceProps; output?: Attachment; olds?: ProjectResourceProps }) {
      const { projectId, resourceType, ...fields } = projectResourceInput(news);
      const moved = output && (projectId !== output.projectId || resourceType !== output.resourceType);
      const existing = output && !moved ? yield* lookup(output) : yield* recover(news);
      const params = { id: projectId };
      const result = existing
        ? yield* client.callAs(projectResourceRecord)("UpdateProjectResource", {
            params: { ...params, resourceId: existing.id },
            json: wireFields({ ...fields, label: fields.label ?? (olds?.label != null ? null : fields.label) }),
          })
        : yield* client.callAs(projectResourceRecord)("CreateProjectResource", {
            params, json: wireFields({ ...fields, resourceType }),
          });
      if (moved) yield* remove(output);
      return result;
    }),
    delete: ({ output }: { output: Attachment }) => remove(output),
  };
}
