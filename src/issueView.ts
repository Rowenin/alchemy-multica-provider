import * as Multica from "@distilled.cloud/multica";
import { isDeepStrictEqual } from "node:util";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { records } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import type { IssueView, Project } from "./Providers.ts";
import { id } from "./relationships.ts";

import { issueViewQuery, type IssueViewQuery } from "./issueViewQuery.ts";

type Client = MulticaClient;
type View = typeof records.issueView.Type;
type Preference = typeof records.issueViewPreference.Type;
type ProjectScope = {
  /** Where the view appears. Changing it replaces the resource. */
  scope: "project";
  /** The project: a `Project` resource or project ID. Changing it replaces the resource. */
  project: Project | string;
};
type SharedScope = {
  /**
   * Where the view appears. Changing it replaces the resource.
   * @default "workspace"
   */
  scope?: "workspace";
  project?: never;
} | ProjectScope;
type ViewScope = (SharedScope & {
  /**
   * Which issues the tab covers.
   * @default "all"
   */
  variant?: "all" | "members" | "agents";
  /**
   * `private` shows the view to you only. `workspace` shares it.
   * @default "private"
   */
  visibility?: "private" | "workspace";
})
  | {
      /** Where the view appears. Changing it replaces the resource. */
      scope: "my";
      project?: never;
      /** Which of your issues the view covers. */
      variant: "assigned" | "created" | "involved" | "any";
      /** "My issues" views are always private. */
      visibility?: "private";
    };

export type IssueViewProps = ViewScope & {
  /** View name. Names need not be unique. */
  name: string;
  /** Saved filter, grouping, and sort. */
  query?: IssueViewQuery;
  /** Client display settings. Alchemy stores its instance marker in this document. */
  display?: Record<string, unknown> & { viewMode?: "board" | "list" | "table" | "gantt" | "swimlane" };
};

type ViewBarItem = IssueView | string;

type ViewBarSettings = {
  /** Tab order: `IssueView` resources or raw item keys. */
  order?: ViewBarItem[];
  /** Tabs to hide: `IssueView` resources or raw item keys. */
  hidden?: ViewBarItem[];
};

export type IssueViewPreferenceProps = (SharedScope | {
  /** Which view bar this preference configures. Changing it replaces the resource. */
  scope: "my" | "sidebar" | "sidebar_projects" | "projects_page";
  project?: never;
}) & ViewBarSettings & {
  /** The whole preference document. `order` and `hidden` take precedence over the same keys here. */
  prefs?: Record<string, unknown> & ViewBarSettings;
};

// alchemy-provider skill step 4: an identity input that is still unresolved replaces, as in AWS DefaultSecurityGroup.
const scopeMoved = (news: Input<IssueViewProps | IssueViewPreferenceProps>, scopeType: string, scopeId?: string | null) => {
  const scope = "scope" in news ? news.scope : undefined;
  if ((scope ?? "workspace") !== scopeType) return true;
  if (scope !== "project") return false;
  if (!("project" in news) || news.project === undefined || !isResolved(news.project)) return true;
  return id(news.project) !== scopeId;
};

const target = (props: IssueViewProps | IssueViewPreferenceProps) => ({
  scope_type: props.scope ?? "workspace", scope_id: props.scope === "project" ? id(props.project) : undefined,
});

// Names are not unique. The client-owned display document can carry ownership
// across a lost create response without changing which issues the query returns.
const marker = "alchemy:instance";
const fields = (props: IssueViewProps, instanceId: string) => ({
  name: props.name, scope_variant: props.variant ?? "all", visibility: props.visibility ?? "private",
  definition_version: 1, query: issueViewQuery(props.query), display: { ...props.display, [marker]: instanceId },
});

export function issueViewLifecycle(client: Client) {
  const list = () => client.sdkAs(S.Array(records.issueView))(Multica.listIssueViews({ scope_type: "all" }), { read: true });
  const lookup = ({ id }: { id: string }) => client.sdkAs(records.issueView)(Multica.getIssueView({ id }), { read: true }).pipe(
    Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
  );
  const recover = (instanceId: string) => list().pipe(Effect.flatMap((rows) => {
    const owned = rows.filter((row) => row.display[marker] === instanceId);
    return owned.length > 1 ? Effect.fail(new MulticaError({ message: "Multiple issue views have the same Alchemy instance marker" }))
      : Effect.succeed(owned[0] as View | undefined);
  }));
  const read = ({ output, instanceId }: { output?: View; instanceId: string }) => output ? lookup(output) : recover(instanceId);
  const moved = (row: View, props: IssueViewProps) => {
    const scope = target(props);
    return row.scopeType !== scope.scope_type || (row.scopeId ?? undefined) !== scope.scope_id;
  };
  const changed = (row: View, props: IssueViewProps, instanceId: string) => {
    const desired = fields(props, instanceId);
    return row.name !== desired.name || row.visibility !== desired.visibility || (row.scopeVariant ?? "all") !== desired.scope_variant ||
      !isDeepStrictEqual(row.query, desired.query) || !isDeepStrictEqual(row.display, desired.display);
  };
  return {
    stables: ["id"] as "id"[],
    // alchemy unsafe nuke: only views this stage's records hold.
    list: Effect.fn(function* () {
      const recorded = client.stage ? yield* client.stage.recorded("Multica.IssueView") : [];
      const ids = new Set(recorded.map((attr) => attr.id));
      return ids.size ? (yield* list()).filter((row) => ids.has(row.id)) : [];
    }),
    lookup, read,
    diff: ({ output, news, instanceId }: { output?: View; news: Input<IssueViewProps>; instanceId: string }) => Effect.sync(() => {
      if (!output) return;
      if (scopeMoved(news, output.scopeType, output.scopeId)) return { action: "replace" as const };
      if (isResolved(news) && changed(output, news, instanceId)) return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output, instanceId }: { news: IssueViewProps; output?: View; instanceId: string }) {
      const row = (output && (yield* lookup(output))) ?? (yield* recover(instanceId));
      const desired = fields(news, instanceId);
      if (!row) return yield* client.sdkAs(records.issueView)(Multica.createIssueView({ ...target(news), ...desired }));
      if (moved(row, news)) return yield* new MulticaError({ message: "Changing issue view scope requires replacement" });
      if (!changed(row, news, instanceId)) return row;
      return yield* client.sdkAs(records.issueView)(Multica.updateIssueView({
        id: row.id, ...desired, expected_revision: row.revision,
      }));
    }),
    delete: ({ output }: { output: View }) => client.sdk(Multica.deleteIssueView({ id: output.id })).pipe(
      Effect.asVoid, Effect.catchIf((e) => e.status === 404, () => Effect.void),
    ),
  };
}

function preferenceDocument({ prefs = {}, order = prefs.order, hidden = prefs.hidden }: IssueViewPreferenceProps) {
  const itemKey = (item: ViewBarItem) => typeof item === "string" ? item : `view:${id(item)}`;
  return {
    ...prefs,
    ...(order && { order: order.map(itemKey) }),
    ...(hidden && { hidden: hidden.map(itemKey) }),
  };
}

export function issueViewPreferenceLifecycle(client: Client) {
  const readPreference = (query: { scope_type: string; scope_id: string }) =>
    client.sdkAs(records.issueViewPreference)(Multica.getIssueViewPreference(query), { read: true }).pipe(
      Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
    );
  return {
    read: ({ output }: { output?: Preference }) => output
      ? readPreference({ scope_type: output.scopeType, scope_id: output.scopeId }) : Effect.undefined,
    diff: ({ news, output }: { news: Input<IssueViewPreferenceProps>; output?: Preference }) => Effect.sync(() => {
      if (!output) return;
      if (scopeMoved(news, output.scopeType, output.scopeId)) return { action: "replace" as const };
      if (isResolved(news) && !isDeepStrictEqual(preferenceDocument(news), output.prefs)) return { action: "update" as const };
    }),
    reconcile: ({ news }: { news: IssueViewPreferenceProps }) => client.sdkAs(records.issueViewPreference)(Multica.putIssueViewPreference({
      ...target(news), prefs: preferenceDocument(news),
    })),
    // Preferences belong to the signed-in member. Destroy releases management.
    delete: () => Effect.void,
  };
}
