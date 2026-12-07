import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { quickActionLifecycle } from "../src/quickAction.ts";

const server = (options: { loseCreate?: boolean } = {}) => {
  const state = { rows: [] as Record<string, unknown>[], writes: [] as string[] };
  let lose = options.loseCreate ?? false;
  const fetch = async (url: URL, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === "GET") {
      expect(url.pathname).toBe("/api/quick-actions");
      expect(url.searchParams.get("include_archived")).toBe("true");
      return Response.json({ quick_actions: state.rows });
    }
    state.writes.push(init.method + " " + url.pathname + (init.body ? " " + String(init.body) : ""));
    if (init.method === "POST") {
      expect(body).not.toHaveProperty("status");
      const row = {
        id: "qa" + (state.rows.length + 1), workspace_id: "w", description: "", assignee_type: "", assignee_id: "",
        visibility: "public", status: "active", use_count: 0, created_by_id: "u", ...body,
      };
      state.rows.push(row);
      if (lose) {
        lose = false;
        throw new Error("lost create response");
      }
      return Response.json(row, { status: 201 });
    }
    const row = state.rows.find((entry) => url.pathname.endsWith("/" + entry.id));
    if (!row) return Response.json({ error: "quick action not found" }, { status: 404 });
    if (init.method === "DELETE") {
      state.rows = state.rows.filter((entry) => entry !== row);
      return new Response(null, { status: 204 });
    }
    Object.assign(row, body);
    return Response.json(row);
  };
  return { state, service: quickActionLifecycle(makeClient({ token: "test", fetch })) };
};

const agent = { id: "agent-1", runtimeId: "r" } as never;
const squad = { id: "squad-1", leaderId: "a" } as never;
const instanceId = "0123456789abcdef0123456789abcdef";

test("a quick action is recovered after a lost create, updated in place, unassigned, and deleted", async () => {
  const { state, service } = server({ loseCreate: true });
  const news = { name: " Review ", description: "Review the PR", prompt: "Review the linked PR. ", assignee: agent };
  await Effect.runPromise(Effect.flip(service.reconcile({ instanceId, news })));
  const created = await Effect.runPromise(service.reconcile({ instanceId, news }));
  expect(created).toMatchObject({
    id: "qa1", name: "Review", prompt: "Review the linked PR.", assigneeType: "agent", assigneeId: "agent-1",
    description: "Review the PR\n[alchemy:instance=" + instanceId + "]",
  });
  expect(await Effect.runPromise(service.reconcile({ instanceId, news, olds: news, output: created }))).toEqual(created);
  const squadNews = { name: "Review", prompt: "Review the linked PR.", assignee: squad, visibility: "private" as const };
  const moved = await Effect.runPromise(service.reconcile({ instanceId, news: squadNews, olds: news, output: created }));
  expect(moved).toMatchObject({ id: "qa1", assigneeType: "squad", assigneeId: "squad-1", visibility: "private" });
  const plain = { name: "Review", prompt: "Review the linked PR." };
  const cleared = await Effect.runPromise(service.reconcile({ instanceId, news: plain, olds: squadNews, output: moved }));
  expect(cleared).toMatchObject({ assigneeType: "", assigneeId: "", visibility: "public" });
  await Effect.runPromise(service.delete({ output: cleared }));
  await Effect.runPromise(service.delete({ output: cleared }));
  expect(state.writes.filter((write) => write.startsWith("POST"))).toHaveLength(1);
  expect(state.writes.at(-2)).toBe("PATCH /api/quick-actions/qa1 " + JSON.stringify({
    name: "Review", prompt: "Review the linked PR.", visibility: "public",
    description: "[alchemy:instance=" + instanceId + "]", assignee_type: "", assignee_id: "",
  }));
  expect(state.writes.at(-1)).toBe("DELETE /api/quick-actions/qa1");
});

test("an action archived in Multica stays archived across deploys", async () => {
  const { state, service } = server();
  const news = { name: "Old", prompt: "Do the old thing." };
  const created = await Effect.runPromise(service.reconcile({ instanceId, news }));
  state.rows[0]!.status = "archived";
  const edited = await Effect.runPromise(service.reconcile({
    instanceId, news: { ...news, prompt: "Do the new thing." }, olds: news, output: created,
  }));
  expect(edited).toMatchObject({ status: "archived", prompt: "Do the new thing." });
  expect(state.writes.some((write) => write.includes("status"))).toBe(false);
});

test("a description that leaves no room for the marker fails before any request", async () => {
  const { state, service } = server();
  const error = await Effect.runPromise(Effect.flip(service.reconcile({
    instanceId, news: { name: "Long", prompt: "p", description: "x".repeat(149) },
  })));
  expect(error.message).toContain("at most 148 characters");
  expect(state.writes).toEqual([]);
  await Effect.runPromise(service.reconcile({ instanceId, news: { name: "Long", prompt: "p", description: "x".repeat(148) } }));
});
