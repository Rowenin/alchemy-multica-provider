import type { ProjectMember } from "../src/index.ts";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient, type Agent, type Label, type Project, type Squad, type IssueViewQuery, type IssueView, type IssueViewProps } from "../src/index.ts";
import { issueViewLifecycle, issueViewPreferenceLifecycle } from "../src/issueView.ts";

test("recover a project view after a lost create, update with its revision, replace on scope change", async () => {
  let row: Record<string, unknown> | undefined;
  let creates = 0;
  const service = issueViewLifecycle(makeClient({ token: "fixture", fetch: async (url, init) => {
    if (init.method === "GET") {
      if (url.pathname.endsWith("/views-1")) return Response.json(row);
      expect(url.searchParams.get("scope_type")).toBe("all");
      return Response.json(row ? [row] : []);
    }
    if (init.method === "DELETE") {
      const status = row ? 204 : 404;
      row = undefined;
      return new Response(null, { status });
    }
    const data = JSON.parse(String(init.body));
    if (init.method === "POST") {
      creates++;
      expect(data).toMatchObject({ scope_type: "project", scope_id: "release", scope_variant: "agents",
        query: { priorityFilters: ["urgent"] }, display: { viewMode: "list" }, definition_version: 1 });
      row = { ...data, id: "views-1", owner_id: "owner", workspace_id: "ws", revision: 1 };
      throw new Error("lost response");
    }
    expect(init.method).toBe("PATCH");
    if (data.expected_revision !== row!.revision) return new Response(null, { status: 409 });
    expect(data.scope_variant).toBe("all");
    row = { ...row, ...data, scope_variant: null, revision: 2 };
    return Response.json(row);
  } }));
  const news: IssueViewProps = { scope: "project", project: "release", variant: "agents", name: "Urgent",
    query: { priorityFilters: ["urgent"] }, display: { viewMode: "list" } };
  const args = { instanceId: "one", news };
  await Effect.runPromise(Effect.flip(service.reconcile(args)));
  const output = await Effect.runPromise(service.reconcile(args));
  expect(creates).toBe(1);
  const next = { ...args, output, news: { ...news, variant: undefined, visibility: "workspace" as const } };
  const updated = await Effect.runPromise(service.reconcile(next));
  expect(updated).toMatchObject({ revision: 2, visibility: "workspace", id: output.id });
  expect(await Effect.runPromise(service.reconcile(next))).toMatchObject({ revision: 2, id: output.id });
  expect(await Effect.runPromise(service.diff({ ...next, output: updated }))).toBeUndefined();
  expect(await Effect.runPromise(service.diff({ ...next, news: { name: "Personal", scope: "my", variant: "assigned" } }))).toEqual({ action: "replace" });
  await Effect.runPromise(service.delete({ output: updated }));
  await Effect.runPromise(service.delete({ output: updated }));
});

test("save and refresh the signed-in member's project view-bar order", async () => {
  const view = { id: "id" } as unknown as IssueView; // Alchemy resolves references before reconcile.
  const prefs = { order: ["builtin:all", "view:id"], hidden: ["view:id"], custom: true };
  const service = issueViewPreferenceLifecycle(makeClient({ token: "fixture", fetch: async (url, init) => {
    expect(url.pathname).toBe("/api/issue-view-preferences");
    if (init.method === "PUT") expect(JSON.parse(String(init.body))).toEqual({ scope_type: "project", scope_id: "p", prefs });
    else expect(url.searchParams.get("scope_id")).toBe("p");
    return Response.json({ scope_type: "project", scope_id: "p", prefs, updated_at: "now" });
  } }));
  const news = { scope: "project" as const, project: "p", prefs: { custom: true }, order: ["builtin:all", view], hidden: [view] };
  const output = await Effect.runPromise(service.reconcile({ news }));
  expect(await Effect.runPromise(service.read({ output }))).toEqual(output);
  expect(await Effect.runPromise(service.diff({ news, output }))).toBeUndefined();
  expect(await Effect.runPromise(service.diff({ news: { ...news, order: [] }, output }))).toEqual({ action: "update" });
  await Effect.runPromise(service.delete());
});

test("serialize saved filters using Multica's simple and advanced actor formats", async () => {
  const agent = { id: "agent-id", runtimeId: "runner" } as unknown as Agent;
  const squad = { id: "squad-id", leaderId: "agent-id" } as unknown as Squad;
  const project = { id: "project-id" } as unknown as Project;
  const label = { id: "label-id" } as unknown as Label;
  const member = { type: "member" as const, id: "user-id" };
  const reviewer = { userId: member.id } as unknown as ProjectMember;
  const query: IssueViewQuery = {
    projectFilters: [project], labelFilters: [label, "another-label"],
    creatorFilters: [agent], assigneeFilters: [squad, reviewer],
    statusFilters: ["custom-review"], relationFilters: ["subscribed"], dateFilter: null,
    propertyFilters: { score: [{ op: "gte", value: "4" }] },
    advancedFilter: { type: "group", match: "all", children: [
      { type: "condition", field: "label", values: [label] },
      { type: "group", match: "any", children: [
        { type: "condition", field: "assignee", values: [agent, squad, reviewer, "none"] },
        { type: "condition", field: "project", values: [project] },
      ] },
    ] },
  };
  const service = issueViewLifecycle(makeClient({ token: "fixture", fetch: async (_, init) => {
    if (init.method === "GET") return Response.json([]);
    const data = JSON.parse(String(init.body));
    expect(data.query).toEqual({
      ...query, projectFilters: ["project-id"], labelFilters: ["label-id", "another-label"],
      creatorFilters: [{ type: "agent", id: "agent-id" }], assigneeFilters: [{ type: "squad", id: "squad-id" }, member],
      advancedFilter: { type: "group", match: "all", children: [
        { type: "condition", field: "label", values: ["label-id"] },
        { type: "group", match: "any", children: [
          { type: "condition", field: "assignee", values: ["agent:agent-id", "squad:squad-id", "member:user-id", "none"] },
          { type: "condition", field: "project", values: ["project-id"] },
        ] },
      ] },
    });
    return Response.json({ ...data, scope_id: null, scope_variant: null, id: "view", owner_id: "owner", workspace_id: "ws", revision: 1 });
  } }));
  const args = { instanceId: "filtered", news: { name: "Filtered", query } };
  const output = await Effect.runPromise(service.reconcile(args));
  expect(await Effect.runPromise(service.diff({ ...args, output }))).toBeUndefined();
});
