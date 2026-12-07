import { expect, test } from "bun:test";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { lookupRuntimeModel } from "../src/runtimeModel.ts";
import { agentInput } from "../src/relationships.ts";

test("model lookup polls pending discovery and filters by catalog provider", async () => {
  const calls: string[] = [];
  const client = makeClient({
    token: "fixture",
    fetch: async (url, init) => {
      calls.push(init.method + " " + url.pathname);
      const done = init.method === "GET";
      return Response.json({
        id: "req",
        runtime_id: "rt",
        supported: true,
        status: done ? "completed" : "pending",
        models: done
          ? [
              { id: "model", provider: "alpha" },
              { id: "model", provider: "beta", service_tiers: [{ id: "fast", name: "Fast" }] },
            ]
          : [],
      });
    },
  });
  const selected = await Effect.runPromise(
    lookupRuntimeModel(client, { runtimeId: "rt", id: "model", provider: "beta" }),
  );
  expect(selected).toEqual({ runtimeId: "rt", id: "model", provider: "beta", serviceTiers: [{ id: "fast", name: "Fast" }] });
  expect(calls).toEqual(["POST /api/runtimes/rt/models", "GET /api/runtimes/rt/models/req"]);
});

test("cached unavailable model reports the runner's reason", async () => {
  const client = makeClient({
    token: "fixture",
    fetch: async () =>
      Response.json({
        id: "req",
        runtime_id: "rt",
        status: "completed",
        supported: true,
        unavailable_models: [{ id: "model", reason: "Upgrade the CLI" }],
      }),
  });
  const error = await Effect.runPromise(
    Effect.flip(lookupRuntimeModel(client, { runtimeId: "rt", id: "model" })),
  );
  expect(error.message).toContain("Upgrade the CLI");
});

test("manual pins and bare runtime IDs map to the agent API", () => {
  expect(agentInput({ name: "agent", runtime: { runtime: "rt", model: "manual" } })).toEqual({
    name: "agent",
    runtimeId: "rt",
    model: "manual",
  });
  expect(agentInput({ name: "agent", runtime: "rt" }).model).toBeUndefined();
});
