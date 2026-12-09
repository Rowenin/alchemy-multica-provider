import * as Multica from "@distilled.cloud/multica";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Redacted, Schema as S } from "effect";
import { records, type McpServerConfig } from "./Api.ts";
import type { MulticaClient, MulticaError } from "./Client.ts";

/** An MCP server: deploy it with `McpServer`, or list it in an agent's `mcpServers` to keep it on that agent alone. */
export interface McpServerSpec {
  /** Server name. Unique in the workspace, and the name the runtime mounts it under. */
  name: string;
  /** Server configuration. It is sent as a secret because it may hold tokens and headers. */
  config: Redacted.Redacted<McpServerConfig>;
}

export type McpServerProps = McpServerSpec;

type Server = typeof records.mcpServer.Type;

export function mcpServerLifecycle(client: MulticaClient) {
  const inWorkspace = <A>(f: (workspaceId: string) => Effect.Effect<A, MulticaError>) =>
    Effect.flatMap(client.workspace, f);
  const list = () => inWorkspace((workspaceId) => client.runAs(S.Array(records.mcpServer))(Multica.listWorkspaceMcpServers, { workspaceId }));
  const lookup = ({ id }: { id: string }) => list().pipe(Effect.map((rows) => rows.find((row) => row.id === id)));
  return {
    stables: ["id"] as "id"[],
    // alchemy-provider skill step 4: list returns only owned rows, and MCP servers carry no marker.
    list: () => Effect.succeed([]),
    lookup,
    read: ({ output, olds }: { output?: Server; olds: McpServerProps }) =>
      output ? lookup(output) : list().pipe(Effect.map((rows) => {
        // The API exposes no ownership tag. Explicit adoption is required for a name collision.
        const row = rows.find((entry) => entry.name === olds.name.trim());
        return row && Unowned(row);
      })),
    diff: ({ news, output }: { news: Input<McpServerProps>; output?: Server }) => Effect.sync(() => {
      if (output && isResolved(news) && news.name.trim() !== output.name) return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output }: { news: McpServerProps; output?: Server }) {
      const current = output && (yield* lookup(output));
      const body = { name: news.name, config: Redacted.value(news.config) as Record<string, unknown> };
      return yield* inWorkspace((workspaceId) => current
        ? client.runAs(records.mcpServer)(Multica.updateWorkspaceMcpServer, { workspaceId, serverId: current.id, ...body })
        : client.runAs(records.mcpServer)(Multica.createWorkspaceMcpServer, { workspaceId, ...body }));
    }),
    delete: ({ output }: { output: Server }) =>
      inWorkspace((workspaceId) => client.run(Multica.deleteWorkspaceMcpServer, { workspaceId, serverId: output.id })).pipe(
        Effect.asVoid, Effect.catchIf((e) => e.status === 404, () => Effect.void),
      ),
  };
}
