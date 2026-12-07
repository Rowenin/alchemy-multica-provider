import * as Multica from "@distilled.cloud/multica";
import { Effect, Schedule, Schema as S } from "effect";
import { MulticaError, type MulticaClient } from "./Client.ts";

const modelRecord = S.Struct({
  id: S.NonEmptyString, provider: S.optional(S.String), label: S.optional(S.String), default: S.optional(S.Boolean),
  thinking: S.optional(S.Struct({
    supportedLevels: S.Array(S.Struct({ value: S.String, label: S.String, description: S.optional(S.String) })),
    defaultLevel: S.optional(S.String),
  }).pipe(S.encodeKeys({ supportedLevels: "supported_levels", defaultLevel: "default_level" }))),
  serviceTiers: S.optional(S.Array(S.Struct({ id: S.String, name: S.String, description: S.optional(S.String) }))),
  supportsExplicitStandardServiceTier: S.optional(S.Boolean),
}).pipe(S.encodeKeys({ serviceTiers: "service_tiers", supportsExplicitStandardServiceTier: "supports_explicit_standard_service_tier" }));
export type RuntimeModelAttributes = typeof modelRecord.Type & { runtimeId: string };

const catalog = S.Struct({
  id: S.NonEmptyString,
  runtimeId: S.NonEmptyString,
  status: S.Literals(["pending", "running", "completed", "failed", "timeout"]),
  supported: S.Boolean,
  models: S.optional(S.Array(modelRecord)),
  unavailableModels: S.optional(S.Array(S.Struct({ id: S.String, reason: S.optional(S.String) }))),
  error: S.optional(S.String),
}).pipe(S.encodeKeys({ runtimeId: "runtime_id", unavailableModels: "unavailable_models" }));

export interface RuntimeModelSelector {
  runtimeId: string;
  id: string;
  provider?: string;
}

export const lookupRuntimeModel = (
  client: MulticaClient,
  { runtimeId, id, provider }: RuntimeModelSelector,
) =>
  Effect.gen(function* () {
    const call = client.sdkAs(catalog);
    const started = yield* call(Multica.initiateListModels({ runtimeId }));
    const requestId = started.id;
    const settled = (status: string) => status !== "pending" && status !== "running";
    const result = settled(started.status)
      ? started
      : yield* call(Multica.getListModelsResult({ runtimeId, requestId }), { read: true }).pipe(
          Effect.delay("500 millis"),
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (poll) => settled(poll.status),
            times: 90,
          }),
        );
    if (result.runtimeId !== runtimeId || result.id !== requestId)
      return yield* new MulticaError({
        message: "Multica returned a catalog for a different runtime or request.",
      });
    if (result.status !== "completed")
      return yield* new MulticaError({
        message:
          "Model discovery for " +
          runtimeId +
          " " +
          result.status +
          (result.error ? ": " + result.error : ""),
      });
    if (!result.supported)
      return yield* new MulticaError({
        message: "Runtime " + runtimeId + " does not advertise model selection.",
      });
    const matches =
      result.models?.filter(
        (m) => m.id === id && (provider === undefined || m.provider === provider),
      ) ?? [];
    if (matches.length > 1)
      return yield* new MulticaError({
        message: "Ambiguous model " + id + " on " + runtimeId + ". Specify its catalog provider.",
      });
    if (matches.length === 1) return { runtimeId, ...matches[0]! };
    const unavailable = result.unavailableModels?.find((m) => m.id === id);
    return yield* new MulticaError({
      message: unavailable
        ? "Model " +
          id +
          " is unavailable on " +
          runtimeId +
          (unavailable.reason ? ": " + unavailable.reason : "")
        : "Runtime " +
          runtimeId +
          " does not advertise model " +
          id +
          (provider ? " for provider " + provider : ""),
    });
  }).pipe(
    Effect.timeout("60 seconds"),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(
        new MulticaError({
          message: "Timed out verifying model " + id + " on runtime " + runtimeId,
        }),
      ),
    ),
  );
