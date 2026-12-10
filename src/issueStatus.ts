import * as Multica from "@distilled.cloud/multica";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { issueStatusRecord, type WorkflowStatus } from "./Api.ts";
import { MulticaError, revealed, type MulticaClient, type Operation } from "./Client.ts";
import { lifecycle, sameText } from "./lifecycle.ts";

type Record_ = typeof issueStatusRecord.Type;
export type IssueStatusAttributes = Record_;

/** Keys of the statuses every Multica workspace has. */
export type BuiltInStatusKey = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "cancelled";

export interface IssueStatusProps {
  /** Display name, unique in the workspace ignoring case. At most 64 characters. Renaming keeps the status and its issues. */
  name: string;
  /** What the status means to Multica. Changing it replaces the status. */
  category: NonNullable<WorkflowStatus["category"]>;
  /** Hex color, for example `#3478b9`. Unset uses the category's default color. */
  color?: string;
  /** Status icon. Unset uses the category's icon. */
  icon?: WorkflowStatus["icon"];
  /** Free-text description. At most 256 characters. Leaving it out clears it. */
  description?: string;
  /**
   * Key stored on issues, 1 to 32 lowercase letters, digits, or underscores.
   * Unset derives it from the name when the status is created. Changing it replaces the status.
   */
  key?: string;
}

const defaultColors: Record<IssueStatusProps["category"], string> = {
  unstarted: "#94a3b8", started: "#3b82f6", done: "#22c55e", closed: "#64748b",
};

const normalColor = (color: string) => {
  const hex = color.trim().toLowerCase();
  return hex.startsWith("#") ? hex : "#" + hex;
};

type Wire = { name: string; description: string; color: string; icon: string; category?: string; key?: string };

const statusInput = (props: IssueStatusProps): Wire => ({
  name: props.name.trim(),
  description: props.description ?? "",
  color: normalColor(props.color ?? defaultColors[props.category]),
  icon: props.icon ?? "",
  category: props.category,
  ...(props.key && { key: props.key.trim().toLowerCase() }),
});

export function issueStatusLifecycle(client: MulticaClient) {
  const decode = <A>(schema: S.Decoder<A>) => <I, O>(operation: Operation<I, O>, input: I) =>
    client.run(operation, input).pipe(Effect.flatMap((data) =>
      S.decodeUnknownEffect(schema)(revealed(data)).pipe(
        Effect.mapError((error) => new MulticaError({ message: `Unexpected Multica issue status response: ${error.message}` })),
      ),
    ));
  const list = () =>
    decode(S.Struct({ statuses: S.Array(issueStatusRecord) }))(Multica.listIssueStatuses, { include_archived: "true" }).pipe(Effect.map((body) => body.statuses.filter((row) => !row.isSystem)));
  // Multica has no endpoint that reads one status.
  const get = (id: string) => list().pipe(Effect.flatMap((rows) => {
    const row = rows.find((entry) => entry.id === id);
    return row ? Effect.succeed(row) : Effect.fail(new MulticaError({ message: "issue status not found", status: 404 }));
  }));
  const service = lifecycle<Wire, Record_, { name: string }>({
    get,
    create: (body) => decode(issueStatusRecord)(Multica.createIssueStatus, body as Multica.CreateIssueStatusRequest),
    // Key and category are fixed once created; a change to either replaces the status.
    update: (id, { key: _, category: __, ...body }) =>
      decode(issueStatusRecord)(Multica.updateIssueStatus, { id, ...body } as Multica.UpdateIssueStatusRequest),
    // Multica archives a status only once no issue or workflow uses it.
    remove: (id) => client.run(Multica.archiveIssueStatus, { id }).pipe(Effect.asVoid),
  }, list, {
    client, type: "Multica.IssueStatus", noun: "issue status", unique: true,
    matches: (props) => (row) => sameText(row.name.toLowerCase(), props.name.toLowerCase()),
  });
  return {
    ...service,
    reconcile: (args: { instanceId: string; news: IssueStatusProps; output?: Record_ }) =>
      service.reconcile({ ...args, news: statusInput(args.news) }),
    diff: ({ olds, news }: { olds: IssueStatusProps; news: Input<IssueStatusProps> }) =>
      Effect.sync(() => {
        if (!isResolved(news)) return undefined;
        const key = (value?: string) => value?.trim().toLowerCase() || undefined;
        if (olds.category !== news.category || key(olds.key) !== key(news.key)) return { action: "replace" as const };
      }),
  };
}
