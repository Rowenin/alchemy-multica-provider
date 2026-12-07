import type { ProjectMember } from "../src/index.ts";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { projectMemberLifecycle } from "../src/projectMember.ts";

test("recover a lost project member add, move one grant, and honor lead protection", async () => {
  const users = new Set(["other"]);
  let writes = 0;
  let lead: string | undefined;
  const service = projectMemberLifecycle(makeClient({ token: "fixture", fetch: async (url, init) => {
    if (init.method === "DELETE") {
      const user = url.pathname.split("/").at(-1)!;
      expect(url.pathname).toBe("/api/projects/release/members/" + user);
      if (user === lead) return new Response("change the project lead", { status: 409 });
      return new Response(null, { status: users.delete(user) ? 204 : 404 });
    }
    expect(url.pathname).toBe("/api/projects/release/members");
    if (init.method === "POST") {
      const { user_ids } = JSON.parse(String(init.body));
      expect(user_ids).toHaveLength(1);
      users.add(user_ids[0]);
      if (++writes === 1) throw new Error("lost response");
    }
    return Response.json({ members: [...users].map((user_id) => ({
      project_id: "release", user_id, name: user_id, email: user_id + "@example.com",
      avatar_url: null, added_by: "admin", created_at: "now",
    })), total: users.size, manager_id: null });
  } }));
  const news = { project: "release", userId: "sam" };
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const output = await Effect.runPromise(service.reconcile({ news }));
  expect(writes).toBe(1);
  expect(await Effect.runPromise(service.read({ olds: news }))).toEqual(output);
  expect(output).toMatchObject({ userId: "sam", projectId: "release", addedBy: "admin" });
  const moved = { news: { project: news.project, member: { userId: "alex" } as unknown as ProjectMember }, output };
  expect(await Effect.runPromise(service.diff(moved))).toEqual({ action: "replace" });
  const alex = await Effect.runPromise(service.reconcile(moved));
  expect([...users]).toEqual(["other", "alex"]);
  lead = "alex";
  expect((await Effect.runPromise(Effect.flip(service.delete({ output: alex })))).status).toBe(409);
  lead = undefined;
  await Effect.runPromise(service.delete({ output: alex }));
  await Effect.runPromise(service.delete({ output: alex }));
  expect([...users]).toEqual(["other"]);
});
