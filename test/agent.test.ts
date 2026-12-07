import { McpConfig } from "../src/index.ts";
import { expect, test } from "bun:test";
import { Effect, Redacted } from "effect";
import { agentLifecycle } from "../src/agent.ts";
import { makeClient } from "../src/Client.ts";
import type { AgentProps } from "../src/relationships.ts";

test("recover an agent after a partial apply and reconcile its integrations on the same UUID", async () => {
  const agent = { id: "a", workspace_id: "w", name: "Review", runtime_id: "r", archived_at: null as string | null,
    disabled_runtime_skills: [] as Record<string, unknown>[] };
  const bindings = new Map([["other", true]]);
  const bindingRows = () => [...bindings].map(([id, enabled]) => ({ id, enabled }));
  const writes: { path: string; data: Record<string, unknown> }[] = [];
  let created = false;
  let failToggle = true;
  const service = agentLifecycle(makeClient({ token: "fixture", fetch: async (url, init) => {
    const path = url.pathname.replace("/api/agents", "");
    if (init.method === "GET") {
      if (!path) {
        expect(url.searchParams.get("include_archived")).toBe("true");
        return Response.json(created ? [agent] : []);
      }
      if (path === "/a/mcp-servers") return Response.json(bindingRows());
      expect(path).toBe("/a");
      return Response.json(agent);
    }
    const data = JSON.parse(String(init.body ?? "{}"));
    writes.push({ path, data });
    switch (path) {
      case "":
        expect(created).toBe(false);
        expect(data).toMatchObject({ custom_env: { Review_Key: "first" }, skill_ids: ["skill"], template: "review" });
        expect(data).not.toHaveProperty("tool_details_visibility");
        created = true;
        Object.assign(agent, data);
        break;
      case "/a":
        expect(data).not.toHaveProperty("custom_env");
        expect(data).not.toHaveProperty("template");
        expect(data).not.toHaveProperty("skill_ids");
        Object.assign(agent, data);
        break;
      case "/a/mcp-servers": bindings.set(data.server_id, true); return Response.json(bindingRows());
      case "/a/mcp-servers/server/enabled":
        if (failToggle) { failToggle = false; return new Response(null, { status: 503 }); }
        bindings.set("server", data.enabled);
        return Response.json(bindingRows());
      case "/a/mcp-servers/server": bindings.delete("server"); return Response.json(bindingRows());
      case "/a/runtime-skills/enabled":
        expect(data.runtime_id).toBe(agent.runtime_id);
        agent.disabled_runtime_skills = data.enabled ? [] : [{ ...data, provider: "codex" }];
        return new Response(null, { status: 204 });
      case "/a/archive": agent.archived_at = "now"; break;
      case "/a/restore": agent.archived_at = null; break;
      case "/a/apps": case "/a/skills": case "/a/env": return Response.json({});
      default: throw new Error("Unexpected path " + path);
    }
    return Response.json(agent);
  } }));
  const news: AgentProps = { name: "Review", runtime: "r", template: "review", status: "idle",
    customEnv: { Review_Key: Redacted.make("first") }, toolDetailsVisibility: "restricted",
    mcpConfig: { docs: McpConfig.make({ url: "https://docs.example/mcp" }) },
    skills: ["skill"], apps: [{ toolkitSlug: "github", accountScope: "personal", level: "read" }],
    mcpServers: [{ serverId: "server", enabled: false }], disabledRuntimeSkills: [{ root: "provider", key: "legacy" }] };
  const args = { news, instanceId: "fixture" };
  expect((await Effect.runPromise(Effect.flip(service.reconcile(args)))).status).toBe(503);
  const output = await Effect.runPromise(service.reconcile(args));
  expect(output).toMatchObject({ toolDetailsVisibility: "restricted", disabledRuntimeSkills: [{ key: "legacy" }] });
  expect(output).not.toHaveProperty("customEnv");
  expect(output).not.toHaveProperty("mcpConfig");
  expect(writes.find((w) => !w.path)?.data.mcp_config).toEqual({ mcpServers: { docs: { url: "https://docs.example/mcp" } } });
  expect(writes.filter((w) => w.path === "/a/mcp-servers")).toHaveLength(1);
  expect(bindings.get("server")).toBe(false);
  expect(writes.find((w) => w.path === "/a/apps")?.data.apps).toEqual([{ toolkit_slug: "github", account_scope: "personal", level: "read" }]);
  const restored = await Effect.runPromise(service.reconcile({ ...args, output, olds: news,
    news: { name: "Review", runtime: "r2", composioToolkitAllowlist: ["github"] } }));
  expect(restored).toMatchObject({ id: "a", runtimeId: "r2", disabledRuntimeSkills: [] });
  expect([...bindings.keys()]).toEqual(["other"]);
  expect(writes.filter((w) => w.path === "/a/apps")).toHaveLength(2);
  expect(writes.filter((w) => w.path === "/a/env").at(-1)?.data).toEqual({ custom_env: {} });
  expect(writes.filter((w) => w.path === "/a/skills").at(-1)?.data).toEqual({ skill_ids: [] });
  expect(writes.filter((w) => w.path === "/a").at(-1)?.data).toMatchObject({ mcp_config: null, composio_toolkit_allowlist: ["github"] });
  await Effect.runPromise(service.delete({ output: restored }));
  await Effect.runPromise(service.delete({ output: restored }));
  expect(writes.filter((w) => w.path === "/a/archive")).toHaveLength(1);
});

test("a redeploy after destroy restores the archived agent the token's user owns", async () => {
  const writes: string[] = [];
  const agent: Record<string, unknown> = {
    id: "a", workspace_id: "w", name: "Review", runtime_id: "r", archived_at: "then", owner_id: "me",
    description: "[alchemy:instance=00000000000000000000000000000000]",
  };
  const service = agentLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    if (url.pathname === "/api/me") return Response.json({ id: "me" });
    if (init.method === "GET") return url.pathname === "/api/agents" ? Response.json([agent]) : Response.json(agent);
    writes.push(init.method + " " + url.pathname + " " + (init.body ?? ""));
    if (url.pathname === "/api/agents/a/restore") agent.archived_at = null;
    else Object.assign(agent, JSON.parse(String(init.body)));
    return Response.json(agent);
  } }));
  const news = { name: "Review", runtime: "r" };
  const restored = await Effect.runPromise(service.reconcile({ instanceId: "11111111111111111111111111111111", news }));
  // The earlier version's marker is cleared, and no new one is written.
  expect(restored).toMatchObject({ id: "a", archivedAt: null, description: "" });
  expect(writes.map((w) => w.split(" ").slice(0, 2).join(" "))).toEqual(["POST /api/agents/a/restore", "PUT /api/agents/a"]);
  expect(writes.join("\n")).not.toContain("alchemy:instance");

  // Someone else's archived agent is not restored: the request is a plain create.
  agent.archived_at = "then";
  agent.owner_id = "someone-else";
  writes.length = 0;
  await Effect.runPromise(Effect.exit(service.reconcile({ instanceId: "22222222222222222222222222222222", news })));
  expect(writes[0]).toStartWith("POST /api/agents ");
});
