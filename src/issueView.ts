import { isDeepStrictEqual } from "node:util";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { records } from "./Api.ts";
import { MulticaError, type makeClient } from "./Client.ts";
import type { IssueView, Project } from "./Providers.ts";
import { id } from "./relationships.ts";

import { issueViewQuery, type IssueViewQuery } from "./issueViewQuery.ts";

type Client = ReturnType<typeof makeClient>;
type View = typeof records.issueView.Type;
type Preference = typeof records.issueViewPreference.Type;
type ProjectScope = { scope: "project"; project: Project | string };
type SharedScope = { scope?: "workspace"; project?: never } | ProjectScope;
type ViewScope = (SharedScope & { variant?: "all" | "members" | "agents"; visibility?: "private" | "workspace" })
  | { scope: "my"; project?: never; variant: "assigned" | "created" | "involved" | "any"; visibility?: "private" };

export type IssueViewProps = ViewScope & {
  name: string;
  query?: IssueViewQuery;
  display?: Record<string, unknown> & { viewMode?: "board" | "list" | "table" | "gantt" | "swimlane" };
};

type ViewBarItem = IssueView | string;

type ViewBarSettings = { order?: ViewBarItem[]; hidden?: ViewBarItem[] };

export type IssueViewPreferenceProps = (SharedScope | {
  scope: "my" | "sidebar" | "sidebar_projects" | "projects_page"; project?: never;
}) & ViewBarSettings & { prefs?: Record<string, unknown> & ViewBarSettings };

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
  const list = () => client.callAs(S.Array(records.issueView))("ListIssueViews", { query: { scope_type: "all" } });
  const lookup = ({ id }: { id: string }) => client.callAs(records.issueView)("GetIssueViewByID", { params: { id } }).pipe(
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
    stables: ["id"] as "id"[], list: () => list().pipe(Effect.map((rows) => [...rows])), lookup, read,
    diff: ({ output, news, instanceId }: { output?: View; news: Input<IssueViewProps>; instanceId: string }) => Effect.sync(() => {
      if (!output || !isResolved(news)) return;
      if (moved(output, news)) return { action: "replace" as const };
      if (changed(output, news, instanceId)) return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output, instanceId }: { news: IssueViewProps; output?: View; instanceId: string }) {
      const row = output ?? (yield* recover(instanceId));
      const desired = fields(news, instanceId);
      if (!row) return yield* client.callAs(records.issueView)("CreateIssueView", { json: { ...target(news), ...desired } });
      if (moved(row, news)) return yield* new MulticaError({ message: "Changing issue view scope requires replacement" });
      if (!changed(row, news, instanceId)) return row;
      return yield* client.callAs(records.issueView)("UpdateIssueView", {
        params: { id: row.id }, json: { ...desired, expected_revision: row.revision },
      });
    }),
    delete: ({ output }: { output: View }) => client.call("DeleteIssueView", { params: { id: output.id } }).pipe(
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
    client.callAs(records.issueViewPreference)("GetIssueViewPreference", { query }).pipe(
      Effect.catchIf((e) => e.status === 404, () => Effect.undefined),
    );
  return {
    read: ({ output }: { output?: Preference }) => output
      ? readPreference({ scope_type: output.scopeType, scope_id: output.scopeId }) : Effect.undefined,
    diff: ({ news, output }: { news: Input<IssueViewPreferenceProps>; output?: Preference }) => Effect.sync(() => {
      if (!output || !isResolved(news)) return;
      const scope = target(news);
      if (scope.scope_type !== output.scopeType || (scope.scope_id && scope.scope_id !== output.scopeId)) return { action: "replace" as const };
      if (!isDeepStrictEqual(preferenceDocument(news), output.prefs)) return { action: "update" as const };
    }),
    reconcile: ({ news }: { news: IssueViewPreferenceProps }) => client.callAs(records.issueViewPreference)("PutIssueViewPreference", {
      json: { ...target(news), prefs: preferenceDocument(news) },
    }),
    // Preferences belong to the signed-in member. Destroy releases management.
    delete: () => Effect.void,
  };
}
