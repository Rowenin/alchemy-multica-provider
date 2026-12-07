import * as Multica from "@distilled.cloud/multica";
import { Effect, Schema as S } from "effect";
import type { MulticaClient } from "./Client.ts";
import { labelAssignmentKey, type LabelAssignmentKey, type LabelAssignmentInputs } from "./relationships.ts";

const collections = { agent: "agents", skill: "skills" } as const;
const labelList = S.Struct({ labels: S.Array(S.Struct({ id: S.String })) });

export function labelAssignmentLifecycle(client: MulticaClient) {
  const lookup = (key: LabelAssignmentKey) =>
    client.sdkAs(labelList)(Multica.listLabelsForResource({
      resourceType: collections[key.resourceType], resourceId: key.resourceId,
    }), { read: true }).pipe(
      Effect.map(({ labels }) => labels.some(({ id }) => id === key.labelId) ? key : undefined),
      Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
    );
  const detach = (key: LabelAssignmentKey) =>
    client.sdk(Multica.detachLabelFromResource({
      resourceType: collections[key.resourceType], resourceId: key.resourceId, labelId: key.labelId,
    })).pipe(
      Effect.asVoid, Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
    );
  return {
    lookup,
    read: ({ output, olds }: { output?: LabelAssignmentKey; olds?: LabelAssignmentInputs }) =>
      output ? lookup(output) : olds ? lookup(labelAssignmentKey(olds)) : Effect.undefined,
    reconcile: Effect.fn(function* ({ news, output }: { news: LabelAssignmentInputs; output?: LabelAssignmentKey }) {
      const desired = labelAssignmentKey(news);
      if (!(yield* lookup(desired))) {
        yield* client.sdk(Multica.attachLabelToResource({
          resourceType: collections[desired.resourceType], resourceId: desired.resourceId, label_id: desired.labelId,
        }));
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
