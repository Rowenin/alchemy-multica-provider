import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { systemWakeupLifecycle, type SystemWakeupProps } from "../src/systemWakeup.ts";

test("manage only declared workspace wakeup defaults and recover a lost update", async () => {
  const row = { rule: "child_done", enabled: false, instruction: "Existing", builtin_instruction: "Review", customized: 4 };
  const writes: Record<string, unknown>[] = [];
  const service = systemWakeupLifecycle(makeClient({ token: "fixture", workspaceId: "workspace", fetch: async (url, init) => {
    expect(new Headers(init.headers).get("X-Workspace-ID")).toBe("workspace");
    if (init.method === "PUT") {
      expect(url.pathname).toBe("/api/system-wakeups/child_done");
      const patch = JSON.parse(String(init.body));
      writes.push(patch);
      Object.assign(row, patch);
      if (writes.length === 1) throw new Error("lost response");
    } else {
      expect(init.method).toBe("GET");
      expect(url.pathname).toBe("/api/system-wakeups");
    }
    return Response.json([row]);
  } }));
  const news: SystemWakeupProps = { rule: "child_done", enabled: true };
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const output = await Effect.runPromise(service.reconcile({ news }));
  expect(output).toMatchObject({ enabled: true, instruction: "Existing", builtinInstruction: "Review", customized: 4 });
  expect(writes).toEqual([{ enabled: true }]);
  row.enabled = false;
  const refreshed = await Effect.runPromise(service.read({ output }));
  expect(await Effect.runPromise(service.diff({ news, output: refreshed }))).toEqual({ action: "update" });
  await Effect.runPromise(service.reconcile({ news: { rule: "child_done", instruction: "" } }));
  expect(writes).toEqual([{ enabled: true }, { instruction: "" }]);
  await Effect.runPromise(service.delete());
  expect(row).toMatchObject({ instruction: "", enabled: false, customized: 4 });
});
