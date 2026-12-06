import { lazyCredentials } from "alchemy/Auth/Resolve";
import { Context, Data, Effect, Layer, Redacted, Schema } from "effect";
import {
  DEFAULT_SERVER_URL,
  MULTICA_AUTH_PROVIDER_NAME,
  type MulticaResolvedCredentials,
} from "./AuthProvider.ts";

export { DEFAULT_SERVER_URL };
import { routes } from "./routes.ts";


export interface ClientOptions {
  token: Redacted.Redacted<string> | string;
  serverUrl?: string;
  workspaceId?: string;
  /** Number of retries for transient GET and HEAD failures. Defaults to two. */
  readRetries?: number;
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
}

export class MulticaError extends Data.TaggedError("MulticaError")<{
  message: string;
  status?: number;
  retryAfter?: string;
  body?: unknown;
}> {}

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

export interface MulticaClient {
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
}

interface Settings {
  base: URL;
  token: Redacted.Redacted<string>;
  workspaceId?: string;
  send: NonNullable<ClientOptions["fetch"]>;
  retries: number;
}

const settingsOf = (options: ClientOptions): Settings => {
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

export const makeClient = (options: ClientOptions): MulticaClient =>
  build(Effect.succeed(settingsOf(options)), options.workspaceId);

function build(resolved: Effect.Effect<Settings, MulticaError>, workspaceId?: string): MulticaClient {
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
  return {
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
      build(Effect.map(resolved, (settings) => ({ ...settings, workspaceId: id })), id),
  };
}


const workspaces = Schema.Array(Schema.Struct({ id: Schema.NonEmptyString }));
const pickWorkspace = (visible: readonly { id: string }[]) =>
  visible.length === 1
    ? Effect.succeed(visible[0]!.id)
    : Effect.fail(
        new MulticaError({
          message:
            "Set MULTICA_WORKSPACE_ID or workspaceId to select a workspace (" +
            visible.length +
            " visible)",
        }),
      );

/**
 * A client that resolves its settings on first use and selects the only visible
 * workspace when none is configured. Building it makes no request.
 */
export const deferredClient = (options: Effect.Effect<ClientOptions, MulticaError>) => {
  let cached: Settings | undefined;
  const resolve = Effect.gen(function* () {
    const settings = yield* Effect.flatMap(options, (value) =>
      Effect.try({ try: () => settingsOf(value), catch: invalidSettings }),
    );
    if (settings.workspaceId) return settings;
    const visible = yield* build(Effect.succeed(settings)).callAs(workspaces)("ListWorkspaces");
    return { ...settings, workspaceId: yield* pickWorkspace(visible) };
  });
  return build(
    Effect.suspend(() =>
      cached ? Effect.succeed(cached) : Effect.tap(resolve, (settings) => Effect.sync(() => { cached = settings; })),
    ),
  );
};

export const resolveWorkspace = (client: MulticaClient) =>
  Effect.gen(function* () {
    if (client.workspaceId) return client;
    const visible = yield* client.callAs(workspaces)("ListWorkspaces");
    return client.withWorkspace(yield* pickWorkspace(visible));
  });

export class Client extends Context.Service<Client, MulticaClient>()(
  "Multica.Client",
) {}

/**
 * The Multica client service. Credentials come from, in order: `options`;
 * `MULTICA_TOKEN`, `MULTICA_SERVER_URL`, and `MULTICA_WORKSPACE_ID` in the
 * environment or `.env`; then the selected Alchemy profile
 * (`alchemy profile edit --add Multica`). Building the layer makes no request.
 */
export const clientLayer = (options?: ClientOptions) =>
  Layer.effect(
    Client,
    options
      ? Effect.succeed(deferredClient(Effect.succeed(options)))
      : lazyCredentials<MulticaResolvedCredentials, MulticaError>()(
          MULTICA_AUTH_PROVIDER_NAME,
          (credentials): ClientOptions => credentials,
        ).pipe(Effect.map(deferredClient)),
  );
