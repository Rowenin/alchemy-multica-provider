import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

const attached = S.Array(S.Struct({ id: S.String, enabled: S.optional(S.Boolean) }));

test.provider.skipIf(!live || !runtimeId)("agent skill: attach, disable, detach", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const skillsOf = (id: string) => client.runAs(attached)(Api.listAgentSkills, { agentId: id });
    yield* stack.destroy();
    const name = named(stack.stage, "agent-skill");
    const base = Effect.gen(function* () {
      const skill = yield* Multica.Skill("Skill", { name, description: "Attached skill.", content: "# Attached" });
      const agent = yield* Multica.Agent("Agent", { name, runtimeId: runtimeId! });
      return { skill, agent };
    });
    const declare = (enabled: boolean) =>
      Effect.gen(function* () {
        const { skill, agent } = yield* base;
        yield* Multica.AgentSkill("Attachment", { agent, skill, enabled });
        return { agentId: agent.id, skillId: skill.id };
      });

    const ids = yield* stack.deploy(declare(true));
    expect((yield* skillsOf(ids.agentId)).find((row) => row.id === ids.skillId)?.enabled ?? true).toBe(true);

    yield* stack.deploy(declare(false));
    expect((yield* skillsOf(ids.agentId)).find((row) => row.id === ids.skillId)?.enabled).toBe(false);

    yield* stack.deploy(base);
    expect((yield* skillsOf(ids.agentId)).some((row) => row.id === ids.skillId)).toBe(false);

    yield* stack.destroy();
  }),
  { timeout: 120_000 },
);
