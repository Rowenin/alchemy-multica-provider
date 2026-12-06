import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Redacted, Schema as S } from "effect";
import { records, type McpServerConfig } from "./Api.ts";
import type { makeClient } from "./Client.ts";

export interface McpServerProps {
  name: string;
  config: Redacted.Redacted<McpServerConfig>;
}

type Server = typeof records.mcpServer.Type;

export function mcpServerLifecycle(client: ReturnType<typeof makeClient>, workspaceId: string) {
  const params = { id: workspaceId };
  const list = () => client.callAs(S.Array(records.mcpServer))("ListWorkspaceMcpServers", { params });
  const lookup = ({ id }: { id: string }) => list().pipe(Effect.map((rows) => rows.find((row) => row.id === id)));
  return {
    stables: ["id"] as "id"[],
    list: () => list().pipe(Effect.map((rows) => [...rows])),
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
    reconcile: ({ news, output }: { news: McpServerProps; output?: Server }) => {
      const json = { name: news.name, config: Redacted.value(news.config) };
      return output
        ? client.callAs(records.mcpServer)("UpdateWorkspaceMcpServer", { params: { ...params, serverId: output.id }, json })
        : client.callAs(records.mcpServer)("CreateWorkspaceMcpServer", { params, json });
    },
    delete: ({ output }: { output: Server }) =>
      client.call("DeleteWorkspaceMcpServer", { params: { ...params, serverId: output.id } }).pipe(
        Effect.asVoid, Effect.catchIf((e) => e.status === 404, () => Effect.void),
      ),
  };
}
