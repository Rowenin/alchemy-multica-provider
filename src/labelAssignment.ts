import { Effect, Schema as S } from "effect";
import type { makeClient } from "./Client.ts";
import { labelAssignmentKey, type LabelAssignmentKey, type LabelAssignmentInputs } from "./relationships.ts";

const operations = {
  issue: { list: "ListLabelsForIssue", attach: "AttachLabel", detach: "DetachLabel" },
  agent: { list: "ListLabelsForAgent", attach: "AttachLabelToAgent", detach: "DetachLabelFromAgent" },
  skill: { list: "ListLabelsForSkill", attach: "AttachLabelToSkill", detach: "DetachLabelFromSkill" },
} as const;
const labelList = S.Struct({ labels: S.Array(S.Struct({ id: S.String })) });

export function labelAssignmentLifecycle(client: ReturnType<typeof makeClient>) {
  const lookup = (key: LabelAssignmentKey) =>
    client.callAs(labelList)(operations[key.resourceType].list, { params: { id: key.resourceId } }).pipe(
      Effect.map(({ labels }) => labels.some(({ id }) => id === key.labelId) ? key : undefined),
      Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
    );
  const detach = (key: LabelAssignmentKey) =>
    client.call(operations[key.resourceType].detach, { params: { id: key.resourceId, labelId: key.labelId } }).pipe(
      Effect.asVoid, Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
    );
  return {
    lookup,
    read: ({ output, olds }: { output?: LabelAssignmentKey; olds?: LabelAssignmentInputs }) =>
      output ? lookup(output) : olds ? lookup(labelAssignmentKey(olds)) : Effect.undefined,
    reconcile: Effect.fn(function* ({ news, output }: { news: LabelAssignmentInputs; output?: LabelAssignmentKey }) {
      const desired = labelAssignmentKey(news);
      if (!(yield* lookup(desired))) {
        yield* client.call(operations[desired.resourceType].attach, {
          params: { id: desired.resourceId }, json: { label_id: desired.labelId },
        });
      }
      if (output && (output.resourceType !== desired.resourceType ||
          output.resourceId !== desired.resourceId || output.labelId !== desired.labelId)) {
        yield* detach(output);
      }
      return desired;
    }),
    delete: ({ output }: { output: LabelAssignmentKey }) => detach(output),
  };
}
