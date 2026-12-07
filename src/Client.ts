import { lazyCredentials } from "alchemy/Auth/Resolve";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { State } from "alchemy/State";
import * as Multica from "@distilled.cloud/multica";
import { Credentials } from "@distilled.cloud/multica/Credentials";
import { HTTP_STATUS_MAP, UnknownMulticaError } from "@distilled.cloud/multica/Errors";
import * as SdkRetry from "@distilled.cloud/multica/Retry";
import { Config, Context, Effect, Exit, Layer, Option, Redacted, Schema, Semaphore } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { readStageRows, stageRecordsOf, type StageRecords } from "./stageRecords.ts";
import { selectWorkspace, workspaceRecord, type Workspace, type WorkspaceInput, type WorkspaceSelector } from "./workspace.ts";
import {
  DEFAULT_SERVER_URL,
  MULTICA_AUTH_PROVIDER_NAME,
  type MulticaResolvedCredentials,
} from "./AuthProvider.ts";

export { DEFAULT_SERVER_URL };
import { routes } from "./routes.ts";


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

type Route = keyof typeof routes;
type Params<Path extends string> = Path extends `${string}{${infer Key}}${infer Rest}`
  ? Key | Params<Rest>
  : never;
type Arguments<R extends Route> = [Params<(typeof routes)[R][1]>] extends [never]
  ? [options?: RequestOptions]
  : [options: RequestOptions & { params: Record<Params<(typeof routes)[R][1]>, string> }];

type Operation<A> = <R extends Route>(operation: R, ...args: Arguments<R>) => Effect.Effect<A, MulticaError>;

/** What a `@distilled.cloud/multica` operation needs from its context. */
export type SdkContext = Credentials | HttpClient.HttpClient;

export interface SdkOptions {
  /** Retry on 429, 502, 503 and 504. Set it only for reads. */
  read?: boolean;
  /** Extra request headers. */
  headers?: Record<string, string>;
}

export interface MulticaClient {
  /**
   * Runs `@distilled.cloud/multica` operations with this client's token, server,
   * workspace and fetch. Pass `{ read: true }` for a read to retry it on 429, 502, 503 and 504.
   */
  sdk<A>(operation: Effect.Effect<A, unknown, SdkContext>, options?: SdkOptions): Effect.Effect<A, MulticaError>;
  /** {@link MulticaClient.sdk}, then validates the response with `schema`. */
  sdkAs<A>(schema: Schema.Decoder<A>): (
    operation: Effect.Effect<unknown, unknown, SdkContext>,
    options?: SdkOptions,
  ) => Effect.Effect<A, MulticaError>;
  raw(method: string, path: string, input?: RequestOptions): Effect.Effect<Response, MulticaError>;
  request(method: string, path: string, input?: RequestOptions): Effect.Effect<unknown, MulticaError>;
  call: Operation<unknown>;
  callAs<A>(schema: Schema.Decoder<A>): Operation<A>;
  callRaw: Operation<Response>;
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

const sdkFetch = (send: Settings["send"]) => (input: RequestInfo | URL, init: RequestInit = {}) =>
  send(new URL(input instanceof Request ? input.url : input), {
    ...init,
    redirect: "manual",
    body: init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init.body,
  });

const statusOf = new Map(Object.entries(HTTP_STATUS_MAP).map(([status, error]) => [error, Number(status)]));

const sdkError = (error: unknown): MulticaError => {
  if (error instanceof MulticaError) return error;
  const fields = (error ?? {}) as { message?: unknown; status?: unknown; body?: unknown; headers?: Record<string, string> };
  const status = typeof fields.status === "number"
    ? fields.status
    : statusOf.get((error as object | null)?.constructor as (typeof HTTP_STATUS_MAP)[keyof typeof HTTP_STATUS_MAP]);
  return new MulticaError({
    message: typeof fields.message === "string" && fields.message
      ? "Multica: " + fields.message
      : error instanceof UnknownMulticaError ? "Multica request failed" : String(error),
    status,
    body: fields.body,
    retryAfter: fields.headers?.["retry-after"],
  });
};

const invalidSettings = (error: unknown) =>
  new MulticaError({
    message: error instanceof Error ? error.message : "Invalid client settings",
  });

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

  const retrying = <A>(read: boolean, effect: Effect.Effect<A, MulticaError>, signal?: AbortSignal) =>
    Effect.gen(function* () {
      const { retries } = yield* resolved;
      for (let retry = 0; ; retry++) {
        const result = yield* Effect.result(effect);
        if (result._tag === "Success") return result.success;
        const error = result.failure;
        if (
          retry >= retries ||
          !read ||
          ![429, 502, 503, 504].includes(error.status ?? 0) ||
          signal?.aborted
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
        if (signal?.aborted)
          return yield* new MulticaError({ message: "Multica request aborted" });
      }
    });

  const raw = (method: string, path: string, input?: RequestOptions) =>
    retrying(["GET", "HEAD"].includes(method.toUpperCase()), attempt(method, path, input), input?.signal);

  const sdk = <A>(operation: Effect.Effect<A, unknown, SdkContext>, options: SdkOptions = {}) =>
    retrying(
      options.read === true,
      Effect.flatMap(resolved, (settings) =>
        operation.pipe(
          Effect.updateService(HttpClient.HttpClient, (http) =>
            options.headers ? HttpClient.mapRequest(http, HttpClientRequest.setHeaders(options.headers)) : http),
          SdkRetry.none,
          Effect.provideService(Credentials, Effect.succeed({
            token: settings.token,
            apiBaseUrl: settings.base.href.replace(/\/$/, ""),
            workspaceId: settings.workspaceId,
          } as Effect.Success<Context.Service.Shape<typeof Credentials>>)),
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, sdkFetch(settings.send) as typeof globalThis.fetch),
          Effect.mapError(sdkError),
        ),
      ),
    );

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

  const operationRequest =
    <A>(
      send: (
        method: string,
        path: string,
        input?: RequestOptions,
      ) => Effect.Effect<A, MulticaError>,
    ) =>
    <R extends Route>(operation: R, ...args: Arguments<R>) => {
      const [method, template] = routes[operation];
      const input = args[0] as (RequestOptions & { params?: Record<string, string> }) | undefined;
      return Effect.suspend(() => {
        let invalid = false;
        const path = template.replace(/\{([^}]+)\}/g, (_, key: string) => {
          const value = input?.params?.[key];
          if (!value || value === "." || value === "..") invalid = true;
          return encodeURIComponent(value ?? "");
        });
        return invalid
          ? Effect.fail(new MulticaError({ message: "Invalid path parameter for " + operation }))
          : send(method, path, input);
      });
    };
  const call = operationRequest(request);
  const callAs = <A>(schema: Schema.Decoder<A>) =>
    operationRequest((method, path, input) =>
      request(method, path, input).pipe(
        Effect.flatMap((data) =>
          Schema.decodeUnknownEffect(schema)(data).pipe(
            Effect.mapError(
              () => new MulticaError({ message: "Unexpected Multica response for " + path }),
            ),
          ),
        ),
      ),
    );
  const sdkAs = <A>(schema: Schema.Decoder<A>) =>
    (operation: Effect.Effect<unknown, unknown, SdkContext>, options?: SdkOptions) =>
      sdk(operation, options).pipe(
        Effect.flatMap((data) =>
          Schema.decodeUnknownEffect(schema)(data).pipe(
            Effect.mapError(() => new MulticaError({ message: "Unexpected Multica response" })),
          ),
        ),
      );
  return {
    sdk,
    sdkAs,
    raw,
    request,
    call,
    callAs,
    callRaw: operationRequest(raw),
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
    const visible = yield* build(Effect.succeed(settings)).sdkAs(workspaces)(Multica.listWorkspaces({}), { read: true });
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
    const visible = yield* client.sdkAs(workspaces)(Multica.listWorkspaces({}), { read: true });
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
