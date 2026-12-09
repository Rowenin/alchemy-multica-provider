import { expect, test } from "bun:test";
import { Stack } from "alchemy";
import * as Output from "alchemy/Output";
import { Effect } from "effect";
import {
  Agent, Autopilot, IssueWorkflow, Label, Project, ProjectMember, QuickAction, Squad, SquadMember, WorkspaceMember,
  prompt, providers,
} from "../src/index.ts";
import { runWithPlatform } from "./support.ts";

const inStack = <A>(effect: Effect.Effect<A, never, any>) =>
  runWithPlatform(Effect.exit(effect.pipe(
    Effect.provideService(Stack, { name: "prompt", stage: "test", actions: {}, bindings: {}, resources: {} }),
    Effect.provide(providers({ token: "fixture", workspaceId: "workspace" })),
  )) as Effect.Effect<import("effect").Exit.Exit<A>>);

const value = async <A>(effect: Effect.Effect<A, never, any>) => {
  const exit = await inStack(effect);
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
};

const upstream = (resource: { Props: unknown }) => Object.keys(Output.upstreamAny(resource.Props)).sort();

const text = (output: unknown, attributes: Record<string, unknown>) =>
  runWithPlatform(Output.evaluate(output as Output.Output<string>, attributes).pipe(Effect.orDie) as Effect.Effect<string>);

const Roadmap = Project("Roadmap", { title: "Roadmap" });
const Lead = Agent("Lead", { name: "Lead", runtimeId: "runtime" });
const Core = Squad("Core", { name: "Core", leader: Lead });
const Bug = Label("Bug", { name: "bug", color: "#d73a4a" });
const deployed = {
  Roadmap: { id: "p1", title: "Roadmap" },
  Lead: { id: "a1", name: "Lead" },
  Core: { id: "s1", name: "Core" },
  Bug: { id: "l1", name: "bug" },
};

test("an agent's instructions name each mentioned declaration and depend on it", async () => {
  const { agent } = await value(Effect.gen(function* () {
    const agent = yield* Agent("Triage", {
      name: "Triage",
      runtimeId: "runtime",
      instructions: prompt`
        File the issue in ${Roadmap}, assigned to ${Core}.
          Add ${Bug}.
      `,
    });
    return { agent };
  }));
  expect(upstream(agent)).toEqual(["Bug", "Core", "Roadmap"]);
  expect(await text(agent.Props.instructions, deployed)).toBe(
    'File the issue in the "Roadmap" project (ID p1), assigned to the "Core" squad (ID s1).\n' +
      '  Add the "bug" label (ID l1).',
  );
});

test("a prompt takes yielded resources, thunks, outputs, and plain values", async () => {
  const { autopilot } = await value(Effect.gen(function* () {
    const project = yield* Roadmap;
    const lead = yield* Lead;
    const autopilot = yield* Autopilot("Weekly", {
      title: "Weekly", assignee: lead, executionMode: "create_issue",
      description: prompt`Plan ${3} items in ${project} for ${() => Core} (lead ${lead.id}).`,
    });
    return { autopilot };
  }));
  expect(upstream(autopilot)).toEqual(["Core", "Lead", "Roadmap"]);
  expect(await text(autopilot.Props.description, deployed)).toBe(
    'Plan 3 items in the "Roadmap" project (ID p1) for the "Core" squad (ID s1) (lead a1).',
  );
});

test("members render by name and user ID", async () => {
  const { output } = await value(Effect.gen(function* () {
    const member = yield* ProjectMember("Owner", { project: Roadmap, member: "u1" });
    return { output: yield* prompt`Ask ${member}.` };
  }));
  expect(Object.keys(Output.upstreamAny(output))).toEqual(["Owner"]);
  expect(await text(output, { Owner: { userId: "u1", name: "Ada" } })).toBe('Ask the "Ada" member (user ID u1).');
  const lookedUp = () => prompt`Ask ${WorkspaceMember.lookup({ email: "ada@example.com" })}.`;
  expect(typeof lookedUp).toBe("function");
});

test("workflow steps, squads, and quick actions accept a prompt", async () => {
  const resources = await value(Effect.gen(function* () {
    const workflow = yield* IssueWorkflow("Flow", {
      name: "Flow",
      steps: [{ statusKey: "todo", handler: Lead, instructions: prompt`Triage into ${Roadmap}.` }],
    });
    const squad = yield* Squad("Reviewers", { name: "Reviewers", leader: Lead, instructions: prompt`Label with ${Bug}.` });
    const action = yield* QuickAction("Escalate", { name: "Escalate", prompt: prompt`Move it to ${Roadmap}.` });
    return { workflow, squad, action };
  }));
  expect(upstream(resources.workflow)).toEqual(["Lead", "Roadmap"]);
  expect(upstream(resources.squad)).toEqual(["Bug", "Lead"]);
  expect(upstream(resources.action)).toEqual(["Roadmap"]);
  expect(await text((resources.workflow.Props.steps![0] as { instructions?: unknown }).instructions, deployed)).toBe(
    'Triage into the "Roadmap" project (ID p1).',
  );
});

test("mentioning a resource kind with no name fails", async () => {
  const exit = await inStack(Effect.gen(function* () {
    const membership = yield* SquadMember("CoreLead", { squad: Core, agent: Lead });
    // @ts-expect-error A squad membership has no name to mention.
    return { output: yield* prompt`Ask ${membership}.` };
  }));
  expect(exit._tag).toBe("Failure");
  expect(String(exit._tag === "Failure" && exit.cause)).toContain("cannot mention a Multica.SquadMember");
});

test("a prompt is only accepted by free-text props", () => {
  const rejected = () =>
    // @ts-expect-error An agent's name is not free text.
    Agent("Named", { name: prompt`Hi ${Lead}`, runtimeId: "runtime" });
  expect(typeof rejected).toBe("function");
});
