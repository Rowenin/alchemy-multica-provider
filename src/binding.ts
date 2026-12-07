import * as Output from "alchemy/Output";
import { CurrentRuntimeContext, sanitizeKey } from "alchemy/RuntimeContext";
import { Config, Effect, Option } from "effect";
import { DEFAULT_SERVER_URL } from "./AuthProvider.ts";
// Declares globalThis.__ALCHEMY_RUNTIME__. Imported here, not only from globals.d.ts, so
// consumers that typecheck this source through the `bun` condition see it too.
import type {} from "alchemy/Phase";

/**
 * The host's environment, for a binding. `bind` stores a value at plan time
 * (resource attributes stay unresolved until deploy; `Redacted` values become
 * secrets) and returns the accessor that reads it back at runtime.
 */
export const hostEnvironment = (binding: string) =>
  Effect.gen(function* () {
    const host = yield* CurrentRuntimeContext;
    if (!host) return yield* Effect.die(new Error(`${binding} requires a Platform host such as a Worker or Function`));
    return {
      bind: <A>(resource: { readonly FQN: string }, name: string, value: unknown) =>
        Effect.gen(function* () {
          const fqn = Array.from(resource.FQN, (character) => character.codePointAt(0)!.toString(16)).join("_");
          const key = sanitizeKey(`MULTICA_${fqn}_${name}`);
          if (!globalThis.__ALCHEMY_RUNTIME__)
            yield* host.set(key, Output.isOutput(value) ? value : Output.literal(value));
          return host.get<A>(key);
        }),
    };
  });

export const serverUrlSetting = (serverUrl: string | undefined) =>
  serverUrl !== undefined
    ? Effect.succeed(serverUrl)
    : Config.option(Config.String("MULTICA_SERVER_URL")).pipe(
        Effect.map((value) => Option.getOrElse(value, () => DEFAULT_SERVER_URL)),
        Effect.orElseSucceed(() => DEFAULT_SERVER_URL),
      );
