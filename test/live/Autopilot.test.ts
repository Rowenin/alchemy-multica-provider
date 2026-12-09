import { expect } from "bun:test";
import { Cron, Effect, Redacted, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live || !runtimeId)("autopilot: paused create, triggers, update, delete", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const autopilots = Multica.api(client).autopilots;
    const triggers = (id: string) =>
      client.runAs(S.Unknown)(Api.getAutopilot, { id }).pipe(
        Effect.map((data) => (data as { triggers?: { id: string; cron_expression?: string; kind: string }[] }).triggers ?? []),
      );
    yield* stack.destroy();
    const me = (yield* client.runAs(S.Struct({ id: S.String }))(Api.getMe, {})).id;
    const title = named(stack.stage, "autopilot");
    const declare = (cron: string, withWebhook: boolean) =>
      Effect.gen(function* () {
        const agent = yield* Multica.Agent("Agent", { name: title, runtimeId: runtimeId! });
        const autopilot = yield* Multica.Autopilot("Autopilot", {
          title, executionMode: "create_issue", assignee: agent, status: "paused",
          issueTitleTemplate: "Live test run", ...(withWebhook && { subscribers: [me] }),
        });
        const schedule = yield* Multica.AutopilotScheduleTrigger("Schedule", {
          autopilot, cron: Cron.parseUnsafe(cron, "UTC"),
        });
        const webhook = withWebhook
          ? yield* Multica.AutopilotWebhookTrigger("Webhook", {
              autopilot, provider: "github", signingSecret: Redacted.make("live-test-secret"),
              eventFilters: [{ event: "release", actions: ["published"] }],
            })
          : undefined;
        return { autopilotId: autopilot.id, scheduleId: schedule.id, webhookId: webhook?.id };
      });

    const created = yield* stack.deploy(declare("0 9 * * 1", true));
    expect(yield* autopilots.get(created.autopilotId)).toMatchObject({
      status: "paused", subscribers: [{ userType: "member", userId: me }],
    });
    const first = yield* triggers(created.autopilotId);
    expect(first.find((row) => row.id === created.scheduleId)?.cron_expression).toBe("0 9 * * 1");
    expect(first.some((row) => row.id === created.webhookId && row.kind === "webhook")).toBe(true);

    const updated = yield* stack.deploy(declare("30 10 * * 2", false));
    expect(updated.scheduleId).toBe(created.scheduleId);
    expect((yield* autopilots.get(created.autopilotId)).subscribers).toEqual([]);
    const second = yield* triggers(created.autopilotId);
    expect(second.find((row) => row.id === created.scheduleId)?.cron_expression).toBe("30 10 * * 2");
    expect(second.some((row) => row.id === created.webhookId)).toBe(false);

    yield* stack.destroy();
    expect((yield* autopilots.get(created.autopilotId)).status).toBe("archived");
  }),
  { timeout: 150_000 },
);
