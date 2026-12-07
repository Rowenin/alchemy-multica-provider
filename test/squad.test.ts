import type { ProjectMember } from "../src/index.ts";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { squadLifecycle } from "../src/squad.ts";
import { memberLifecycle } from "../src/squadMember.ts";

test("squad creation recovers before applying update-only settings", async () => {
  const posts: object[] = [];
  let row: Record<string, unknown> | undefined;
  let failUpdate = true;
  const service = squadLifecycle(makeClient({
    token: "test",
    fetch: async (url, init) => {
      if (init.method === "POST") {
        const body = JSON.parse(String(init.body));
        posts.push(body);
        row = { ...body, id: "s", workspace_id: "workspace" };
      } else if (init.method === "PUT") {
        if (failUpdate) {
          failUpdate = false;
          return new Response(null, { status: 503 });
        }
        Object.assign(row!, JSON.parse(String(init.body)));
      } else if (url.pathname === "/api/squads") {
        return Response.json(row ? [row] : []);
      }
      return Response.json(row);
    },
  }));
  const original = { name: "Team", leaderId: "a" };
  const news = { ...original, instructions: "Review releases", handoffMode: "direct" as const };
  const args = { news, instanceId: "instance" };
  await Effect.runPromise(Effect.flip(service.reconcile(args)));
  const output = await Effect.runPromise(service.reconcile(args));
  expect(posts).toEqual([{ name: "Team", leader_id: "a", description: "[alchemy:instance=instance]" }]);
  expect(output).toMatchObject({ instructions: "Review releases", handoffMode: "direct" });
  const reset = await Effect.runPromise(service.reconcile({ ...args, news: original, olds: news, output }));
  expect(reset).toMatchObject({ instructions: "", handoffMode: "leader" });
});

test("membership recovers a lost add, updates a role, and removes only the selected member", async () => {
  const leader = { id: "1", squad_id: "s", member_type: "agent", member_id: "lead", role: "leader", created_at: "now" };
  const rows = [leader];
  const writes: string[] = [];
  const service = memberLifecycle(makeClient({
    token: "test",
    fetch: async (_, init) => {
      if (init.method === "GET") return Response.json(rows);
      const body = JSON.parse(String(init.body));
      const i = rows.findIndex((row) => row.member_type === body.member_type && row.member_id === body.member_id);
      writes.push(init.method!);
      if (init.method === "POST") {
        expect(i).toBe(-1);
        const row = { ...body, id: body.member_type, squad_id: "s", created_at: "now" };
        rows.push(row);
        if (writes.length === 1) throw new Error("lost response");
        return Response.json(row);
      }
      if (i < 0) return new Response(null, { status: 404 });
      if (init.method === "PATCH") {
        rows[i]!.role = body.role;
        return Response.json(rows[i]);
      }
      rows.splice(i, 1);
      return new Response(null, { status: 204 });
    },
  }));
  const news = { squad: "s", agent: "a", role: "Review" };
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const member = await Effect.runPromise(service.reconcile({ news }));
  expect(await Effect.runPromise(service.read({ olds: news }))).toEqual(member);
  const updated = await Effect.runPromise(service.reconcile({ news: { ...news, role: "Test" }, output: member }));
  expect(updated).toMatchObject({ id: member.id, role: "Test" });
  const human = await Effect.runPromise(service.reconcile({ news: { squad: "s", member: { userId: "a" } as unknown as ProjectMember }, output: updated }));
  expect(human).toMatchObject({ memberType: "member", memberId: "a", role: "" });
  await Effect.runPromise(service.delete({ output: human }));
  await Effect.runPromise(service.delete({ output: human }));
  expect(rows).toEqual([leader]);
  expect(writes).toEqual(["POST", "PATCH", "POST", "DELETE", "DELETE", "DELETE"]);
});
