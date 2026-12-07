import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { ConfigProvider, Effect, Layer, Redacted } from "effect";
import * as Multica from "../../src/index.ts";

const env = process.env;

/** Live suites run only when `.env.live` supplies a test workspace (`bun run test:live`). */
export const live = Boolean(env.MULTICA_TEST_TOKEN && env.MULTICA_TEST_WORKSPACE_ID);
export const runtimeId = env.MULTICA_TEST_RUNTIME_ID;
export const memberId = env.MULTICA_TEST_MEMBER_ID;

export const makeLive = () =>
  Test.make({
    providers: Multica.providers({
      token: Redacted.make(env.MULTICA_TEST_TOKEN ?? "unset"),
      serverUrl: env.MULTICA_TEST_SERVER_URL || undefined,
      workspace: { id: env.MULTICA_TEST_WORKSPACE_ID ?? "unset" },
    }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv()))),
  });

/** A deterministic name, unique to the test stage. */
export const named = (stage: string, name: string) => `alchemy-${stage}-${name}`;

/** Asserts the read reports the object as missing: a 404, or an empty result. */
export const expectGone = <A>(read: Effect.Effect<A, Multica.MulticaError>) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(read);
    if (result._tag === "Success") expect(result.success).toBeUndefined();
    else expect(result.failure.status).toBe(404);
  });

