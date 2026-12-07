import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { runtimeProfileLifecycle, runtimeSettingsLifecycle } from "../src/runtimeSettings.ts";

test("runtime patches respect omitted fields and release a daemon-owned runner on destroy", async () => {
  const writes: unknown[] = [];
  const row = { id: "runner", name: "host", provider: "codex", daemon_id: "daemon", profile_id: "profile" };
  const service = runtimeSettingsLifecycle(makeClient({ token: "fixture", fetch: async (url, init) => {
    if (init.method === "GET") return Response.json([row]);
    expect([init.method, url.pathname]).toEqual(["PATCH", "/api/runtimes/runner"]);
    writes.push(JSON.parse(String(init.body)));
    return Response.json(row);
  } }));
  const news = { runtime: "runner", customName: "Review", maxConcurrentTasks: 4, sharedWith: ["u"] };
  const output = await Effect.runPromise(service.reconcile({ news }));
  expect(await Effect.runPromise(service.read({ output }))).toMatchObject({ daemonId: "daemon", profileId: "profile" });
  await Effect.runPromise(service.reconcile({ news: { runtime: "runner" }, olds: news }));
  await Effect.runPromise(service.delete());
  expect(writes).toEqual([
    { custom_name: "Review", max_concurrent_tasks: 4, shared_with: ["u"] },
    { custom_name: "", max_concurrent_tasks: null, shared_with: [] },
  ]);
});

test("profile retries recover the server ID and omit immutable fields on PATCH", async () => {
  let row: Record<string, unknown> | undefined;
  let creates = 0;
  const service = runtimeProfileLifecycle(makeClient({ token: "fixture", workspaceId: "test", fetch: async (url, init) => {
    expect(url.pathname).toStartWith("/api/workspaces/test/runtime-profiles");
    if (init.method === "GET") return Response.json(url.pathname.endsWith("profiles") ? { runtime_profiles: row ? [row] : [] } : row);
    const body = JSON.parse(String(init.body));
    if (init.method === "POST") {
      creates++;
      expect(body.runtime_type).toBe("codex");
      row = { ...body, id: "p", workspace_id: "test", protocol_family: "codex", fixed_args: [], visibility: "workspace", enabled: true };
      throw new Error("lost response");
    }
    expect(init.method).toBe("PATCH");
    expect(body).not.toHaveProperty("runtime_type");
    expect(body).not.toHaveProperty("protocol_family");
    Object.assign(row!, body);
    return Response.json(row);
  } }));
  const news = { displayName: "Review", commandName: "codex", runtimeType: "codex", daemonId: "d" };
  const args = { news, instanceId: "instance" };
  await Effect.runPromise(Effect.flip(service.reconcile(args)));
  const output = await Effect.runPromise(service.reconcile(args));
  expect(output.id).toBe("p");
  expect(creates).toBe(1);
  expect(await Effect.runPromise(service.diff({ news: { ...news, runtimeType: "claude" }, output })))
    .toEqual({ action: "replace", deleteFirst: true });
  expect(await Effect.runPromise(service.diff({ news: { ...news, daemonId: "another" }, output })))
    .toEqual({ action: "replace", deleteFirst: true });
});
