import { expect, test } from "bun:test";
import * as Multica from "@distilled.cloud/multica";
import { Effect, Schema, Stream } from "effect";
import { api, makeClient, resolveWorkspace } from "../src/index.ts";
import { deferredClient } from "../src/Client.ts";

const run = Effect.runPromise;

test("hosted default, self-hosted prefix, auth, workspace header and path encoding", async () => {
  const seen: string[] = [];
  const fetch = async (url: URL, init: RequestInit) => {
    seen.push(url.toString());
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test");
    workspaces.push(new Headers(init.headers).get("X-Workspace-ID"));
    return Response.json({ id: "123" });
  };
  const workspaces: (string | null)[] = [];
  expect(
    await run(makeClient({ token: "test", fetch }).runAs(Schema.Struct({ id: Schema.String }))(Multica.getMe, {})),
  ).toEqual({ id: "123" });
  const client = makeClient({ token: "test", workspaceId: "w", serverUrl: "http://localhost:9999/multica/", fetch });
  await run(client.run(Multica.getIssue, { id: "abc/def" }));
  await run(client.request("GET", "/api/issues", { query: { key: ["a", "b"] } }));
  expect(seen).toEqual([
    "https://api.multica.ai/api/me",
    "http://localhost:9999/multica/api/issues/abc%2Fdef",
    "http://localhost:9999/multica/api/issues?key=a&key=b",
  ]);
  expect(workspaces).toEqual([null, "w", "w"]);
  expect((await run(Effect.result(client.run(Multica.getIssue, { id: ".." }))))._tag).toBe("Failure");
  expect(seen).toHaveLength(3);
});

test("retry throttled reads, preserve write errors and reject malformed success bodies", async () => {
  let count = 0;
  const client = makeClient({
    token: "test",
    fetch: async () => {
      ++count;
      return count === 2
        ? Response.json([])
        : Response.json({ error: "busy" }, { status: 429, headers: { "retry-after": "0" } });
    },
  });
  expect(await run(client.run(Multica.listWorkspaces, {}))).toEqual([]);
  const error = await run(Effect.flip(client.run(Multica.createProject, { title: "p" })));
  expect(error.status).toBe(429);
  expect(error.body).toEqual({ error: "busy" });
  expect(count).toBe(3);
  const malformed = makeClient({ token: "test", fetch: async () => Response.json({}) });
  expect((await run(Effect.flip(api(malformed).labels.get("id")))).message).toContain(
    "Unexpected Multica response",
  );
});

test("raw calls preserve multipart bodies and binary responses", async () => {
  const form = new FormData();
  form.append("file", new Blob(["bytes"]), "test.txt");
  const client = makeClient({
    token: "test",
    fetch: async (_, init) => {
      expect(init.body).toBe(form);
      expect(new Headers(init.headers).has("Content-Type")).toBe(false);
      return new Response(new Uint8Array([0, 255]));
    },
  });
  const response = await run(client.raw("POST", "/api/upload-file", { body: form }));
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 255]));
});

test("workspace discovery selects only an unambiguous workspace", async () => {
  const one = { id: "one", name: "One", slug: "one" };
  const client = makeClient({ token: "test", fetch: async () => Response.json([one]) });
  expect((await run(resolveWorkspace(client))).workspaceId).toBe("one");
  const multiple = makeClient({
    token: "test",
    fetch: async () => Response.json([one, { id: "two", name: "Two", slug: "two" }]),
  });
  expect((await run(Effect.flip(resolveWorkspace(multiple)))).message).toContain("can see 2 workspaces");
});

test("issue stream follows offset pagination across a full page", async () => {
  const offsets: number[] = [];
  const client = makeClient({
    token: "test",
    fetch: async (url) => {
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      const issues = Array.from({ length: offset === 0 ? 100 : 1 }, (_, n) => ({
        id: String(n + offset),
        workspace_id: "w",
        title: "t",
        identifier: "ISS-" + n,
        status: "todo",
        priority: "none",
      }));
      return Response.json({ issues, total: 101 });
    },
  });
  const issues = await run(Stream.runCollect(api(client).issues.list()));
  expect(issues.length).toBe(101);
  expect(offsets).toEqual([0, 100]);
});

test("attachment downloads follow signed storage redirects without credentials", async () => {
  const client = makeClient({
    token: "secret",
    workspaceId: "workspace",
    fetch: async (url, init) => {
      if (url.host === "api.multica.ai")
        return Response.redirect("https://storage.example/signed", 302);
      expect(url.host).toBe("storage.example");
      expect(Array.from(new Headers(init.headers))).toEqual([]);
      return new Response("download");
    },
  });
  const response = await run(client.raw("GET", "/api/attachments/attachment/download"));
  expect(await response.text()).toBe("download");
});

test("typed operations translate field names while preserving arbitrary runtime settings", async () => {
  const runtimeConfig = { toolPath: "/tools", custom_flag: true };
  const client = makeClient({
    token: "test",
    fetch: async (_url, init) => {
      expect(JSON.parse(String(init.body))).toEqual({
        name: "Coordinator",
        runtime_id: "runtime",
        runtime_config: runtimeConfig,
        invocation_targets: [{ target_type: "member", target_id: "member" }],
      });
      return Response.json({
        id: "agent",
        name: "Coordinator",
        runtime_id: "runtime",
        workspace_id: "workspace",
      });
    },
  });
  const agent = await run(
    api(client).agents.create({
      name: "Coordinator",
      runtimeId: "runtime",
      runtimeConfig,
      invocationTargets: [{ targetType: "member", targetId: "member" }],
    }),
  );
  expect(agent).toEqual({
    id: "agent",
    name: "Coordinator",
    runtimeId: "runtime",
    workspaceId: "workspace",
  });
});

test("a deferred client resolves and verifies its workspace once across concurrent uses", async () => {
  let listed = 0;
  let verified = 0;
  const client = deferredClient(
    Effect.succeed({
      options: {
        token: "test",
        fetch: async (url: URL) => {
          if (url.pathname === "/api/workspaces") {
            ++listed;
            await new Promise((resolve) => setTimeout(resolve, 5));
            return Response.json([{ id: "one", name: "One", slug: "one" }]);
          }
          return Response.json({ id: "x" });
        },
      },
      verify: () => Effect.sync(() => void ++verified),
    }),
  );
  const ids = await run(
    Effect.all(Array.from({ length: 10 }, () => client.workspace), { concurrency: "unbounded" }),
  );
  expect(ids).toEqual(Array(10).fill("one"));
  expect(await run(client.workspace)).toBe("one");
  expect(listed).toBe(1);
  expect(verified).toBe(1);
});
