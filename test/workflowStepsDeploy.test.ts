import { afterAll, expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Effect } from "effect";
import * as Multica from "../src/index.ts";

type Row = Record<string, unknown>;

// A Multica server holding issue statuses and workflows, enough for the engine
// to plan, deploy, and destroy them.
const statuses: Row[] = [];
const workflows: Row[] = [];
const requests: string[] = [];
let ids = 0;
const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url);
    const body = request.body ? await request.json() as Row : undefined;
    const id = url.pathname.split("/").at(-1);
    if (url.pathname === "/api/workspaces") return Response.json([{ id: "w", name: "Test", slug: "test" }]);
    if (request.method !== "GET") requests.push(`${request.method} ${url.pathname}${body ? " " + JSON.stringify(body) : ""}`);
    if (url.pathname.startsWith("/api/issue-statuses")) {
      if (request.method === "GET") return Response.json({ statuses });
      if (request.method === "POST") {
        const row = { id: "s" + ++ids, workspace_id: "w", key: String(body!.name).toLowerCase().replaceAll(" ", "_"),
          is_system: false, position: ids, archived_at: null, ...body };
        statuses.push(row);
        return Response.json(row, { status: 201 });
      }
      const row = statuses.find((entry) => entry.id === id)!;
      if (request.method === "PATCH") return Response.json(Object.assign(row, body));
      if (workflows.some((flow) => (flow.steps as Row[]).some((step) => step.status_key === row.key)))
        return Response.json({ error: "workflow still uses it" }, { status: 409 });
      row.archived_at = "now";
      return Response.json(row);
    }
    if (url.pathname === "/api/issue-workflows" && request.method === "GET") return Response.json({ workflows });
    const row = workflows.find((entry) => entry.id === id);
    if (request.method === "GET") return row ? Response.json(row) : Response.json({ error: "not found" }, { status: 404 });
    if (request.method === "DELETE") {
      workflows.splice(workflows.indexOf(row!), 1);
      return new Response(null, { status: 204 });
    }
    const steps = (body!.steps as Row[] | undefined)?.map(({ new_status, ...step }) => ({
      handler: { type: "none" }, instructions: "", ...step,
      ...(new_status ? { status_key: (new_status as { name: string }).name.toLowerCase().replaceAll(" ", "_") } : {}),
    }));
    if (request.method === "POST") {
      const created = { id: "f" + ++ids, workspace_id: "w", is_default: false, owner_id: null, description: "", ...body, steps };
      workflows.push(created);
      return Response.json(created, { status: 201 });
    }
    const { status_mapping: _, ...fields } = body!;
    return Response.json(Object.assign(row!, fields, steps && { steps }));
  },
});
afterAll(() => server.stop(true));

const { test } = Test.make({
  providers: Multica.providers({ token: "test", serverUrl: server.url.origin, workspace: { id: "w" } }),
});

const status = {
  backlog: Multica.IssueStatusSpec.builtIn("backlog"),
  todo: Multica.IssueStatusSpec.builtIn("todo"),
  done: Multica.IssueStatusSpec.builtIn("done"),
};
const Step = Multica.IssueWorkflowStep;

test.provider("workflow steps can create statuses and route between them in the workflow write", (scratch) =>
  Effect.gen(function* () {
    const stack = Effect.gen(function* () {
      const workflow = yield* Multica.IssueWorkflow("Planning", {
        name: "Planning",
        steps: [
          Step("Plan", {
            newStatus: { name: "Initial planning", category: "started" },
            next: Multica.IssueStatusSpec.existing("agent_review"),
          }),
          Step("Review", {
            newStatus: { name: "Agent review", category: "started", icon: "half" },
            back: Multica.IssueStatusSpec.existing("initial_planning"),
            next: status.done,
          }),
        ],
      });
      return { id: workflow.id };
    });
    requests.length = 0;
    const created = yield* scratch.deploy(stack);
    expect(requests).toHaveLength(1);
    const prefix = "POST /api/issue-workflows ";
    expect(requests[0]).toStartWith(prefix);
    expect(JSON.parse(requests[0]!.slice(prefix.length))).toEqual({ name: "Planning", steps: [
      { new_status: { name: "Initial planning", category: "started" }, handler: { type: "none" }, instructions: "",
        next_status_key: "agent_review" },
      { new_status: { name: "Agent review", category: "started", icon: "half" }, handler: { type: "none" },
        instructions: "", next_status_key: "done", back_status_key: "initial_planning" },
    ] });

    requests.length = 0;
    yield* scratch.deploy(stack);
    expect(requests).toEqual([]);
    yield* scratch.destroy();
    expect(requests).toEqual([`DELETE /api/issue-workflows/${created.id}`]);
    requests.length = 0;
  }),
  { timeout: 60_000 },
);

const stack = (options: { statusName: string; triage: string; backlog: boolean }) => {
  const NeedsInput = Multica.IssueStatus("NeedsInput", { name: options.statusName, category: "started" });
  const needsInput = Multica.IssueStatusSpec.managed(NeedsInput);
  return Effect.gen(function* () {
    const workflow = yield* Multica.IssueWorkflow("Delivery", {
      name: "Delivery",
      steps: [
        ...(options.backlog ? [Step("Backlog", { status: status.backlog })] : []),
        Step("Triage", { status: status.todo, assignTo: Multica.WorkflowAssignee.ProjectLead, instructions: options.triage, next: needsInput }),
        Step("Decision", { status: needsInput, assignTo: Multica.WorkflowAssignee.ProjectLead, instructions: "Decide.", next: status.done, back: status.todo }),
        Step("Complete", { status: status.done }),
      ],
      onRemove: [{ from: status.backlog, to: status.todo }],
    });
    return { id: workflow.id };
  });
};

test.provider("workflow steps deploy as one workflow request and retire with it", (scratch) =>
  Effect.gen(function* () {
    yield* scratch.destroy();
    const created = yield* scratch.deploy(stack({ statusName: "Needs input", triage: "Triage.", backlog: true }));
    expect(requests[0]).toBe('POST /api/issue-statuses {"name":"Needs input","description":"","category":"started","color":"#3b82f6","icon":""}');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toStartWith("POST /api/issue-workflows ");
    expect(JSON.parse(requests[1]!.slice("POST /api/issue-workflows ".length))).toEqual({ name: "Delivery", steps: [
      { status_key: "backlog", handler: { type: "none" }, instructions: "" },
      { status_key: "todo", handler: { type: "project_lead" }, instructions: "Triage.", next_status_key: "needs_input" },
      { status_key: "needs_input", handler: { type: "project_lead" }, instructions: "Decide.", next_status_key: "done", back_status_key: "todo" },
      { status_key: "done", handler: { type: "none" }, instructions: "" },
    ] });

    // Editing a step and dropping the backlog column is one update, which moves backlog issues to todo.
    requests.length = 0;
    const edited = yield* scratch.deploy(stack({ statusName: "Needs input", triage: "Triage and label.", backlog: false }));
    expect(edited.id).toBe(created.id);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toStartWith(`PATCH /api/issue-workflows/${created.id} `);
    expect(JSON.parse(requests[0]!.split(" ").slice(2).join(" "))).toMatchObject({
      status_mapping: { backlog: "todo" },
      steps: [{ status_key: "todo", instructions: "Triage and label." }, { status_key: "needs_input" }, { status_key: "done" }],
    });

    // Deploying again changes nothing.
    requests.length = 0;
    yield* scratch.deploy(stack({ statusName: "Needs input", triage: "Triage and label.", backlog: false }));
    expect(requests).toEqual([]);

    // Renaming the status keeps its key, so the workflow is untouched.
    yield* scratch.deploy(stack({ statusName: "Needs maintainer input", triage: "Triage and label.", backlog: false }));
    expect(requests).toEqual([`PATCH /api/issue-statuses/${statuses[0]!.id} {"name":"Needs maintainer input","description":"","color":"#3b82f6","icon":""}`]);

    // The workflow is deleted before the status it uses is archived.
    requests.length = 0;
    yield* scratch.destroy();
    expect(requests).toEqual([`DELETE /api/issue-workflows/${created.id}`, `DELETE /api/issue-statuses/${statuses[0]!.id}`]);
  }),
  { timeout: 60_000 },
);
