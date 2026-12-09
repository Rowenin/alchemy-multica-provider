import * as Multica from "@distilled.cloud/multica";
import * as Binding from "alchemy/Binding";
import { Effect, Layer, type Redacted } from "effect";
import { quickActionCommentRecord } from "./Api.ts";
import { hostEnvironment, serverUrlSetting } from "./binding.ts";
import { makeClient, MulticaError } from "./Client.ts";
import type { QuickAction } from "./Providers.ts";

export type RunQuickActionOptions = {
  /**
   * Personal access token of a member who may run the action. Multica tokens
   * carry the member's full access, so mint one for this host alone. Read it
   * with `yield* Config.Redacted(…)` and it reaches the host as a secret.
   */
  token: Redacted.Redacted<string>;
  /** Defaults to `MULTICA_SERVER_URL`, then `https://api.multica.ai`. */
  serverUrl?: string;
};

export type RunQuickActionRequest = {
  /** Issue UUID or identifier, such as `ENG-42`. */
  issueId: string;
};

export type QuickActionComment = typeof quickActionCommentRecord.Type;

/**
 * Run a quick action on an issue from a Worker or Function. Multica posts the
 * action's prompt as a comment and, when the action has an assignee, starts
 * that agent or squad on the issue.
 *
 * Multica refuses an action with an assignee on an issue still in triage, an
 * assignee the token's member may not invoke, and an archived action.
 *
 * ### Running a quick action from a Worker
 * **Example:** Ask the reviewer to look at an issue
 * ```typescript
 * const review = yield* Multica.QuickAction("Review", { name: "Review", prompt, assignee: Reviewer });
 *
 * // inside the Worker's init
 * const run = yield* Multica.RunQuickAction(review, { token: yield* Config.Redacted("MULTICA_WORKER_TOKEN") });
 *
 * // inside a route
 * const comment = yield* run({ issueId: "ENG-42" });
 * ```
 *
 * Provide {@link RunQuickActionHttp} on the Worker or Function effect.
 *
 * @binding
 */
export interface RunQuickAction extends Binding.Service<
  RunQuickAction,
  "Multica.RunQuickAction",
  (action: QuickAction, options: RunQuickActionOptions) => Effect.Effect<
    (request: RunQuickActionRequest) => Effect.Effect<QuickActionComment, MulticaError>
  >
> {}

export const RunQuickAction = Binding.Service<RunQuickAction>("Multica.RunQuickAction");

/** Run a quick action with explicit settings. */
export const runQuickAction = (
  settings: {
    token: Redacted.Redacted<string> | string | undefined;
    serverUrl: string | undefined;
    workspaceId: string | undefined;
    quickActionId: string | undefined;
    fetch?: (input: URL, init: RequestInit) => Promise<Response>;
  },
  request: RunQuickActionRequest,
) =>
  Effect.gen(function* () {
    const issueId = typeof request === "object" && request !== null && !Array.isArray(request) ? request.issueId : undefined;
    if (typeof issueId !== "string" || !issueId.trim())
      return yield* new MulticaError({ message: "Multica.RunQuickAction: issueId must be a non-empty string" });
    const { token, serverUrl, workspaceId, quickActionId, fetch } = settings;
    if (!token || !workspaceId || !quickActionId)
      return yield* new MulticaError({ message: "Multica.RunQuickAction: the host is missing its token, workspace or quick action binding" });
    const client = yield* Effect.try({
      try: () => makeClient({ token, serverUrl, workspaceId, fetch }),
      catch: (error) => new MulticaError({ message: "Multica.RunQuickAction: " + (error instanceof Error ? error.message : "invalid settings") }),
    });
    return yield* client.runAs(quickActionCommentRecord)(Multica.runQuickAction, { issueId: issueId.trim(), quickActionId });
  });

/**
 * HTTP implementation of {@link RunQuickAction}.
 *
 * @layer
 * @provides Multica.RunQuickAction
 */
export const RunQuickActionHttp = Layer.effect(
  RunQuickAction,
  Effect.gen(function* () {
    const env = yield* hostEnvironment("Multica.RunQuickAction");
    return Effect.fn(function* (action: QuickAction, options: RunQuickActionOptions) {
      const quickActionId = yield* env.bind<string>(action, "ID", action.id);
      const workspaceId = yield* env.bind<string>(action, "WORKSPACE_ID", action.workspaceId);
      const token = yield* env.bind<Redacted.Redacted<string>>(action, "TOKEN", options.token);
      const serverUrl = yield* env.bind<string>(action, "SERVER_URL", yield* serverUrlSetting(options.serverUrl));
      return Effect.fn(`Multica.RunQuickAction(${action.LogicalId})`)(function* (request: RunQuickActionRequest) {
        return yield* runQuickAction({
          token: yield* token,
          serverUrl: yield* serverUrl,
          workspaceId: yield* workspaceId,
          quickActionId: yield* quickActionId,
        }, request);
      });
    });
  }),
);
