import * as Binding from "alchemy/Binding";
import { Effect, Layer, Redacted, Schema as S } from "effect";
import { hostEnvironment } from "./binding.ts";
import { MulticaError } from "./MulticaError.ts";
import type { AutopilotWebhookTrigger } from "./Providers.ts";

export type TriggerAutopilotOptions = {
  /** The trigger's `signingSecret`, when it has one. Requests are signed with `X-Hub-Signature-256`. */
  signingSecret?: Redacted.Redacted<string>;
};

export type TriggerAutopilotRequest = {
  /**
   * Event name that the trigger's `eventFilters` match. Leave it out to send
   * `payload` as the whole body; Multica then reads the event from its `event`,
   * `type` or `action` field.
   */
  event?: string;
  /** JSON object or array given to the autopilot run. */
  payload: Record<string, unknown> | readonly unknown[];
  /** Sent as `Idempotency-Key`. Repeating a key returns the first delivery with status `duplicate`. */
  idempotencyKey?: string;
};

export type TriggerAutopilotResult = {
  /** `ignored` covers a disabled trigger, a paused or archived autopilot, an event outside `eventFilters`, and an exhausted quota. */
  status: "accepted" | "duplicate" | "ignored" | "skipped";
  deliveryId: string;
  runId?: string;
  reason?: string;
};

/**
 * Start an autopilot run from a Worker or Function by posting to an
 * `AutopilotWebhookTrigger`. The trigger's URL carries its own credential, so
 * the host needs no Multica token.
 *
 * ### Starting a run from a Worker
 * **Example:** Hand a failed deploy to an autopilot
 * ```typescript
 * const trigger = yield* Multica.AutopilotWebhookTrigger("Deploys", { autopilot: Investigate });
 *
 * // inside the Worker's init
 * const start = yield* Multica.TriggerAutopilot(trigger);
 *
 * // inside a route
 * const run = yield* start({ event: "deploy.failed", payload: { service, commit }, idempotencyKey: commit });
 * ```
 *
 * Provide {@link TriggerAutopilotHttp} on the Worker or Function effect.
 *
 * @binding
 */
export interface TriggerAutopilot extends Binding.Service<
  TriggerAutopilot,
  "Multica.TriggerAutopilot",
  (trigger: AutopilotWebhookTrigger, options?: TriggerAutopilotOptions) => Effect.Effect<
    (request: TriggerAutopilotRequest) => Effect.Effect<TriggerAutopilotResult, MulticaError>
  >
> {}

export const TriggerAutopilot = Binding.Service<TriggerAutopilot>("Multica.TriggerAutopilot");

const response = S.Struct({
  status: S.Literals(["accepted", "duplicate", "ignored", "skipped"]),
  delivery_id: S.String,
  run_id: S.optional(S.String),
  reason: S.optional(S.String),
  reason_code: S.optional(S.String),
});

const sign = async (secret: string, body: string) => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return "sha256=" + Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const failure = (message: string, extra: { status?: number; body?: unknown } = {}) =>
  new MulticaError({ message: "Multica.TriggerAutopilot: " + message, ...extra });

/** Post one delivery to a webhook trigger URL. */
export const deliverWebhook = (
  url: Redacted.Redacted<string> | string | null | undefined,
  signingSecret: Redacted.Redacted<string> | string | undefined,
  request: TriggerAutopilotRequest,
  send: (input: string, init: RequestInit) => Promise<Response> = globalThis.fetch,
) =>
  Effect.gen(function* () {
    const target = url == null ? "" : typeof url === "string" ? url : Redacted.value(url);
    if (!target) return yield* failure("the trigger has no webhook URL");
    if (typeof request !== "object" || request === null || Array.isArray(request))
      return yield* failure("expected a request object");
    const { event, payload, idempotencyKey } = request;
    if (typeof payload !== "object" || payload === null)
      return yield* failure("payload must be a JSON object or array");
    if (event !== undefined && (typeof event !== "string" || !event))
      return yield* failure("event must be a non-empty string");
    const body = JSON.stringify(event ? { event, eventPayload: payload } : payload);
    const secret = signingSecret === undefined ? "" : typeof signingSecret === "string" ? signingSecret : Redacted.value(signingSecret);
    const result = yield* Effect.tryPromise({
      try: async () => {
        const headers = new Headers({ "Content-Type": "application/json" });
        if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
        if (secret) headers.set("X-Hub-Signature-256", await sign(secret, body));
        const res = await send(target, { method: "POST", headers, body });
        const text = await res.text();
        let data: unknown = text;
        try {
          data = JSON.parse(text);
        } catch {
          /* Non-JSON error page. */
        }
        return { status: res.status, ok: res.ok, data };
      },
      catch: (error) => failure(error instanceof Error ? error.message : "request failed"),
    });
    if (!result.ok) return yield* failure("webhook returned HTTP " + result.status, { status: result.status, body: result.data });
    const decoded = yield* S.decodeUnknownEffect(response)(result.data).pipe(
      Effect.mapError(() => failure("unexpected webhook response", { status: result.status, body: result.data })),
    );
    const reason = decoded.reason ?? decoded.reason_code;
    return {
      status: decoded.status,
      deliveryId: decoded.delivery_id,
      ...(decoded.run_id !== undefined && { runId: decoded.run_id }),
      ...(reason !== undefined && { reason }),
    } satisfies TriggerAutopilotResult;
  });

/**
 * HTTP implementation of {@link TriggerAutopilot}.
 *
 * @layer
 * @provides Multica.TriggerAutopilot
 */
export const TriggerAutopilotHttp = Layer.effect(
  TriggerAutopilot,
  Effect.gen(function* () {
    const env = yield* hostEnvironment("Multica.TriggerAutopilot");
    return Effect.fn(function* (trigger: AutopilotWebhookTrigger, options?: TriggerAutopilotOptions) {
      const url = yield* env.bind<Redacted.Redacted<string> | null | undefined>(trigger, "WEBHOOK_URL", trigger.webhookUrl);
      const secret = options?.signingSecret === undefined
        ? Effect.succeed(undefined)
        : yield* env.bind<Redacted.Redacted<string>>(trigger, "SIGNING_SECRET", options.signingSecret);
      return Effect.fn(`Multica.TriggerAutopilot(${trigger.LogicalId})`)(function* (request: TriggerAutopilotRequest) {
        return yield* deliverWebhook(yield* url, yield* secret, request);
      });
    });
  }),
);
