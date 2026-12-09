import { expect } from "bun:test";
import { Effect, Redacted, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named } from "./support.ts";

const { test } = makeLive();

const servers = S.Array(S.Struct({ id: S.String, name: S.String }));

test.provider.skipIf(!live)("mcp server: create, rename, delete", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const list = Effect.flatMap(client.workspace, (id) =>
      client.runAs(servers)(Api.listWorkspaceMcpServers, { workspaceId: id }));
    yield* stack.destroy();
    const name = named(stack.stage, "mcp");
    const config = Redacted.make({ url: "https://example.com/mcp" } satisfies Multica.McpServerConfig);

    const created = yield* stack.deploy(Multica.McpServer("Server", { name, config }));
    expect((yield* list).find((row) => row.id === created.id)?.name).toBe(name);

    const renamed = yield* stack.deploy(Multica.McpServer("Server", { name: name + "-renamed", config }));
    expect(renamed.id).toBe(created.id);
    expect((yield* list).find((row) => row.id === created.id)?.name).toBe(name + "-renamed");

    yield* stack.destroy();
    expect((yield* list).some((row) => row.id === created.id)).toBe(false);
  }),
  { timeout: 120_000 },
);
