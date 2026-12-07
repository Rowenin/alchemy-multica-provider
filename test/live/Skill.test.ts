import { expect } from "bun:test";
import { Effect } from "effect";
import * as Multica from "../../src/index.ts";
import { expectGone, live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("skill: create inline content, update body, delete", (stack) =>
  Effect.gen(function* () {
    const skills = Multica.api(yield* Multica.Client).skills;
    yield* stack.destroy();
    const name = named(stack.stage, "skill");
    const declare = (body: string) =>
      Multica.Skill("Skill", {
        name,
        content: Multica.Skill.Inline({
          frontmatter: { name, description: "Live test skill." },
          body,
          files: { "notes.md": "Supporting notes." },
        }),
      });

    const created = yield* stack.deploy(declare("# First"));
    const read = yield* skills.get(created.id);
    expect(read.content).toContain("# First");

    const updated = yield* stack.deploy(declare("# Second"));
    expect(updated.id).toBe(created.id);
    expect((yield* skills.get(created.id)).content).toContain("# Second");

    yield* stack.destroy();
    yield* expectGone(skills.get(created.id));
  }),
  { timeout: 120_000 },
);
