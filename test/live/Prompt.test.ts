import { expect } from "bun:test";
import { Effect } from "effect";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live || !runtimeId)("prompt: instructions name mentioned resources and follow a rename", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const agents = Multica.api(client).agents;
    yield* stack.destroy();
    const name = named(stack.stage, "prompt");
    const declare = (title: string) =>
      Effect.gen(function* () {
        const Roadmap = Multica.Project("Roadmap", { title });
        const Bug = Multica.Label("Bug", { name: name + "-bug", color: "#d73a4a" });
        const agent = yield* Multica.Agent("Triage", {
          name,
          runtimeId: runtimeId!,
          instructions: Multica.prompt`
            File the issue in ${Roadmap}.
            Add ${Bug}.
          `,
        });
        return { agentId: agent.id, projectId: (yield* Roadmap).id, labelId: (yield* Bug).id };
      });

    const created = yield* stack.deploy(declare(name + "-roadmap"));
    expect((yield* agents.get(created.agentId)).instructions).toBe(
      `File the issue in the "${name}-roadmap" project (ID ${created.projectId}).\n` +
        `Add the "${name}-bug" label (ID ${created.labelId}).`,
    );

    const renamed = yield* stack.deploy(declare(name + "-plans"));
    expect(renamed.projectId).toBe(created.projectId);
    expect((yield* agents.get(created.agentId)).instructions).toContain(
      `the "${name}-plans" project (ID ${created.projectId})`,
    );

    yield* stack.destroy();
  }),
  { timeout: 150_000 },
);

test.provider.skipIf(!live || !runtimeId)("prompt: an agent that mentions the squad it leads fails to plan", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    const name = named(stack.stage, "prompt-cycle");
    const Lead: Effect.Effect<Multica.Agent, never, Multica.Providers> = Multica.Agent("Lead", {
      name,
      runtimeId: runtimeId!,
      instructions: Multica.prompt`Lead ${() => Core}.`,
    });
    const Core = Multica.Squad("Core", { name, leader: Lead });
    const exit = yield* Effect.exit(stack.deploy(Effect.map(Lead, (agent) => ({ id: agent.id }))));
    expect(exit._tag).toBe("Failure");
    expect(String(exit._tag === "Failure" && exit.cause)).toContain("Lead -> Core -> Lead yield each other in their props");
    yield* stack.destroy();
  }),
  { timeout: 60_000 },
);
