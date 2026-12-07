import type { StateService } from "alchemy/State";
import { isActionState } from "alchemy/State";
import { Effect, Schema as S } from "effect";
import { MulticaError } from "./MulticaError.ts";

/** A workspace by UUID, slug or display name. */
export type WorkspaceSelector = string | { id: string } | { slug: string } | { name: string };

/** The workspace a stack deploys into, or a function that picks it for the current stage. */
export type WorkspaceInput =
  | WorkspaceSelector
  | ((stage: string) => WorkspaceSelector | Effect.Effect<WorkspaceSelector, unknown>);

export const workspaceRecord = S.Struct({ id: S.NonEmptyString, name: S.String, slug: S.String });
export type Workspace = typeof workspaceRecord.Type;

const fail = (message: string) => Effect.fail(new MulticaError({ message }));

/**
 * Picks a workspace per stage. `default` applies to every stage without its own
 * entry; without one, an unlisted stage fails.
 *
 * ```typescript
 * Multica.providers({
 *   workspace: Multica.byStage({ prod: { slug: "acme" }, default: { slug: "sandbox" } }),
 * });
 * ```
 */
export const byStage =
  (selectors: Readonly<Record<string, WorkspaceSelector>>) =>
  (stage: string): Effect.Effect<WorkspaceSelector, MulticaError> =>
    Object.hasOwn(selectors, stage)
      ? Effect.succeed(selectors[stage]!)
      : Object.hasOwn(selectors, "default")
        ? Effect.succeed(selectors.default!)
        : fail(`Multica: byStage has no workspace for stage "${stage}" and no default.`);

type Criterion = { key: "id" | "slug" | "name"; value: string };

const criterion = (selector: unknown): Effect.Effect<Criterion, MulticaError> => {
  if (typeof selector === "string")
    return selector.trim() ? Effect.succeed({ key: "id", value: selector.trim() }) : fail("Multica: the workspace ID is empty.");
  if (typeof selector !== "object" || selector === null || Array.isArray(selector))
    return fail("Multica: select a workspace with a UUID, { id }, { slug } or { name }.");
  const keys = Object.keys(selector).filter((key) => (selector as Record<string, unknown>)[key] !== undefined);
  const key = keys[0];
  const value = key === undefined ? undefined : (selector as Record<string, unknown>)[key];
  if (keys.length !== 1 || (key !== "id" && key !== "slug" && key !== "name") || typeof value !== "string" || !value.trim())
    return fail("Multica: select a workspace by exactly one nonempty id, slug or name.");
  return Effect.succeed({ key, value: value.trim() });
};

const describe = ({ key, value }: Criterion) => `${key} "${value}"`;

/** Resolves a selector against the workspaces the token can see. With no selector, the only visible one. */
export const selectWorkspace = Effect.fn(function* (visible: readonly Workspace[], selector: unknown) {
  if (selector === undefined) {
    if (visible.length === 1) return visible[0]!;
    return yield* fail(
      `Multica: the token can see ${visible.length} workspaces. Set \`workspace\` in providers() or MULTICA_WORKSPACE_ID to choose one.`,
    );
  }
  const wanted = yield* criterion(selector);
  const fold = (text: string) => (wanted.key === "id" ? text : text.trim().toLowerCase());
  const matches = visible.filter((workspace) => fold(workspace[wanted.key]) === fold(wanted.value));
  if (matches.length === 1) return matches[0]!;
  return yield* fail(
    matches.length === 0
      ? `Multica: no workspace visible to this token has ${describe(wanted)}.`
      : `Multica: ${matches.length} workspaces have ${describe(wanted)}. Select one by id or slug.`,
  );
});

/** The workspace this stage's existing Multica resources were deployed into, if any. */
export const pinnedWorkspace = Effect.fn(function* (state: StateService, stack: string, stage: string) {
  const fqns = yield* state.list({ stack, stage });
  for (const fqn of fqns) {
    const resource = yield* state.get({ stack, stage, fqn });
    if (!resource || isActionState(resource) || !resource.resourceType.startsWith("Multica.")) continue;
    const workspaceId = (resource.attr as { workspaceId?: unknown } | undefined)?.workspaceId;
    if (typeof workspaceId === "string" && workspaceId) return { workspaceId, fqn };
  }
  return undefined;
});
