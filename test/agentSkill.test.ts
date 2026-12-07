import { expect, test } from "bun:test";
import { Effect } from "effect";
import { agentSkillLifecycle } from "../src/agentSkill.ts";
import { api, makeClient, Skill } from "../src/index.ts";

test("recover an interrupted skill assignment, toggle, move and detach it", async () => {
  const rows = new Map<string, boolean>([["other", true]]);
  const mutations: string[] = [];
  let failToggle = true;
  const service = agentSkillLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    const parts = url.pathname.split("/");
    expect(parts.slice(1, 5)).toEqual(["api", "agents", "agent", "skills"]);
    if (init.method === "GET") return Response.json([...rows].map(([id, enabled]) => ({ id, enabled })));
    mutations.push(init.method + " " + parts.slice(5).join("/"));
    const id = parts[5]!;
    if (init.method === "POST") {
      const { skill_ids } = JSON.parse(String(init.body));
      rows.set(skill_ids[0], true);
    } else if (init.method === "PUT") {
      if (failToggle) {
        failToggle = false;
        return new Response(null, { status: 503 });
      }
      rows.set(id, JSON.parse(String(init.body)).enabled);
    } else if (!rows.delete(id)) return new Response(null, { status: 404 });
    return Response.json([...rows].map(([id, enabled]) => ({ id, enabled })));
  } }));
  const news = { agent: "agent", skill: "first", enabled: false };
  expect((await Effect.runPromise(Effect.flip(service.reconcile({ news })))).status).toBe(503);
  const first = await Effect.runPromise(service.reconcile({ news }));
  expect(first.enabled).toBe(false);
  expect(await Effect.runPromise(service.read({ olds: news }))).toEqual(first);
  await Effect.runPromise(service.reconcile({ news, output: first }));
  const second = await Effect.runPromise(service.reconcile({ news: { agent: "agent", skill: "second" }, output: first }));
  expect(second.enabled).toBe(true);
  await Effect.runPromise(service.delete({ output: second }));
  await Effect.runPromise(service.delete({ output: second }));
  expect([...rows]).toEqual([["other", true]]);
  expect(mutations).toEqual(["POST add", "PUT first/enabled", "PUT first/enabled", "POST add", "DELETE first", "DELETE second", "DELETE second"]);
});

test("ClawHub origins, skill summary metadata and guarded client updates", async () => {
  expect(Skill.ClawHub("clawhub.ai/owner/review")).toEqual({ type: "clawhub", url: "https://clawhub.ai/owner/review" });
  const row = { id: "s", workspace_id: "w", name: "review", created_by: "owner" };
  const skills = api(makeClient({ token: "fixture", fetch: async (_, init) => {
    if (init.method === "GET") return Response.json([{ ...row, labels: [] }]);
    expect(JSON.parse(String(init.body))).toEqual({ description: "Review", base_revision: 3 });
    return Response.json({ ...row, revision: 4 });
  } })).skills;
  expect((await Effect.runPromise(skills.listPage()))[0]).toMatchObject({ createdBy: "owner", labels: [] });
  expect((await Effect.runPromise(skills.update("s", { baseRevision: 3, description: "Review" }))).revision).toBe(4);
});
