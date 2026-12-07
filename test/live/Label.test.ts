import { expect } from "bun:test";
import { Effect } from "effect";
import * as Multica from "../../src/index.ts";
import { expectGone, live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("label: create, update, replace on resource type, delete", (stack) =>
  Effect.gen(function* () {
    const labels = Multica.api(yield* Multica.Client).labels;
    yield* stack.destroy();
    const name = named(stack.stage, "label");

    const created = yield* stack.deploy(Multica.Label("Label", { name, color: "#3478b9" }));
    expect((yield* labels.get(created.id)).color).toBe("#3478b9");

    const updated = yield* stack.deploy(Multica.Label("Label", { name, color: "#b93434" }));
    expect(updated.id).toBe(created.id);
    expect((yield* labels.get(created.id)).color).toBe("#b93434");

    const replaced = yield* stack.deploy(
      Multica.Label("Label", { name, color: "#b93434", resourceType: "skill" }),
    );
    expect(replaced.id).not.toBe(created.id);
    expect((yield* labels.get(replaced.id)).resourceType).toBe("skill");
    yield* expectGone(labels.get(created.id));

    yield* stack.destroy();
    yield* expectGone(labels.get(replaced.id));
  }),
  { timeout: 120_000 },
);
