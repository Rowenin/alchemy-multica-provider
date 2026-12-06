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
