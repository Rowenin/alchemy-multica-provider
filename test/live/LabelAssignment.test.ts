import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named } from "./support.ts";

const { test } = makeLive();

const attached = S.Struct({ labels: S.Array(S.Struct({ id: S.String })) });

test.provider.skipIf(!live)("label assignment: attach to a skill, detach on removal", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const labelsOf = (id: string) =>
      client.runAs(attached)(Api.listLabelsForResource, { resourceType: "skills", resourceId: id }).pipe(Effect.map((data) => data.labels.map((row) => row.id)));
    yield* stack.destroy();
    const name = named(stack.stage, "assigned");
    const base = Effect.gen(function* () {
      const label = yield* Multica.Label("Label", { name, color: "#3478b9", resourceType: "skill" });
      const skill = yield* Multica.Skill("Skill", { name, description: "Labelled skill.", content: "# Labelled" });
      return { label, skill };
    });

    const deployed = yield* stack.deploy(
      Effect.gen(function* () {
        const { label, skill } = yield* base;
        yield* Multica.LabelAssignment("Assignment", { label, resource: skill });
        return { labelId: label.id, skillId: skill.id };
      }),
    );
    expect(yield* labelsOf(deployed.skillId)).toContain(deployed.labelId);

    yield* stack.deploy(base);
    expect(yield* labelsOf(deployed.skillId)).not.toContain(deployed.labelId);

    yield* stack.destroy();
  }),
  { timeout: 120_000 },
);
