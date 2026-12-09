import * as Multica from "@distilled.cloud/multica";
import { Effect, Schema as S } from "effect";
import { quickActionRecord } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import { lifecycle, sameText } from "./lifecycle.ts";
import { actor, type AgentOrSquad } from "./relationships.ts";
import type { Prose } from "./prompt.ts";

type Choice<New, Old> = (New & { [K in keyof Old]?: never }) | (Old & { [K in keyof New]?: never });

export type QuickActionProps = {
  /** Name shown on the action. At most 32 characters. */
  name: string;
  /** Free-text description. At most 200 characters. */
  description?: string;
  /**
   * Comment posted on the issue when the action runs, sent verbatim. At most
   * 4000 characters. Multica rejects `{{…}}` template tokens and mentions of
   * agents, squads, or people; issue links are allowed. Takes a `Multica.prompt`.
   */
  prompt: Prose;
  /**
   * `public` puts the action in every member's list and needs a workspace owner
   * or admin, and a target every member can invoke. `private` shows it only to
   * the token's user.
   * @default "public"
   */
  visibility?: "public" | "private";
} & Choice<
  { /** The `Agent` or `Squad` that the comment mentions. Leave it out for a plain comment. */ assignee?: AgentOrSquad },
  {
    /** Kind of target. */
    assigneeType?: "agent" | "squad";
    /** Agent or squad ID. */
    assigneeId?: string;
  }
>;

type Wire = {
  name: string; description?: string; prompt: string; visibility?: "public" | "private";
  assigneeType?: "agent" | "squad" | ""; assigneeId?: string;
};

type QuickAction = typeof quickActionRecord.Type;

export const quickActionInput = ({ assignee, name, prompt, ...props }: QuickActionProps): Wire => ({
  ...props,
  name: name.trim(),
  prompt: prompt.trim(),
  ...(assignee && { assigneeType: actor(assignee).type, assigneeId: actor(assignee).id }),
});

export function quickActionLifecycle(client: MulticaClient) {
  const list = () =>
    client.runAs(S.Struct({ quick_actions: S.Array(quickActionRecord) }))(Multica.listQuickActions, { include_archived: "true" }).pipe(Effect.map((body) => body.quick_actions));
  const get = (id: string) =>
    list().pipe(Effect.flatMap((rows) => {
      const row = rows.find((entry) => entry.id === id);
      return row ? Effect.succeed(row) : Effect.fail(new MulticaError({ message: "quick action not found", status: 404 }));
    }));
  const service = lifecycle<Wire, QuickAction, { name: string }>({
    get,
    create: (props) => client.runAs(quickActionRecord)(Multica.createQuickAction, wire(props) as Multica.CreateQuickActionRequest),
    update: (id, props) => client.runAs(quickActionRecord)(Multica.updateQuickAction, { id, ...wire(props) }),
    remove: (id) => client.run(Multica.deleteQuickAction, { id }).pipe(Effect.asVoid),
  }, list, {
    client, type: "Multica.QuickAction", noun: "quick action", active: () => true,
    creator: (row) => row.createdById,
    matches: (props: { name: string }) => (row) => row.status === "active" && sameText(row.name, props.name),
  });
  return {
    ...service,
    reconcile: Effect.fn(function* (args: {
      instanceId: string; news: QuickActionProps; olds?: QuickActionProps; output?: QuickAction;
    }) {
      const news = quickActionInput(args.news);
      const old = args.olds && quickActionInput(args.olds);
      return yield* service.reconcile({ ...args, news: {
        ...news,
        visibility: news.visibility ?? "public",
        assigneeType: news.assigneeType ?? (old?.assigneeType ? "" : undefined),
        assigneeId: news.assigneeId ?? (old?.assigneeId ? "" : undefined),
      } });
    }),
  };
}

const wire = ({ assigneeType, assigneeId, ...props }: Partial<Wire>) => ({
  ...props,
  ...(assigneeType !== undefined && { assignee_type: assigneeType }),
  ...(assigneeId !== undefined && { assignee_id: assigneeId }),
});
