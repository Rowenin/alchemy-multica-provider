import * as BunCrypto from "@effect/platform-bun/BunCrypto";
import * as BunServices from "@effect/platform-bun/BunServices";
import { AuthProvidersLive } from "alchemy/Auth/Registry";
import { Effect, Layer } from "effect";

/** Services a stack normally supplies, for unit tests that build `providers()` outside one. */
export const platform = Layer.mergeAll(BunServices.layer, BunCrypto.layer, AuthProvidersLive);

export const runWithPlatform = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof platform>>,
) => Effect.runPromise(effect.pipe(Effect.provide(platform)));
