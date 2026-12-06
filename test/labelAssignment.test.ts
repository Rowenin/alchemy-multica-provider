import { expect, test } from "bun:test";
import { runWithPlatform } from "./support.ts";
import { Stack } from "alchemy";
import { Effect } from "effect";
import { Agent, Label, LabelAssignment, Project, Skill, api, makeClient, providers } from "../src/index.ts";
import { labelAssignmentLifecycle } from "../src/labelAssignment.ts";

test("manage one label per assignment across all target kinds and recover a lost attach", async () => {
  const rows = new Map([
    ["/api/agents/a/labels", new Set(["other"])],
    ["/api/skills/s/labels", new Set(["skill-label"])],
  ]);
  const writes: string[] = [];
  let denied = false;
  const service = labelAssignmentLifecycle(makeClient({
    token: "fixture",
    fetch: async (url, init) => {
      const path = url.pathname;
      if (denied) return new Response(null, { status: 403 });
      if (init.method === "DELETE") {
        writes.push("DELETE " + path);
        const index = path.lastIndexOf("/");
        const found = rows.get(path.slice(0, index))!.delete(path.slice(index + 1));
        return new Response(null, { status: found ? 204 : 404 });
      }
      const labels = rows.get(path)!;
      if (init.method === "POST") {
        const { label_id } = JSON.parse(String(init.body));
        writes.push("POST " + path);
        labels.add(label_id);
        if (writes.length === 1) throw new Error("lost attach response");
        return Response.json({});
      }
      return Response.json({ labels: [...labels].map((id) => ({ id })) });
    },
  }));
  const news = { label: "agent-label", agent: "a" };
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const agent = await Effect.runPromise(service.reconcile({ news }));
  expect(await Effect.runPromise(service.read({ olds: news }))).toEqual(agent);
  const skillNews = { label: "skill-label", skill: "s" };
  denied = true;
  const error = await Effect.runPromise(Effect.flip(service.reconcile({ news: skillNews, output: agent })));
  expect(error.status).toBe(403);
  denied = false;
  const skill = await Effect.runPromise(service.reconcile({ news: skillNews, output: agent }));
  await Effect.runPromise(service.delete({ output: skill }));
  await Effect.runPromise(service.delete({ output: skill }));
  expect(writes).toEqual([
    "POST /api/agents/a/labels",
    "DELETE /api/agents/a/labels/agent-label",
    "DELETE /api/skills/s/labels/skill-label", "DELETE /api/skills/s/labels/skill-label",
  ]);
  expect([...rows.get("/api/agents/a/labels")!]).toEqual(["other"]);
});

test("create an issue with labels and read the workspace label usage count", async () => {
  const label = { id: "l", workspace_id: "w", name: "release", color: "#3478b9", resource_type: "issue" };
  const multica = api(makeClient({ token: "fixture", fetch: async (url, init) => {
    if (url.pathname === "/api/labels") return Response.json({ labels: [{ ...label, usage_count: 7 }] });
    expect(JSON.parse(String(init.body))).toEqual({ title: "Review", label_ids: ["l"] });
    return Response.json({ id: "i", workspace_id: "w", identifier: "DEV-1", title: "Review",
      status: "todo", priority: "none", labels: [label] });
  } }));
  const issue = await Effect.runPromise(multica.issues.create({ title: "Review", labelIds: ["l"] }));
  expect(issue.labels?.[0]).toMatchObject({ id: "l", resourceType: "issue" });
  expect((await Effect.runPromise(multica.labels.listPage()))[0]?.usageCount).toBe(7);
});

test("one resource prop accepts managed and lookup targets and preserves assignment identity", async () => {
  await runWithPlatform(Effect.gen(function* () {
    const label = Label.lookup({ id: "label" });
    const agent = yield* Agent("Agent", { name: "Reviewer", runtimeId: "runtime" });
    const skill = Skill.lookup({ id: "skill" });
    const a = yield* LabelAssignment("AgentLabel", { label, resource: agent });
    const b = yield* LabelAssignment("SkillLabel", { label, resource: skill });
    expect(a.Type).toBe("Multica.LabelAssignment");
    expect(a.LogicalId).toBe("AgentLabel");
    expect(a.Props.agent).toBe(agent);
    expect(b.Props.skill).toBe(skill);
    expect(a.Props.label).toBe(label);
    expect(() => LabelAssignment("Invalid", {
      label,
      // @ts-expect-error Multica has no project-label assignment endpoint.
      resource: Project.lookup({ id: "project" }),
    })).toThrow(TypeError);
  }).pipe(
    Effect.provideService(Stack, { name: "labels", stage: "test", actions: {}, bindings: {}, resources: {} }),
    Effect.provide(providers({ token: "fixture", workspaceId: "workspace" })),
  ));
});
