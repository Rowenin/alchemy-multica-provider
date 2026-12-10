import { expect, test } from "bun:test";
import { Stack } from "alchemy";
import * as Output from "alchemy/Output";
import { Effect } from "effect";
import {
  Agent, IssueStatus, IssueStatusSpec, IssueWorkflow, IssueWorkflowStep, Squad, WorkflowAssignee, WorkspaceMember,
  makeClient, prompt, providers,
} from "../src/index.ts";
import { issueWorkflowLifecycle } from "../src/issueWorkflow.ts";
import { issueStatusLifecycle } from "../src/issueStatus.ts";
import { removalMapping, stepAttributes, validateWorkflow } from "../src/issueWorkflowStep.ts";
import { runWithPlatform } from "./support.ts";

const inStack = <A>(effect: Effect.Effect<A, never, any>) => {
  const stack = { name: "steps", stage: "test", actions: {}, bindings: {}, resources: {} as Record<string, unknown> };
  return runWithPlatform(effect.pipe(
    Effect.provideService(Stack, stack),
    Effect.provide(providers({ token: "fixture", workspaceId: "workspace" })),
    Effect.map((value) => ({ value, stack })),
  ) as Effect.Effect<{ value: A; stack: typeof stack }>);
};

const upstream = (resource: { Props: unknown }) => Object.keys(Output.upstreamAny(resource.Props)).sort();

const NeedsMaintainerInput = IssueStatus("NeedsMaintainerInput", {
  name: "Needs maintainer input", category: "started", color: "#3478b9", icon: "half",
});
const BuilderAgent = Agent("BuilderAgent", { name: "Builder", runtimeId: "runtime" });
const ReviewAgent = Agent("ReviewAgent", { name: "Reviewer", runtimeId: "runtime" });
const ReviewSquad = Squad("ReviewSquad", { name: "Review", leader: ReviewAgent });
const Maintainer = WorkspaceMember.lookup({ email: "maintainer@example.com" });

const status = {
  backlog: IssueStatusSpec.builtIn("backlog"),
  todo: IssueStatusSpec.builtIn("todo"),
  inProgress: IssueStatusSpec.builtIn("in_progress"),
  inReview: IssueStatusSpec.builtIn("in_review"),
  needsInput: IssueStatusSpec.managed(NeedsMaintainerInput),
  blocked: IssueStatusSpec.builtIn("blocked"),
  done: IssueStatusSpec.builtIn("done"),
  cancelled: IssueStatusSpec.builtIn("cancelled"),
};
const Step = IssueWorkflowStep;

const DeliveryWorkflow = IssueWorkflow("DeliveryWorkflow", {
  name: "Delivery workflow",
  steps: [
    Step("Triage", { status: status.todo, assignTo: WorkflowAssignee.ProjectLead, instructions: "Triage.", next: status.inProgress }),
    Step("Build", { status: status.inProgress, assignTo: BuilderAgent, instructions: "Build.", next: status.inReview, back: status.todo }),
    Step("Review", {
      status: status.inReview, assignTo: ReviewSquad,
      instructions: prompt`Ask ${ReviewAgent} to review.`, next: status.done, back: status.inProgress,
    }),
    Step("MaintainerDecision", { status: status.needsInput, assignTo: Maintainer, instructions: "Decide.", next: status.todo }),
    Step("Wait", { status: status.blocked }),
    Step("Complete", { status: status.done }),
    Step("Cancel", { status: status.cancelled }),
  ],
  onRemove: [{ from: status.backlog, to: status.todo }],
});

test("steps are child resources of their workflow, which depends on them in order", async () => {
  const { value: workflow, stack } = await inStack(DeliveryWorkflow);
  const steps = ["Triage", "Build", "Review", "MaintainerDecision", "Wait", "Complete", "Cancel"].map((id) => "DeliveryWorkflow/" + id);
  expect(Object.keys(stack.resources).sort()).toEqual(
    ["BuilderAgent", "DeliveryWorkflow", "NeedsMaintainerInput", "ReviewAgent", "ReviewSquad", ...steps].sort());
  expect(upstream(workflow)).toEqual([...steps].sort());
  expect((workflow.Props.steps as unknown as { LogicalId: string }[]).map((step) => step.LogicalId))
    .toEqual(steps.map((fqn) => fqn.split("/")[1]));
  const review = stack.resources["DeliveryWorkflow/Review"] as { Props: unknown };
  expect(upstream(review)).toEqual(["ReviewAgent", "ReviewSquad"]);
  const decision = stack.resources["DeliveryWorkflow/MaintainerDecision"] as { Props: unknown };
  expect(upstream(decision)).toEqual(["NeedsMaintainerInput"]);
});

test("a step resolves its status, assignee, instructions, and routes to Multica's step", () => {
  const todo = status.todo;
  const custom = { kind: "managed", status: { id: "s1", key: "needs_maintainer_input" } } as never;
  const agent = { id: "a1", runtimeId: "r" } as never;
  const squad = { id: "q1", leaderId: "a1" } as never;
  const member = { id: "m1", userId: "u1" } as never;
  expect(stepAttributes({ status: custom, assignTo: member, instructions: " Decide. ", next: todo })).toEqual({
    statusKey: "needs_maintainer_input", handler: { type: "member", id: "u1" }, instructions: "Decide.", nextStatusKey: "todo",
  });
  expect(stepAttributes({ status: status.inProgress, assignTo: agent, back: todo }).handler).toEqual({ type: "agent", id: "a1" });
  expect(stepAttributes({ status: status.inReview, assignTo: squad }).handler).toEqual({ type: "squad", id: "q1" });
  expect(stepAttributes({ status: todo, assignTo: WorkflowAssignee.ProjectLead }).handler).toEqual({ type: "project_lead" });
  expect(stepAttributes({ status: todo, assignTo: WorkflowAssignee.IssueCreator }).handler).toEqual({ type: "creator" });
  // Without an assignee there is no handoff, and Multica keeps no instructions.
  expect(stepAttributes({ status: status.blocked, instructions: "Wait." })).toEqual({
    statusKey: "blocked", handler: { type: "none" }, instructions: "",
  });
});

const fails = (effect: Effect.Effect<void, { message: string }>) =>
  Effect.runPromise(Effect.flip(effect)).then((error) => error.message);

test("a workflow rejects duplicate columns and routes or removals to statuses it lacks", async () => {
  expect(await fails(validateWorkflow("Flow", [{ statusKey: "todo" }, { statusKey: "todo" }])))
    .toBe('Multica: workflow "Flow": status "todo" has more than one step.');
  expect(await fails(validateWorkflow("Flow", [{ statusKey: "in_review", nextStatusKey: "in_progress" }])))
    .toContain('points to "in_progress", which is not a status of this workflow');
  expect(await fails(validateWorkflow("Flow", [{ statusKey: "in_review", backStatusKey: "in_review" }])))
    .toContain("points to its own status");
  expect(await fails(validateWorkflow("Flow", [{ statusKey: "todo" }], [{ from: "backlog", to: "in_review" }])))
    .toContain('onRemove moves issues from "backlog" to "in_review"');
  // Back routes make cycles, and Multica adds todo, done, and cancelled to every workflow.
  await Effect.runPromise(validateWorkflow("Flow", [
    { statusKey: "in_progress", nextStatusKey: "in_review", backStatusKey: "todo" },
    { statusKey: "in_review", nextStatusKey: "done", backStatusKey: "in_progress" },
  ], [{ from: "backlog", to: "todo" }]));
});

test("onRemove applies only on the update that removes its source", () => {
  const onRemove = [{ from: "backlog", to: "todo" }];
  const next = [{ statusKey: "todo" }, { statusKey: "done" }];
  expect(removalMapping(undefined, next, onRemove)).toEqual({});
  expect(removalMapping([{ statusKey: "backlog" }, { statusKey: "todo" }], next, onRemove)).toEqual({ backlog: "todo" });
  expect(removalMapping([{ statusKey: "todo" }, { statusKey: "done" }], next, onRemove)).toEqual({});
  expect(removalMapping([{ statusKey: "backlog" }], [{ statusKey: "backlog" }], onRemove)).toEqual({});
});

const workflowServer = () => {
  const bodies: Record<string, unknown>[] = [];
  let row: Record<string, unknown> | undefined;
  const fetch = async (url: URL, init: RequestInit) => {
    if (init.method === "GET") return url.pathname.endsWith("/flow") ? Response.json(row) : Response.json({ workflows: row ? [row] : [] });
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    row = { id: "flow", workspace_id: "w", is_default: false, owner_id: null, description: "", ...row, ...body,
      steps: body.steps.map((step: Record<string, unknown>) => ({ instructions: "", handler: { type: "none" }, ...step })) };
    return Response.json(row, { status: init.method === "POST" ? 201 : 200 });
  };
  return { bodies, service: issueWorkflowLifecycle(makeClient({ token: "test", workspaceId: "w", fetch })) };
};

test("the workflow publishes resolved steps in one request and maps issues off a removed column", async () => {
  const { bodies, service } = workflowServer();
  const triage = stepAttributes({ status: status.todo, assignTo: WorkflowAssignee.ProjectLead, instructions: "Triage.", next: status.inProgress });
  const build = stepAttributes({ status: status.inProgress, next: status.done, back: status.todo });
  const backlog = stepAttributes({ status: status.backlog });
  const onRemove = [{ from: status.backlog, to: status.todo }];
  const run = (steps: object[], output?: unknown) =>
    Effect.runPromise(service.reconcile({ instanceId: "i", news: { name: "Flow", steps: steps as never, onRemove }, output: output as never }));

  const created = await run([backlog, triage, build]);
  expect(bodies[0]).toEqual({ name: "Flow", steps: [
    { status_key: "backlog", handler: { type: "none" }, instructions: "" },
    { status_key: "todo", handler: { type: "project_lead" }, instructions: "Triage.", next_status_key: "in_progress" },
    { status_key: "in_progress", handler: { type: "none" }, instructions: "", next_status_key: "done", back_status_key: "todo" },
  ] });

  const removed = await run([triage, build], created);
  expect(bodies[1]).toMatchObject({ status_mapping: { backlog: "todo" } });
  expect((bodies[1]!.steps as unknown[]).length).toBe(2);

  await run([triage, build], removed);
  expect(bodies).toHaveLength(2);
  await run([triage, { ...build, instructions: "Ignored" }, backlog], removed);
  expect(bodies[2]).not.toHaveProperty("status_mapping");

  expect(await fails(service.reconcile({ instanceId: "i", news: { name: "Flow", steps: [triage, triage] as never } }) as never))
    .toContain("more than one step");
  expect(bodies).toHaveLength(3);
});

test("a custom status keeps its ID across renames and archives on destroy", async () => {
  const calls: string[] = [];
  let rows: Record<string, unknown>[] = [];
  const service = issueStatusLifecycle(makeClient({ token: "test", workspaceId: "w", fetch: async (url, init) => {
    calls.push(init.method + " " + url.pathname + (init.body ? " " + String(init.body) : ""));
    if (init.method === "GET") {
      const builtIns = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"].map((key) => ({
        id: key, workspace_id: "w", key, name: key, description: "", category: key,
        color: "#6b7280", icon: "", is_system: true, position: 0, archived_at: null,
      }));
      return Response.json({ statuses: [...builtIns, ...rows] });
    }
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      rows = [{ id: "s1", workspace_id: "w", key: "needs_input", is_system: false, position: 1, archived_at: null, ...body,
        category: "in_progress" }];
      return Response.json(rows[0], { status: 201 });
    }
    if (init.method === "PATCH") {
      Object.assign(rows[0]!, JSON.parse(String(init.body)));
      return Response.json(rows[0]);
    }
    rows[0]!.archived_at = "now";
    return Response.json(rows[0]);
  } }));
  const props = { name: "Needs input", category: "started" as const, icon: "half" as const };
  const created = await Effect.runPromise(service.reconcile({ instanceId: "i", news: props }));
  expect(created.category).toBe("started");
  expect(calls.at(-1)).toBe('POST /api/issue-statuses {"name":"Needs input","description":"","category":"started","color":"#3b82f6","icon":"half"}');
  expect(await Effect.runPromise(service.read({ instanceId: "i", output: created }))).toMatchObject({ category: "started" });
  const renamed = await Effect.runPromise(service.reconcile({ instanceId: "i", news: { ...props, name: "Needs maintainer" }, output: created }));
  expect(renamed).toMatchObject({ id: "s1", key: "needs_input", name: "Needs maintainer", category: "started" });
  expect(calls.at(-1)).toBe('PATCH /api/issue-statuses/s1 {"name":"Needs maintainer","description":"","color":"#3b82f6","icon":"half"}');
  expect(await Effect.runPromise(service.diff({ olds: props, news: { ...props, category: "unstarted" } }))).toEqual({ action: "replace" });
  expect(await Effect.runPromise(service.diff({ olds: props, news: { ...props, name: "Other" } }))).toBeUndefined();
  await Effect.runPromise(service.delete({ output: renamed }));
  expect(calls.at(-1)).toBe("DELETE /api/issue-statuses/s1");
});
