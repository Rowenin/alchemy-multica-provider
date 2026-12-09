import { expect } from "bun:test";
import { Effect, Redacted, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();
const env = process.env;

test.provider.skipIf(!live || !runtimeId)("trigger autopilot: signed delivery to a paused autopilot is ignored", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    const title = named(stack.stage, "binding-autopilot");
    const { url } = yield* stack.deploy(Effect.gen(function* () {
      const agent = yield* Multica.Agent("Agent", { name: title, runtimeId: runtimeId! });
      const autopilot = yield* Multica.Autopilot("Autopilot", {
        title, executionMode: "create_issue", assignee: agent, status: "paused", issueTitleTemplate: "Live binding run",
      });
      const trigger = yield* Multica.AutopilotWebhookTrigger("Webhook", {
        autopilot, signingSecret: Redacted.make("live-binding-secret"),
      });
      return { url: trigger.webhookUrl };
    }));

    const result = yield* Multica.deliverWebhook(url, Redacted.make("live-binding-secret"), {
      event: "deploy.failed", payload: { service: "api" }, idempotencyKey: stack.stage + "-ignored",
    });
    expect(result).toMatchObject({ status: "ignored", reason: "autopilot_paused" });
    const repeat = yield* Multica.deliverWebhook(url, Redacted.make("live-binding-secret"), {
      event: "deploy.failed", payload: { service: "api" }, idempotencyKey: stack.stage + "-ignored",
    });
    expect(repeat).toMatchObject({ status: "duplicate", deliveryId: result.deliveryId });

    const rejected = yield* Effect.flip(Multica.deliverWebhook(url, "wrong-secret", { payload: { service: "api" } }));
    expect(rejected.status).toBe(401);

    yield* stack.destroy();
  }),
  { timeout: 150_000 },
);

test.provider.skipIf(!live)("run quick action: a plain action comments on an issue", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    yield* stack.destroy();
    const prompt = "Live binding check " + stack.stage.slice(-12) + ".";
    const action = yield* stack.deploy(Effect.gen(function* () {
      const created = yield* Multica.QuickAction("Plain", {
        name: "Ping " + stack.stage.slice(-12), prompt, visibility: "private",
      });
      return { id: created.id, workspaceId: created.workspaceId };
    }));
    const issue = yield* client.runAs(S.Struct({ id: S.String, identifier: S.String }))(Api.createIssue, { title: named(stack.stage, "binding-issue") });
    const run = (issueId: string) => Multica.runQuickAction({
      token: Redacted.make(env.MULTICA_TEST_TOKEN!),
      serverUrl: env.MULTICA_TEST_SERVER_URL || undefined,
      workspaceId: action.workspaceId,
      quickActionId: action.id,
    }, { issueId });

    yield* Effect.gen(function* () {
      const result = yield* run(issue.identifier);
      expect(result).toMatchObject({ issueId: issue.id });
      expect(result.content).toContain(prompt);
      expect((yield* Effect.flip(run("00000000-0000-0000-0000-000000000000"))).status).toBe(404);
    }).pipe(Effect.ensuring(client.run(Api.deleteIssue, { id: issue.id }).pipe(Effect.ignore)));
    yield* stack.destroy();
  }),
  { timeout: 120_000 },
);
