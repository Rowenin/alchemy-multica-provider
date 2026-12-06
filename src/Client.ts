import { Config, Context, Data, Effect, Layer, Option, Redacted, Schema } from "effect";
import { routes } from "./routes.ts";

export const DEFAULT_SERVER_URL = "https://api.multica.ai";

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

export const makeClient = (options: ClientOptions) => {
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
  const send = options.fetch ?? globalThis.fetch;

  const attempt = (method: string, path: string, input: RequestOptions = {}) =>
    Effect.tryPromise({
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
        const workspace = input.workspaceId ?? options.workspaceId;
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
    });

  const retries = options.readRetries ?? 2;
  if (!Number.isSafeInteger(retries) || retries < 0)
    throw new TypeError("readRetries must be a non-negative integer");
  const raw = (method: string, path: string, input?: RequestOptions) =>
    Effect.gen(function* () {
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
    workspaceId: options.workspaceId,
    withWorkspace: (workspaceId: string) => makeClient({ ...options, workspaceId }),
  };
};

export const resolveWorkspace = (client: ReturnType<typeof makeClient>) =>
  Effect.gen(function* () {
    if (client.workspaceId) return client;
    const workspaces = yield* client.callAs(
      Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })),
    )("ListWorkspaces");
    if (workspaces.length !== 1)
      return yield* new MulticaError({
        message:
          "Set MULTICA_WORKSPACE_ID or workspaceId to select a workspace (" +
          workspaces.length +
          " visible)",
      });
    return client.withWorkspace(workspaces[0]!.id);
  });

export class Client extends Context.Service<Client, ReturnType<typeof makeClient>>()(
  "Multica.Client",
) {}

export const clientLayer = (options?: ClientOptions) =>
  Layer.effect(
    Client,
    Effect.gen(function* () {
      const settings = options ?? {
        token: yield* Config.Redacted("MULTICA_TOKEN"),
        serverUrl: yield* Config.String("MULTICA_SERVER_URL").pipe(
          Config.withDefault(DEFAULT_SERVER_URL),
        ),
        workspaceId: Option.getOrUndefined(
          yield* Config.option(Config.String("MULTICA_WORKSPACE_ID")),
        ),
      };
      return yield* Effect.try({
        try: () => makeClient(settings),
        catch: (error) =>
          new MulticaError({
            message: error instanceof Error ? error.message : "Invalid client settings",
          }),
      });
    }),
  );
