import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { quickActionRecord } from "../../src/Api.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

const listing = S.Struct({ quick_actions: S.Array(quickActionRecord) });

test.provider.skipIf(!live || !runtimeId)("quick action: create for an agent, edit, delete", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const find = (id: string) =>
      client.runAs(listing)(Api.listQuickActions, { include_archived: "true" }).pipe(
        Effect.map(({ quick_actions }) => quick_actions.find((row) => row.id === id)));
    yield* stack.destroy();
    const Reviewer = Multica.Agent("Reviewer", { name: named(stack.stage, "qa-agent"), runtimeId: runtimeId! });
    const declare = (props: Partial<Multica.QuickActionProps>) =>
      Effect.gen(function* () {
        const action = yield* Multica.QuickAction("Review", {
          name: "Review " + stack.stage.slice(-12),
          prompt: "Review the pull request linked in this issue.",
          assignee: Reviewer,
          visibility: "private",
          ...props,
        } as Multica.QuickActionProps);
        return { id: action.id, agentId: (yield* Reviewer).id };
      });

    const first = yield* stack.deploy(declare({ description: "Review the PR" }));
    expect(yield* find(first.id)).toMatchObject({
      assigneeType: "agent", assigneeId: first.agentId, visibility: "private", status: "active",
    });
    expect((yield* find(first.id))?.description).toBe("Review the PR");

    const second = yield* stack.deploy(declare({ prompt: "List blocking problems first." }));
    expect(second.id).toBe(first.id);
    expect(yield* find(first.id)).toMatchObject({ prompt: "List blocking problems first.", status: "active" });

    yield* stack.destroy();
    expect(yield* find(first.id)).toBeUndefined();
  }),
  { timeout: 120_000 },
);
