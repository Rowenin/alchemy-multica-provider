import type { ProjectMember } from "../src/index.ts";
import { expect, test } from "bun:test";
import { Cron, Effect, Redacted } from "effect";
import { scheduleCronFields, autopilotLifecycle, scheduleTriggerLifecycle, webhookTriggerLifecycle, collaboratorLifecycle, type AutopilotWebhookTriggerProps } from "../src/autopilot.ts";
import { makeClient } from "../src/Client.ts";

test("recover a paused pilot after a lost PATCH response and clear removed settings", async () => {
  const row = { id: "p", title: "Reviews", workspace_id: "w", execution_mode: "run_only",
    assignee_id: "agent", description: "", status: "active" };
  let created = false;
  let losePatch = true;
  const mutations: object[] = [];
  const service = autopilotLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    if (init.method === "GET") {
      if (url.pathname.endsWith("/p")) return Response.json({ autopilot: row });
      return Response.json({ autopilots: created && (url.searchParams.get("status") === "archived") === (row.status === "archived") ? [row] : [] });
    }
    const data = JSON.parse(String(init.body));
    mutations.push(data);
    if (init.method === "POST") {
      expect(created).toBe(false);
      expect(data.status).toBeUndefined();
      created = true;
    }
    Object.assign(row, data);
    if (init.method === "PATCH" && losePatch) {
      losePatch = false;
      throw new Error("lost response");
    }
    return Response.json(row);
  } }));
  const base = { title: "Reviews", assigneeId: "agent", executionMode: "run_only" as const };
  const olds = { ...base, project: "project", status: "paused" as const, issueTitleTemplate: "Review",
    subscribers: ["member"] };
  const args = { news: olds, instanceId: "one" };
  await Effect.runPromise(Effect.flip(service.reconcile(args)));
  const output = await Effect.runPromise(service.reconcile(args));
  expect(mutations[0]).toMatchObject({ subscribers: [{ user_type: "member", user_id: "member" }] });
  expect(output.status).toBe("paused");
  const result = await Effect.runPromise(service.reconcile({ ...args, olds, news: { ...base, status: "active" }, output }));
  expect(result).toMatchObject({ projectId: null, issueTitleTemplate: null, subscribers: [], status: "active" });
  expect(mutations.at(-1)).toMatchObject({ project_id: null, issue_title_template: null, subscribers: [] });
});

test("webhook retries reuse the trigger and protect its credentials, filter changes and deletion", async () => {
  const rows = new Map<string, Record<string, unknown>>();
  let loseCreate = true;
  const requests: { method: string; data: Record<string, unknown> }[] = [];
  const service = webhookTriggerLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    const parts = url.pathname.split("/");
    expect(parts.slice(1, 4)).toEqual(["api", "autopilots", "p"]);
    if (init.method === "GET") return Response.json({ triggers: [...rows.values()] });
    const data = init.body ? JSON.parse(String(init.body)) : {};
    requests.push({ method: init.method!, data });
    if (init.method === "POST") {
      expect(data.enabled).toBeUndefined();
      rows.set("t", { ...data, id: "t", autopilot_id: "p", enabled: true, webhook_url: "https://example.test/secret",
        webhook_token: "secret", has_signing_secret: false });
      if (loseCreate) { loseCreate = false; throw new Error("lost response"); }
    } else if (init.method === "DELETE") return new Response(null, { status: rows.delete("t") ? 204 : 404 });
    else if (init.method === "PUT") {
      expect(parts.at(-1)).toBe("signing-secret");
      rows.get("t")!.has_signing_secret = Boolean(data.signing_secret);
    } else Object.assign(rows.get("t")!, data);
    return Response.json(rows.get("t"));
  } }));
  const news: AutopilotWebhookTriggerProps = { autopilot: "p", provider: "github", enabled: false,
    signingSecret: Redacted.make("fixture-signing-secret"), eventFilters: [{ event: "issues", actions: ["opened"],
      conditions: [{ path: "issue.title", op: "contains", value: "release", ignoreCase: true }] }] };
  const args = { news, instanceId: "one" };
  await Effect.runPromise(Effect.flip(service.reconcile(args)));
  const row = await Effect.runPromise(service.reconcile(args));
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  expect(row).toMatchObject({ enabled: false, hasSigningSecret: true, eventFilters: news.eventFilters });
  expect(rows.get("t")!.event_filters).toEqual([{ event: "issues", actions: ["opened"],
    conditions: [{ path: "issue.title", op: "contains", value: "release", ignore_case: true }] }]);
  expect(Redacted.value(row.webhookUrl!)).toBe("https://example.test/secret");
  expect(JSON.stringify(row)).not.toContain("/secret");
  expect(row).not.toHaveProperty("webhookToken");
  const changed = await Effect.runPromise(service.reconcile({ ...args, output: row, olds: news,
    news: { autopilot: "p", provider: "github" } }));
  expect(changed).toMatchObject({ eventFilters: [], enabled: true, hasSigningSecret: false });
  expect(await Effect.runPromise(service.diff({ output: row, instanceId: "one", news: { ...news, provider: "generic" } }))).toEqual({ action: "replace" });
  await Effect.runPromise(service.delete({ output: row }));
  await Effect.runPromise(service.delete({ output: row }));
});

test("schedule cron, timezone and enablement round trip without webhook-only fields", async () => {
  const rows: object[] = [];
  const service = scheduleTriggerLifecycle(makeClient({ token: "test", fetch: async (_, init) => {
    if (init.method === "GET") return Response.json({ triggers: rows });
    const data = JSON.parse(String(init.body));
    expect(data).not.toHaveProperty("provider");
    expect(data).not.toHaveProperty("event_filters");
    if (init.method === "POST") rows.push({ id: "s", autopilot_id: "p", has_signing_secret: false, enabled: true, ...data });
    else Object.assign(rows[0]!, data);
    return Response.json(rows[0]);
  } }));
  const news = { autopilot: "p", ...scheduleCronFields(Cron.parseUnsafe("0 9 * * *", "America/Chicago")), enabled: false };
  const args = { news, instanceId: "schedule" };
  const output = await Effect.runPromise(service.reconcile(args));
  expect(output).toMatchObject({ enabled: false, cronExpression: news.cronExpression, timezone: news.timezone });
  const changed = await Effect.runPromise(service.reconcile({ ...args, output, news: { ...news, timezone: undefined, enabled: true } }));
  expect(changed).toMatchObject({ id: output.id, timezone: "UTC", enabled: true });
});

test("collaborator retry, move and destruction preserve independent grants", async () => {
  const members = new Set(["other"]);
  let adds = 0;
  const service = collaboratorLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    if (init.method === "POST") {
      members.add(JSON.parse(String(init.body)).user_id);
      if (++adds === 1) throw new Error("lost response");
    }
    if (init.method === "DELETE" && !members.delete(url.pathname.split("/").at(-1)!)) return new Response(null, { status: 404 });
    return Response.json({ collaborators: [...members].map((user_id) => ({ user_id })) });
  } }));
  const news = { autopilot: "p", memberId: "editor" };
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const output = await Effect.runPromise(service.reconcile({ news }));
  const moved = await Effect.runPromise(service.reconcile({ news: { autopilot: news.autopilot, member: { userId: "next" } as unknown as ProjectMember }, output }));
  expect([...members]).toEqual(["other", "next"]);
  await Effect.runPromise(service.delete({ output: moved }));
  await Effect.runPromise(service.delete({ output: moved }));
  expect([...members]).toEqual(["other"]);
});

test("each trigger provider looks up and deletes only its own kind", async () => {
  const client = makeClient({ token: "fixture", fetch: async (_, init) => {
    expect(init.method).toBe("GET");
    return Response.json({ triggers: ["schedule", "webhook"].map((kind) => ({
      kind, id: kind, enabled: true, autopilot_id: "p", has_signing_secret: false,
    })) });
  } });
  const schedule = scheduleTriggerLifecycle(client);
  const webhook = webhookTriggerLifecycle(client);
  const scheduleKey = { autopilotId: "p", id: "schedule" };
  const webhookKey = { autopilotId: "p", id: "webhook" };
  expect((await Effect.runPromise(schedule.lookup(scheduleKey)))?.kind).toBe("schedule");
  expect((await Effect.runPromise(webhook.lookup(webhookKey)))?.kind).toBe("webhook");
  expect(await Effect.runPromise(schedule.lookup(webhookKey))).toBeUndefined();
  expect(await Effect.runPromise(webhook.lookup(scheduleKey))).toBeUndefined();
  await Effect.runPromise(schedule.delete({ output: webhookKey }));
  await Effect.runPromise(webhook.delete({ output: scheduleKey }));
});

test("cron schedules preserve five-field expressions and named zones", () => {
  expect(scheduleCronFields(Cron.parseUnsafe("0 9 * * MON-FRI", "America/Chicago"))).toEqual({
    cronExpression: "0 9 * * 1-5", timezone: "America/Chicago",
  });
  expect(scheduleCronFields(Cron.parseUnsafe("0 9 * * *")).timezone).toBeUndefined();
  expect(() => scheduleCronFields(Cron.parseUnsafe("30 0 9 * * *"))).toThrow("second zero");
});

test("omitting the webhook provider and either general spelling select the same Multica provider", async () => {
  const service = webhookTriggerLifecycle(makeClient({ token: "fixture", fetch: async (_, init) => {
    if (init.method === "GET") return Response.json({ triggers: [] });
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(body.provider).toBe("generic");
    return Response.json({ ...body, id: "t", autopilot_id: "p", enabled: true, has_signing_secret: false });
  } }));
  const instanceId = "one";
  const output = await Effect.runPromise(service.reconcile({ news: { autopilot: "p" }, instanceId }));
  for (const provider of [undefined, "general", "generic"] as const) {
    expect(await Effect.runPromise(service.diff({ output, instanceId, news: { autopilot: "p", provider } }))).toBeUndefined();
  }
});
