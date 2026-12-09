import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live || !runtimeId)("agent: create, update, attach a skill, archive on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const agents = Multica.api(client).agents;
    const skillsOf = (id: string) =>
      client.runAs(S.Array(S.Struct({ name: S.String })))(Api.listAgentSkills, { agentId: id });
    yield* stack.destroy();
    const name = named(stack.stage, "agent");
    const declare = (instructions: string, withSkill: boolean) =>
      Effect.gen(function* () {
        const skill = yield* Multica.Skill("Skill", { name, description: "Agent test skill.", content: "# Agent skill" });
        return yield* Multica.Agent("Agent", {
          name,
          runtimeId: runtimeId!,
          instructions,
          maxConcurrentTasks: 1,
          skills: withSkill ? [skill] : [],
        });
      });

    const created = yield* stack.deploy(declare("Answer briefly.", false));
    expect((yield* agents.get(created.id))).toMatchObject({ instructions: "Answer briefly.", maxConcurrentTasks: 1 });

    const updated = yield* stack.deploy(declare("Answer in one sentence.", true));
    expect(updated.id).toBe(created.id);
    const read = yield* agents.get(created.id);
    expect(read.instructions).toBe("Answer in one sentence.");
    expect((yield* skillsOf(created.id)).map((skill) => skill.name)).toEqual([name]);

    yield* stack.destroy();
    expect((yield* agents.get(created.id)).archivedAt).toBeTruthy();
  }),
  { timeout: 120_000 },
);
