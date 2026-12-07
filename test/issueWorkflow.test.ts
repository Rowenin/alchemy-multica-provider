import { expect, test } from "bun:test";
import { Effect } from "effect";
import { api, makeClient } from "../src/index.ts";
import { workflowInput } from "../src/relationships.ts";
import { defaultWorkflowLifecycle } from "../src/defaultWorkflow.ts";

const row = {
  id: "flow", workspace_id: "w", name: "Review", is_default: false, owner_id: "owner",
  project_ids: ["p"], steps: [{ status_key: "release_qa", handler: { type: "agent", id: "a" },
    instructions: "Check tests", next_status_key: "done", back_status_key: "todo" }],
};

test("encode inline workflow statuses and remappings and decode normalized steps", async () => {
  const workflows = api(makeClient({ token: "test", fetch: async (url, init) => {
    expect(url.pathname).toBe("/api/issue-workflows/flow");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ dry_run: false, name: "Review", status_mapping: { oldReview: "todo" },
      steps: [{ new_status: { name: "Release QA", category: "started", icon: "half", color: "#3478b9" },
        handler: { type: "agent", id: "a" }, instructions: "Check tests", next_status_key: "done", back_status_key: "todo" }] });
    return Response.json(row);
  } })).issueWorkflows;
  const result = await Effect.runPromise(workflows.update("flow", workflowInput({
    name: "Review", statusMapping: { oldReview: "todo" }, steps: [{
      newStatus: { name: "Release QA", category: "started", icon: "half", color: "#3478b9" },
      handler: { type: "agent", id: "a" }, instructions: "Check tests", nextStatusKey: "done", backStatusKey: "todo",
    }],
  })));
  expect(result).toMatchObject({ projectIds: ["p"], ownerId: "owner",
    steps: [{ statusKey: "release_qa", nextStatusKey: "done", backStatusKey: "todo" }] });
});

test("patch only the declared Default settings and release the singleton on destroy", async () => {
  const calls: string[] = [];
  const builtin = { ...row, id: "default", name: "Default", is_default: true, owner_id: null };
  const service = defaultWorkflowLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    calls.push(init.method + " " + url.pathname);
    if (init.method === "GET") return Response.json({ workflows: [row, builtin] });
    expect(JSON.parse(String(init.body))).toEqual({ dry_run: false, description: "Workspace review" });
    return Response.json({ ...builtin, description: "Workspace review" });
  } }));
  const output = await Effect.runPromise(service.reconcile({ news: { description: "Workspace review" } }));
  expect(output.id).toBe("default");
  await Effect.runPromise(service.delete());
  expect(calls).toEqual(["GET /api/issue-workflows", "PATCH /api/issue-workflows/default"]);
});
