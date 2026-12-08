import { expect } from "bun:test";
import { Effect } from "effect";
import * as Multica from "../../src/index.ts";
import { expectGone, live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("issue workflow: create, edit steps, use from a project, delete", (stack) =>
  Effect.gen(function* () {
    const workflows = Multica.api(yield* Multica.Client).issueWorkflows;
    yield* stack.destroy();
    const name = named(stack.stage, "workflow");

    const created = yield* stack.deploy(
      Multica.IssueWorkflow("Workflow", {
        name,
        steps: [{ statusKey: "todo", instructions: "Triage the issue.", nextStatusKey: "done" }],
      }),
    );
    expect((yield* workflows.get(created.id)).name).toBe(name);

    const edited = yield* stack.deploy(
      Effect.gen(function* () {
        const workflow = yield* Multica.IssueWorkflow("Workflow", {
          name,
          description: "Edited by the live test.",
          steps: [{ statusKey: "todo", instructions: "Triage and label the issue.", nextStatusKey: "done" }],
        });
        const project = yield* Multica.Project("Project", { title: name, workflow });
        return { workflowId: workflow.id, projectWorkflowId: project.workflowId };
      }),
    );
    expect(edited.workflowId).toBe(created.id);
    expect(edited.projectWorkflowId).toBe(created.id);
    expect((yield* workflows.get(created.id)).description).toContain("Edited by the live test.");

    yield* stack.destroy();
    yield* expectGone(workflows.get(created.id));
  }),
  { timeout: 120_000 },
);

test.provider.skipIf(!live)("issue workflow steps: custom status, routes, removal mapping, delete", (stack) =>
  Effect.gen(function* () {
    const workflows = Multica.api(yield* Multica.Client).issueWorkflows;
    yield* stack.destroy();
    const name = named(stack.stage, "steps");
    const status = {
      backlog: Multica.IssueStatusSpec.builtIn("backlog"),
      todo: Multica.IssueStatusSpec.builtIn("todo"),
      done: Multica.IssueStatusSpec.builtIn("done"),
    };
    const program = (backlog: boolean) => Effect.gen(function* () {
      const Review = Multica.IssueStatus("Review", { name: named(stack.stage, "review"), category: "started" });
      const review = Multica.IssueStatusSpec.managed(Review);
      const workflow = yield* Multica.IssueWorkflow("Steps", {
        name,
        steps: [
          ...(backlog ? [Multica.IssueWorkflowStep("Backlog", { status: status.backlog })] : []),
          Multica.IssueWorkflowStep("Triage", {
            status: status.todo, assignTo: Multica.WorkflowAssignee.ProjectLead, instructions: "Triage.", next: review,
          }),
          Multica.IssueWorkflowStep("Review", {
            status: review, assignTo: Multica.WorkflowAssignee.ProjectLead, instructions: "Review.", next: status.done, back: status.todo,
          }),
        ],
        onRemove: [{ from: status.backlog, to: status.todo }],
      });
      return { id: workflow.id, reviewKey: (yield* Review).key };
    });

    const created = yield* stack.deploy(program(true));
    const keys = (yield* workflows.get(created.id)).steps!.map((step) => step.statusKey);
    expect(keys).toEqual(["backlog", "todo", created.reviewKey, "done", "cancelled"]);

    const edited = yield* stack.deploy(program(false));
    expect(edited.id).toBe(created.id);
    const steps = (yield* workflows.get(created.id)).steps!;
    expect(steps.map((step) => step.statusKey)).toEqual(["todo", created.reviewKey, "done", "cancelled"]);
    expect(steps[1]).toMatchObject({ handler: { type: "project_lead" }, nextStatusKey: "done", backStatusKey: "todo" });

    yield* stack.destroy();
    yield* expectGone(workflows.get(created.id));
  }),
  { timeout: 120_000 },
);
