import { lazyCredentials } from "alchemy/Auth/Resolve";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { State } from "alchemy/State";
import * as Multica from "@distilled.cloud/multica";
import { Config, Context, Duration, Effect, Exit, Layer, Option, Redacted, Schema, Semaphore } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { readStageRows, stageRecordsOf, type StageRecords } from "./stageRecords.ts";
import { selectWorkspace, workspaceRecord, type Workspace, type WorkspaceInput, type WorkspaceSelector } from "./workspace.ts";
import {
  DEFAULT_SERVER_URL,
  MULTICA_AUTH_PROVIDER_NAME,
  type MulticaResolvedCredentials,
} from "./AuthProvider.ts";

export { DEFAULT_SERVER_URL };


/** Settings for a client built directly with {@link makeClient}. */
export interface MakeClientOptions {
  token: Redacted.Redacted<string> | string;
  serverUrl?: string;
  workspaceId?: string;
  /** Number of retries for transient GET and HEAD failures. Defaults to two. */
  readRetries?: number;
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
}

/**
 * Options for `providers()` and `clientLayer()`. Every field is optional; one left
 * out falls back to `MULTICA_TOKEN`, `MULTICA_SERVER_URL` and `MULTICA_WORKSPACE_ID`,
 * then the Alchemy profile.
 */
export interface ClientOptions {
  /** Defaults to `MULTICA_TOKEN`, then the profile. */
  token?: Redacted.Redacted<string> | string | Config.Config<Redacted.Redacted<string>>;
  /** Defaults to `MULTICA_SERVER_URL`, then the profile, then `https://api.multica.ai`. */
  serverUrl?: string | Config.Config<string>;
  /**
   * The workspace this stack deploys into: a UUID, `{ id }`, `{ slug }` or `{ name }`,
   * or a function of the stage such as {@link byStage}. It must agree with
   * `MULTICA_WORKSPACE_ID` when that is set.
   */
  workspace?: WorkspaceInput;
  /** @deprecated Use `workspace: { id }`. */
  workspaceId?: string;
  /** Number of retries for transient GET and HEAD failures. Defaults to two. */
  readRetries?: number;
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
}

/** Options for `providers()`. */
export type MulticaProviderOptions = ClientOptions;

import { MulticaError } from "./MulticaError.ts";

export { MulticaError };

type Scalar = string | number | boolean;
export interface RequestOptions {
  query?: Record<string, Scalar | readonly Scalar[] | undefined>;
  headers?: HeadersInit;
  workspaceId?: string;
  json?: unknown;
  body?: BodyInit;
  signal?: AbortSignal;
}

/** A distilled Multica operation, such as `Multica.listWorkspaces`. */
export type Operation<I, O> = (input: I) => Effect.Effect<O, unknown, Multica.MulticaOpContext>;

export interface MulticaClient {
  raw(method: string, path: string, input?: RequestOptions): Effect.Effect<Response, MulticaError>;
  request(method: string, path: string, input?: RequestOptions): Effect.Effect<unknown, MulticaError>;
  /** Runs a `@distilled.cloud/multica` operation with this client's credentials and workspace. */
  run<I, O>(operation: Operation<I, O>, input: I): Effect.Effect<O, MulticaError>;
  /** As {@link run}, then decodes the response with `schema`. */
  runAs<A>(schema: Schema.Decoder<A>): <I, O>(operation: Operation<I, O>, input: I) => Effect.Effect<A, MulticaError>;
  /** The workspace given at construction, if any. */
  workspaceId: string | undefined;
  /** The selected workspace, resolved on first use. */
  workspace: Effect.Effect<string, MulticaError>;
  withWorkspace(workspaceId: string): MulticaClient;
  /** The stage's deployment records, when the client was built inside a stack. */
  stage?: StageRecords;
}

interface Settings {
  base: URL;
  token: Redacted.Redacted<string>;
  workspaceId?: string;
  send: NonNullable<MakeClientOptions["fetch"]>;
  retries: number;
}

const settingsOf = (options: MakeClientOptions): Settings => {
  const base = new URL(options.serverUrl ?? DEFAULT_SERVER_URL);
  if (
    !["https:", "http:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new TypeError("Expected an HTTP(S) server URL with an optional path prefix");
  }
  const token = typeof options.token === "string" ? Redacted.make(options.token) : options.token;
  if (!Redacted.value(token).trim()) throw new TypeError("A Multica API token is required");
  const retries = options.readRetries ?? 2;
  if (!Number.isSafeInteger(retries) || retries < 0)
    throw new TypeError("readRetries must be a non-negative integer");
  return {
    base,
    token,
    workspaceId: options.workspaceId,
    send: options.fetch ?? globalThis.fetch,
    retries,
  };
};

const invalidSettings = (error: unknown) =>
  new MulticaError({
    message: error instanceof Error ? error.message : "Invalid client settings",
  });

/** Distilled wraps sensitive response fields in `Redacted`; our record schemas read them as plain JSON. */
export const revealed = (data: unknown): unknown =>
  Redacted.isRedacted(data) ? Redacted.value(data)
    : Array.isArray(data) ? data.map(revealed)
    : data && typeof data === "object" ? Object.fromEntries(Object.entries(data).map(([key, value]) => [key, revealed(value)]))
    : data;

const retryable = [429, 502, 503, 504];

/** Milliseconds to wait before retry number `retry`, or undefined when the caller should see the error. */
const retryDelay = (retryAfter: string | null | undefined, retry: number) => {
  const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter ?? "") - Date.now();
  if (delay > 30_000) return undefined;
  return Number.isFinite(delay) ? Math.max(0, delay) : Math.min(250 * 2 ** retry, 30_000);
};

const pause = (ms: number, signal: AbortSignal | null | undefined) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });

/** The fetch distilled sends through: adds the server's path prefix and retries throttled reads. */
const transport = ({ base, send, retries }: Settings): typeof globalThis.fetch => {
  const prefix = base.pathname.replace(/\/$/, "");
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const url = new URL(prefix + target.pathname + target.search, base.origin);
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init.body;
    for (let retry = 0; ; retry++) {
      const response = await send(url, { ...init, body });
      const delay = retry < retries && ["GET", "HEAD"].includes(method) && retryable.includes(response.status) && !init.signal?.aborted
        ? retryDelay(response.headers.get("retry-after"), retry)
        : undefined;
      if (delay === undefined) return response;
      await response.body?.cancel();
      await pause(delay, init.signal);
    }
  }) as typeof globalThis.fetch;
};

const statuses = new Map<string, number>(
  Object.entries(Multica.HTTP_STATUS_MAP).filter(([status]) => status !== "408").map(([status, error]) => [new error({ message: "" })._tag, Number(status)]),
);

const fromDistilled = (error: unknown): MulticaError => {
  if (error instanceof MulticaError) return error;
  const fields = (error && typeof error === "object" ? error : {}) as {
    _tag?: string; message?: string; status?: number; body?: unknown; retryAfter?: Duration.Duration;
  };
  const status = fields.status ?? (fields._tag ? statuses.get(fields._tag) : undefined);
  const detail = fields.message || fields._tag || "Multica request failed";
  return new MulticaError({
    message: status === undefined ? detail : `Multica returned HTTP ${status}: ${detail}`,
    status,
    body: fields.body,
    retryAfter: fields.retryAfter === undefined ? undefined : String(Duration.toSeconds(fields.retryAfter)),
  });
};

export const makeClient = (options: MakeClientOptions): MulticaClient =>
  build(Effect.succeed(settingsOf(options)), options.workspaceId);

function build(resolved: Effect.Effect<Settings, MulticaError>, workspaceId?: string, stage?: StageRecords): MulticaClient {
  const attempt = (method: string, path: string, input: RequestOptions = {}) =>
    Effect.flatMap(resolved, ({ base, token, send, workspaceId }) => Effect.tryPromise({
      try: async (signal) => {
        if (!path.startsWith("/") || path.startsWith("//"))
          throw new TypeError("Expected an API path starting with /");
        const url = new URL(base.href.replace(/\/$/, "") + path);
        if (
          url.origin !== base.origin ||
          !url.pathname.startsWith(base.pathname.replace(/\/$/, "") + "/") ||
          /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path.split(/[?#]/, 1)[0]!)
        ) {
          throw new TypeError("API paths must stay under the configured server URL");
        }
        for (const [key, value] of Object.entries(input.query ?? {})) {
          if (value === undefined) continue;
          for (const item of Array.isArray(value) ? value : [value])
            url.searchParams.append(key, String(item));
        }
        const headers = new Headers(input.headers);
        headers.set("Authorization", "Bearer " + Redacted.value(token));
        const workspace = input.workspaceId ?? workspaceId;
        if (workspace) headers.set("X-Workspace-ID", workspace);
        let body = input.body;
        if (input.json !== undefined) {
          if (body !== undefined) throw new TypeError("Supply either json or body");
          headers.set("Content-Type", "application/json");
          body = JSON.stringify(input.json);
        }
        const requestSignal = input.signal ? AbortSignal.any([input.signal, signal]) : signal;
        let target = url;
        let requestHeaders = headers;
        let response = await send(target, {
          method,
          headers: requestHeaders,
          body,
          redirect: "manual",
          signal: requestSignal,
        });
        // Attachment routes redirect to signed storage URLs. Only the Multica
        // API receives caller headers, including bearer and workspace credentials.
        for (
          let hops = 0;
          ["GET", "HEAD"].includes(method.toUpperCase()) &&
          [301, 302, 303, 307, 308].includes(response.status);
          hops++
        ) {
          const location = response.headers.get("Location");
          if (!location || hops >= 10) break;
          await response.body?.cancel();
          target = new URL(location, target);
          if (!["http:", "https:"].includes(target.protocol) || target.username || target.password)
            throw new TypeError("Invalid redirect target");
          if (
            target.origin !== base.origin ||
            !target.pathname.startsWith(base.pathname.replace(/\/$/, "") + "/")
          )
            requestHeaders = new Headers();
          response = await send(target, {
            method,
            headers: requestHeaders,
            redirect: "manual",
            credentials: "omit",
            signal: requestSignal,
          });
        }
        if (!response.ok) {
          const text = await response.text();
          let detail: unknown = text;
          try {
            detail = JSON.parse(text);
          } catch {
            /* Non-JSON error page. */
          }
          throw new MulticaError({
            message: method + " " + url.pathname + " returned HTTP " + response.status,
            status: response.status,
            body: detail,
            retryAfter: response.headers.get("retry-after") ?? undefined,
          });
        }
        return response;
      },
      catch: (error) =>
        error instanceof MulticaError
          ? error
          : new MulticaError({
              message: error instanceof Error ? error.message : "Multica request failed",
            }),
    }));

  const raw = (method: string, path: string, input?: RequestOptions) =>
    Effect.gen(function* () {
      const { retries } = yield* resolved;
      for (let retry = 0; ; retry++) {
        const result = yield* Effect.result(attempt(method, path, input));
        if (result._tag === "Success") return result.success;
        const error = result.failure;
        if (
          retry >= retries ||
          !["GET", "HEAD"].includes(method.toUpperCase()) ||
          ![429, 502, 503, 504].includes(error.status ?? 0) ||
          input?.signal?.aborted
        )
          return yield* error;
        const after = error.retryAfter;
        const delay =
          after && /^\d+$/.test(after)
            ? Number(after) * 1000
            : Date.parse(after ?? "") - Date.now();
        // Long server-requested delays belong to the caller's retry policy.
        if (delay > 30_000) return yield* error;
        yield* Effect.sleep(
          Number.isFinite(delay) ? Math.max(0, delay) : Math.min(250 * 2 ** retry, 30_000),
        );
        if (input?.signal?.aborted)
          return yield* new MulticaError({ message: "Multica request aborted" });
      }
    });

  const request = (method: string, path: string, options?: RequestOptions) =>
    raw(method, path, options).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({
          try: async (): Promise<unknown> => {
            const text = await response.text();
            return text === "" ? undefined : JSON.parse(text);
          },
          catch: () =>
            new MulticaError({
              status: response.status,
              message: "Could not read Multica JSON response",
            }),
        }),
      ),
    );

  const run = <I, O>(operation: Operation<I, O>, input: I) =>
    Effect.flatMap(resolved, (settings) =>
      Effect.flatMap(
        Multica.check({ token: settings.token, apiBaseUrl: settings.base.origin, workspaceId: settings.workspaceId }),
        (credentials) =>
          operation(input).pipe(
            Multica.Retry.none,
            Effect.provide(FetchHttpClient.layer),
            Effect.provideService(FetchHttpClient.Fetch, transport(settings)),
            Effect.provideService(Multica.Credentials, Effect.succeed(credentials)),
          ),
      ).pipe(Effect.mapError(fromDistilled)),
    );
  const runAs = <A>(schema: Schema.Decoder<A>) => <I, O>(operation: Operation<I, O>, input: I) =>
    run(operation, input).pipe(
      Effect.flatMap((data) =>
        Schema.decodeUnknownEffect(schema)(revealed(data)).pipe(
          Effect.mapError(() => new MulticaError({ message: "Unexpected Multica response", body: data })),
        ),
      ),
    );
  return {
    raw,
    request,
    run,
    runAs,
    workspaceId,
    workspace: Effect.flatMap(resolved, (settings) =>
      settings.workspaceId
        ? Effect.succeed(settings.workspaceId)
        : Effect.fail(new MulticaError({ message: "No Multica workspace is selected." })),
    ),
    withWorkspace: (id: string): MulticaClient =>
      build(Effect.map(resolved, (settings) => ({ ...settings, workspaceId: id })), id, stage),
    stage,
  };
}


const workspaces = Schema.Array(workspaceRecord);

/** Where the client connects, and the checks the selected workspace must pass. */
export interface ClientTarget {
  options: MakeClientOptions;
  selector?: unknown;
  verify?: (workspace: Workspace) => Effect.Effect<void, MulticaError>;
}

/**
 * A client that resolves its settings and workspace on first use. Building it
 * makes no request.
 */
export const deferredClient = (target: Effect.Effect<ClientTarget, MulticaError>, stage?: StageRecords) => {
  let cached: Settings | undefined;
  const resolve = Effect.gen(function* () {
    const { options, selector, verify } = yield* target;
    const settings = yield* Effect.try({ try: () => settingsOf(options), catch: invalidSettings });
    const visible = yield* build(Effect.succeed(settings)).runAs(workspaces)(Multica.listWorkspaces, {});
    const workspace = yield* selectWorkspace(visible, selector);
    if (verify) yield* verify(workspace);
    return { ...settings, workspaceId: workspace.id };
  });
  // Concurrent first uses share one resolution, so the workspace is listed,
  // verified and logged once. A failure is not cached, so a later use retries.
  const lock = Semaphore.makeUnsafe(1);
  const once = lock.withPermit(
    Effect.suspend(() =>
      cached ? Effect.succeed(cached) : Effect.tap(resolve, (settings) => Effect.sync(() => { cached = settings; })),
    ),
  );
  return build(Effect.suspend(() => (cached ? Effect.succeed(cached) : once)), undefined, stage);
};

/** Selects the client's only visible workspace when it has none. */
export const resolveWorkspace = (client: MulticaClient) =>
  Effect.gen(function* () {
    if (client.workspaceId) return client;
    const visible = yield* client.runAs(workspaces)(Multica.listWorkspaces, {});
    return client.withWorkspace((yield* selectWorkspace(visible, undefined)).id);
  });

export class Client extends Context.Service<Client, MulticaClient>()(
  "Multica.Client",
) {}

const fromConfig = <A>(value: A | Config.Config<A>) =>
  Config.isConfig(value)
    ? Effect.mapError(value as Config.Config<A>, (error) => new MulticaError({ message: "Multica: could not read config: " + error.message }))
    : Effect.succeed(value as A);

const label = (workspace: Workspace) => `workspace "${workspace.name}" (${workspace.slug})`;

/**
 * The Multica client service. Each option left out of `options` falls back to
 * `MULTICA_TOKEN`, `MULTICA_SERVER_URL` and `MULTICA_WORKSPACE_ID` in the
 * environment or `.env`, then the selected Alchemy profile
 * (`alchemy profile edit --add Multica`). Inside a stack, the selected workspace
 * is logged and must match the one the stage's resources were deployed into.
 * Building the layer makes no request.
 */
export const clientLayer = (options: ClientOptions = {}) =>
  Layer.effect(
    Client,
    Effect.gen(function* () {
      const stack = Option.getOrUndefined(yield* Effect.serviceOption(Stack));
      const stage = Option.getOrUndefined(yield* Effect.serviceOption(Stage)) ?? stack?.stage;
      const state = Option.getOrUndefined(yield* Effect.serviceOption(State));
      const environmentWorkspace = yield* Config.option(Config.String("MULTICA_WORKSPACE_ID")).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      // Read once, now, before Apply writes this run's rows. A failure surfaces on first use.
      const rows = state && stack
        ? yield* Effect.exit(Effect.flatMap(state, (service) => readStageRows(service, stack.name, stack.stage)))
        : Exit.succeed([]);
      const stageRecords = stageRecordsOf(rows);
      const credentials = yield* lazyCredentials<MulticaResolvedCredentials, MulticaError>()(
        MULTICA_AUTH_PROVIDER_NAME,
        (resolved) => resolved,
      );
      const chosen = Effect.gen(function* () {
        const input = options.workspace ?? (options.workspaceId === undefined ? undefined : { id: options.workspaceId });
        if (typeof input !== "function") return input;
        if (stage === undefined)
          return yield* new MulticaError({ message: "Multica: a workspace function needs a stage; run it inside a stack." });
        const picked = input(stage);
        return Effect.isEffect(picked)
          ? yield* (picked as Effect.Effect<WorkspaceSelector, unknown>).pipe(
              Effect.mapError((error) =>
                error instanceof MulticaError
                  ? error
                  : new MulticaError({ message: "Multica: the workspace function failed", body: error }),
              ),
            )
          : picked;
      });
      const verify = (fromCode: boolean) => (workspace: Workspace) =>
        Effect.gen(function* () {
          const target = (stage === undefined ? "Multica: " : `Multica: stage ${stage} → `) + label(workspace);
          if (fromCode && environmentWorkspace !== undefined && environmentWorkspace !== workspace.id)
            return yield* new MulticaError({
              message: `${target} is set in code, but MULTICA_WORKSPACE_ID is ${environmentWorkspace}. Unset MULTICA_WORKSPACE_ID or make it select the same workspace.`,
            });
          const pinned = yield* stageRecords.pinnedWorkspace;
          if (pinned && pinned.workspaceId !== workspace.id)
            return yield* new MulticaError({
              message: `${target} (${workspace.id}), but this stage's resources, such as ${pinned.fqn}, are in workspace ${pinned.workspaceId}. Select that workspace again, or destroy the stage before moving it.`,
            });
          yield* Effect.logInfo(target);
        });
      return deferredClient(
        Effect.gen(function* () {
          const token = options.token === undefined ? undefined : yield* fromConfig(options.token);
          const base = token === undefined ? yield* credentials : yield* credentials.pipe(Effect.orElseSucceed(() => undefined));
          const serverUrl = options.serverUrl === undefined ? base?.serverUrl : yield* fromConfig(options.serverUrl);
          const fromCode = yield* chosen;
          const fallback = base?.workspaceId === undefined ? undefined : { id: base.workspaceId };
          return {
            options: {
              token: token ?? base!.token,
              serverUrl,
              readRetries: options.readRetries,
              fetch: options.fetch,
            },
            selector: fromCode ?? fallback,
            verify: verify(fromCode !== undefined),
          };
        }),
        stageRecords,
      );
    }),
  );
