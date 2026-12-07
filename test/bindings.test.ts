import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer, Redacted } from "effect";
import { deliverWebhook, TriggerAutopilot, TriggerAutopilotHttp } from "../src/triggerAutopilot.ts";
import { RunQuickAction, RunQuickActionHttp, runQuickAction } from "../src/runQuickAction.ts";

const hookUrl = "https://api.multica.ai/api/webhooks/autopilots/secret-token";

const recorder = (status: number, body: unknown) => {
  const calls: { url: string; method?: string; headers: Headers; body: string }[] = [];
  const send = async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: String(init.body ?? "") });
    return Response.json(body, { status });
  };
  return { calls, send };
};

test("a webhook delivery wraps a named event, signs the body and maps the response", async () => {
  const { calls, send } = recorder(200, { status: "accepted", delivery_id: "d1", run_id: "r1", autopilot_id: "a", trigger_id: "t" });
  const result = await Effect.runPromise(deliverWebhook(Redacted.make(hookUrl), Redacted.make("shh"), {
    event: "deploy.failed", payload: { service: "api" }, idempotencyKey: "abc",
  }, send));
  expect(result).toEqual({ status: "accepted", deliveryId: "d1", runId: "r1" });
  const [call] = calls;
  expect(call!.url).toBe(hookUrl);
  expect(call!.method).toBe("POST");
  expect(JSON.parse(call!.body)).toEqual({ event: "deploy.failed", eventPayload: { service: "api" } });
  expect(call!.headers.get("Idempotency-Key")).toBe("abc");
  expect(call!.headers.get("X-Hub-Signature-256")).toBe("sha256=" + createHmac("sha256", "shh").update(call!.body).digest("hex"));
});

test("a webhook delivery without an event sends the payload as the body, unsigned", async () => {
  const { calls, send } = recorder(200, { status: "ignored", delivery_id: "d2", reason_code: "quota_exceeded" });
  const result = await Effect.runPromise(deliverWebhook(hookUrl, undefined, { payload: [1, 2] }, send));
  expect(result).toEqual({ status: "ignored", deliveryId: "d2", reason: "quota_exceeded" });
  expect(calls[0]!.body).toBe("[1,2]");
  expect(calls[0]!.headers.has("X-Hub-Signature-256")).toBe(false);
  expect(calls[0]!.headers.has("Idempotency-Key")).toBe(false);
});

test("a rejected webhook delivery fails without echoing the URL", async () => {
  const { send } = recorder(401, { status: "rejected", delivery_id: "d3", reason: "invalid_signature" });
  const error = await Effect.runPromise(Effect.flip(deliverWebhook(hookUrl, "wrong", { payload: {} }, send)));
  expect(error).toMatchObject({ status: 401, body: { reason: "invalid_signature" } });
  expect(error.message).not.toContain("secret-token");
});

test("a webhook delivery refuses malformed requests before sending", async () => {
  const { calls, send } = recorder(200, {});
  for (const request of [null, undefined, "x", 1, [], { payload: null }, { payload: "x" }, { payload: {}, event: "" }, { payload: {}, event: 1 }])
    await Effect.runPromise(Effect.flip(deliverWebhook(hookUrl, undefined, request as never, send)));
  await Effect.runPromise(Effect.flip(deliverWebhook(null, undefined, { payload: {} }, send)));
  expect(calls).toHaveLength(0);
});

const commentBody = {
  id: "c1", issue_id: "i1", author_type: "member", author_id: "u1", content: "Review this", created_at: "2026-12-06T00:00:00Z",
};

test("running a quick action posts to the issue's run route in the bound workspace", async () => {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json(commentBody, { status: 201 });
  };
  const comment = await Effect.runPromise(runQuickAction({
    token: Redacted.make("pat"), serverUrl: "https://multica.example/prefix", workspaceId: "w1", quickActionId: "qa1", fetch,
  }, { issueId: " ENG-42 " }));
  expect(comment).toEqual({
    id: "c1", issueId: "i1", authorType: "member", authorId: "u1", content: "Review this", createdAt: "2026-12-06T00:00:00Z",
  });
  expect(calls[0]!.init.method).toBe("POST");
  expect(calls[0]!.url.href).toBe("https://multica.example/prefix/api/issues/ENG-42/quick-actions/qa1/run");
  const headers = new Headers(calls[0]!.init.headers);
  expect(headers.get("Authorization")).toBe("Bearer pat");
  expect(headers.get("X-Workspace-ID")).toBe("w1");
});

test("running a quick action refuses malformed requests and missing bindings", async () => {
  let sent = 0;
  const fetch = async () => (sent++, Response.json(commentBody));
  const settings = { token: "pat", serverUrl: undefined, workspaceId: "w1", quickActionId: "qa1", fetch };
  for (const request of [null, undefined, "ENG-1", 1, [], { issueId: "" }, { issueId: " " }, { issueId: 1 }])
    await Effect.runPromise(Effect.flip(runQuickAction(settings, request as never)));
  for (const missing of [{ token: undefined }, { workspaceId: undefined }, { quickActionId: undefined }])
    await Effect.runPromise(Effect.flip(runQuickAction({ ...settings, ...missing }, { issueId: "ENG-1" })));
  expect(sent).toBe(0);
});

const fakeHost = () => {
  const env = new Map<string, unknown>();
  const ctx = {
    Type: "Test", id: "host", env: {},
    set: (key: string, output: Output.Output) =>
      Effect.sync(() => {
        env.set(key, Output.isLiteralExpr(output) ? output.value : undefined);
        return key;
      }),
    get: <T>(key: string) => Effect.sync(() => env.get(key) as T),
  };
  return { env, layer: Layer.succeed(RuntimeContext, ctx as never) };
};

const attribute = Output.literal;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("TriggerAutopilot binds the trigger URL and signing secret to the host", async () => {
  const host = fakeHost();
  const { calls, send } = recorder(200, { status: "accepted", delivery_id: "d1", run_id: "r1" });
  globalThis.fetch = send as typeof fetch;
  const trigger = { FQN: "Stack/Deploys", LogicalId: "Deploys", webhookUrl: attribute(Redacted.make(hookUrl)) };
  const result = await Effect.runPromise(Effect.gen(function* () {
    const bind = yield* TriggerAutopilot;
    const start = yield* bind(trigger as never, { signingSecret: Redacted.make("shh") });
    return yield* start({ payload: { ok: true } });
  }).pipe(Effect.provide(TriggerAutopilotHttp), Effect.provide(host.layer)));
  expect(result).toEqual({ status: "accepted", deliveryId: "d1", runId: "r1" });
  expect(calls[0]!.headers.get("X-Hub-Signature-256")).toStartWith("sha256=");
  expect([...host.env.keys()].every((key) => /^MULTICA_[0-9a-f_]+_(WEBHOOK_URL|SIGNING_SECRET)$/.test(key))).toBe(true);
  expect(host.env.size).toBe(2);
});

test("RunQuickAction binds the action, workspace, token and server URL to the host", async () => {
  const host = fakeHost();
  const calls: { url: string; headers: Headers }[] = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    return Response.json(commentBody, { status: 201 });
  }) as typeof fetch;
  const action = { FQN: "Stack/Review", LogicalId: "Review", id: attribute("qa1"), workspaceId: attribute("w1") };
  await Effect.runPromise(Effect.gen(function* () {
    const bind = yield* RunQuickAction;
    const run = yield* bind(action as never, { token: Redacted.make("pat"), serverUrl: "https://multica.example" });
    return yield* run({ issueId: "ENG-7" });
  }).pipe(Effect.provide(RunQuickActionHttp), Effect.provide(host.layer)));
  expect(calls[0]!.url).toBe("https://multica.example/api/issues/ENG-7/quick-actions/qa1/run");
  expect(calls[0]!.headers.get("Authorization")).toBe("Bearer pat");
  expect(calls[0]!.headers.get("X-Workspace-ID")).toBe("w1");
  expect(host.env.size).toBe(4);
  expect([...host.env.values()].some(Redacted.isRedacted)).toBe(true);
});

test("the bindings need a Platform host", async () => {
  const exit = await Effect.runPromiseExit(Effect.gen(function* () {
    yield* TriggerAutopilot;
  }).pipe(Effect.provide(TriggerAutopilotHttp)));
  expect(exit._tag).toBe("Failure");
});

test("at runtime the bindings read the host environment without writing to it", async () => {
  const host = fakeHost();
  const trigger = { FQN: "Stack/Deploys", LogicalId: "Deploys", webhookUrl: attribute(Redacted.make(hookUrl)) };
  const { calls, send } = recorder(200, { status: "accepted", delivery_id: "d1" });
  globalThis.fetch = send as typeof fetch;
  await Effect.runPromise(Effect.gen(function* () {
    yield* TriggerAutopilot(trigger as never);
  }).pipe(Effect.provide(TriggerAutopilotHttp), Effect.provide(host.layer)));
  const [key] = [...host.env.keys()];
  globalThis.__ALCHEMY_RUNTIME__ = true;
  try {
    const writes: string[] = [];
    const runtime = Layer.succeed(RuntimeContext, {
      Type: "Test", id: "host", env: {},
      set: (k: string) => Effect.sync(() => (writes.push(k), k)),
      get: <T>(k: string) => Effect.sync(() => (k === key ? Redacted.make(hookUrl) : undefined) as T),
    } as never);
    const result = await Effect.runPromise(Effect.gen(function* () {
      const bind = yield* TriggerAutopilot;
      const start = yield* bind({ ...trigger, webhookUrl: undefined } as never);
      return yield* start({ payload: {} });
    }).pipe(Effect.provide(TriggerAutopilotHttp), Effect.provide(runtime)));
    expect(result.deliveryId).toBe("d1");
    expect(writes).toEqual([]);
    expect(calls[0]!.url).toBe(hookUrl);
  } finally {
    globalThis.__ALCHEMY_RUNTIME__ = undefined;
  }
});
