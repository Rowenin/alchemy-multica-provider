import { expect, test } from "bun:test";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect, Redacted } from "effect";
import { McpConfig, makeClient, type McpServer, type McpServerConfig, type McpServerProps, type McpServerSpec } from "../src/index.ts";
import { agentInput } from "../src/relationships.ts";
import { mcpServerLifecycle } from "../src/mcpServer.ts";

test("workspace MCP server create recovery, UUID binding, rename, config update and delete", async () => {
  const config = { type: "http", url: "https://docs.example/mcp", headers: { "X-Docs-Key": "fixture" } } satisfies McpServerConfig;
  let row: { id: string; workspace_id: string; name: string; transport: string } | undefined;
  const service = mcpServerLifecycle(makeClient({ token: "test", workspaceId: "ws", fetch: async (url, init) => {
    const path = "/api/workspaces/ws/mcp-servers";
    if (init.method === "GET") {
      expect(url.pathname).toBe(path);
      return Response.json(row ? [{ ...row, agent_count: 1 }] : []);
    }
    if (init.method === "POST") {
      expect(url.pathname).toBe(path);
      expect(JSON.parse(String(init.body))).toEqual({ name: "docs", config });
      row = { id: "server", workspace_id: "ws", name: "docs", transport: "http" };
      throw new Error("lost create response");
    }
    expect(url.pathname).toBe(path + "/server");
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body));
      expect(body.config).toEqual({ command: "docs", args: ["serve"] });
      row = { ...row!, name: body.name, transport: "stdio" };
      return Response.json(row);
    }
    expect(init.method).toBe("DELETE");
    if (!row) return new Response(null, { status: 404 });
    row = undefined;
    return new Response(null, { status: 204 });
  } }));
  const news = { name: "docs", config: McpConfig.make(config) };
  expect(await Effect.runPromise(service.read({ olds: news }))).toBeUndefined();
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const existing = await Effect.runPromise(service.read({ olds: news }));
  expect(Unowned.is(existing)).toBe(true);
  const updated = await Effect.runPromise(service.reconcile({ output: existing, news: {
    name: "local-docs", config: McpConfig.make({ command: "docs", args: ["serve"] }),
  } }));
  expect(updated).toEqual({ id: "server", workspaceId: "ws", name: "local-docs", transport: "stdio" });
  expect((await Effect.runPromise(service.lookup(updated)))?.agentCount).toBe(1);
  const binding = agentInput({ name: "reviewer", runtime: "rt", mcpServers: [
    { server: updated as unknown as McpServer, enabled: false },
  ] }).mcpServers;
  expect(binding).toEqual([{ serverId: "server", enabled: false }]);
  await Effect.runPromise(service.delete({ output: updated }));
  await Effect.runPromise(service.delete({ output: updated }));
  expect(await Effect.runPromise(service.lookup(updated))).toBeUndefined();
});

test("one spec deploys as a workspace server or stays inline on an agent", () => {
  const docs = { type: "sse", url: "https://docs.example/events" } satisfies McpServerConfig;
  const spec = { name: "docs", config: McpConfig.make(docs) } satisfies McpServerSpec;
  const props: McpServerProps = spec;
  expect(props).toBe(spec);
  expect(Redacted.isRedacted(spec.config)).toBe(true);
  expect(String(spec.config)).not.toContain(docs.url);

  const local = { name: "local", config: McpConfig.make({ command: "docs", args: ["serve"], env: { FORMAT: "json" } }) };
  const shared = { id: "server", workspaceId: "ws", name: "shared", transport: "http" } as unknown as McpServer;
  const desired = agentInput({ name: "reviewer", runtime: "rt", mcpServers: [spec, shared, local, { serverId: "other", enabled: false }] });
  expect(desired.mcpConfig).toEqual([spec, local]);
  expect(desired.mcpServers).toEqual([{ serverId: "server", enabled: undefined }, { serverId: "other", enabled: false }]);
  expect(agentInput({ name: "reviewer", runtime: "rt", mcpServers: [shared] })).not.toHaveProperty("mcpConfig");

  // @ts-expect-error A remote server requires url.
  const missingUrl: McpServerConfig = { type: "http", urrl: "https://docs.example" };
  // @ts-expect-error HTTP headers must be strings.
  const badHeader: McpServerConfig = { url: "https://docs.example", headers: { Count: 1 } };
  // @ts-expect-error A spec takes a name.
  const unnamed: McpServerSpec = { config: McpConfig.make(docs) };
  // @ts-expect-error The config is wrapped as a secret.
  const plain: McpServerSpec = { name: "docs", config: docs };
});
