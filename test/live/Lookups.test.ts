import { expect } from "bun:test";
import { Effect, Schedule, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, runtimeId } from "./support.ts";

const { test } = makeLive();

const me = S.Struct({ id: S.String, email: S.String });
const catalog = S.Struct({
  id: S.String,
  status: S.String,
  models: S.optional(S.Array(S.Struct({ id: S.String }))),
});

test.provider.skipIf(!live)("workspace member lookup resolves the token's user by email", (stack) =>
  Effect.gen(function* () {
    const user = yield* (yield* Multica.Client).runAs(me)(Api.getMe, {});
    yield* stack.destroy();
    const found = yield* stack.deploy(
      Effect.sync(() => {
        const member = Multica.WorkspaceMember.lookup({ email: user.email });
        return { userId: member.userId, email: member.email };
      }),
    );
    expect(found).toEqual({ userId: user.id, email: user.email });
    yield* stack.destroy();
  }),
  { timeout: 60_000 },
);

test.provider.skipIf(!live || !runtimeId)("runtime and runtime model lookups resolve a daemon's runtime and model", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const params = { runtimeId: runtimeId! };
    const started = yield* client.runAs(catalog)(Api.initiateListModels, params);
    const discovered = started.status === "completed"
      ? started
      : yield* client.runAs(catalog)(Api.getListModelsResult, { ...params, requestId: started.id }).pipe(
          Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (row) => row.status === "completed", times: 30 }),
        );
    const modelId = discovered.models?.[0]?.id;
    expect(modelId).toBeString();

    yield* stack.destroy();
    const found = yield* stack.deploy(
      Effect.sync(() => {
        const runtime = Multica.Runtime.lookup({ id: runtimeId! });
        const model = Multica.RuntimeModel.lookup({ runtime, id: modelId! });
        return { runtimeId: runtime.id, provider: runtime.provider, modelId: model.id, modelRuntime: model.runtimeId };
      }),
    );
    expect(found).toMatchObject({ runtimeId, modelId, modelRuntime: runtimeId });
    yield* stack.destroy();
  }),
  { timeout: 90_000 },
);
