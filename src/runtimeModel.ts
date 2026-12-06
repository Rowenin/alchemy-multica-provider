import { Effect, Schema as S } from "effect";
import { MulticaError, type makeClient } from "./Client.ts";

const catalog = S.Struct({
  id: S.NonEmptyString,
  runtimeId: S.NonEmptyString,
  status: S.Literals(["pending", "running", "completed", "failed", "timeout"]),
  supported: S.Boolean,
  models: S.optional(S.Array(S.Struct({ id: S.NonEmptyString, provider: S.optional(S.String) }))),
  unavailableModels: S.optional(S.Array(S.Struct({ id: S.String, reason: S.optional(S.String) }))),
  error: S.optional(S.String),
}).pipe(S.encodeKeys({ runtimeId: "runtime_id", unavailableModels: "unavailable_models" }));

export interface RuntimeModelSelector {
  runtimeId: string;
  id: string;
  provider?: string;
}

export const lookupRuntimeModel = (
  client: ReturnType<typeof makeClient>,
  { runtimeId, id, provider }: RuntimeModelSelector,
) =>
  Effect.gen(function* () {
    const call = client.callAs(catalog);
    let result = yield* call("InitiateListModels", { params: { runtimeId } });
    const requestId = result.id;
    while (result.status === "pending" || result.status === "running") {
      yield* Effect.sleep("500 millis");
      result = yield* call("GetModelListRequest", { params: { runtimeId, requestId } });
    }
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
    if (matches.length === 1) return { runtimeId, id };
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
