import { Effect, Schema as S } from "effect";
import { quickActionRecord } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import { instanceMarker, lifecycle } from "./lifecycle.ts";
import { actor, type AgentOrSquad } from "./relationships.ts";

type Choice<New, Old> = (New & { [K in keyof Old]?: never }) | (Old & { [K in keyof New]?: never });

export type QuickActionProps = {
  /** Name shown on the action. At most 32 characters. */
  name: string;
  /**
   * Free-text description. Alchemy appends its instance marker, so at most 148
   * characters remain of Multica's 200.
   */
  description?: string;
  /**
   * Comment posted on the issue when the action runs, sent verbatim. At most
   * 4000 characters. Multica rejects `{{…}}` template tokens and mentions of
   * agents, squads, or people; issue links are allowed.
   */
  prompt: string;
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

const markerRoom = 200 - instanceMarker("0".repeat(32)).length - 1;

export const quickActionInput = ({ assignee, name, prompt, ...props }: QuickActionProps): Wire => ({
  ...props,
  name: name.trim(),
  prompt: prompt.trim(),
  ...(assignee && { assigneeType: actor(assignee).type, assigneeId: actor(assignee).id }),
});

export function quickActionLifecycle(client: MulticaClient) {
  const list = () =>
    client.callAs(S.Struct({ quick_actions: S.Array(quickActionRecord) }))("ListQuickActions", {
      query: { include_archived: "true" },
    }).pipe(Effect.map((body) => body.quick_actions));
  const get = (id: string) =>
    list().pipe(Effect.flatMap((rows) => {
      const row = rows.find((entry) => entry.id === id);
      return row ? Effect.succeed(row) : Effect.fail(new MulticaError({ message: "quick action not found", status: 404 }));
    }));
  const service = lifecycle<Wire, QuickAction>({
    get,
    create: (props) => client.callAs(quickActionRecord)("CreateQuickAction", { json: wire(props) }),
    update: (id, props) => client.callAs(quickActionRecord)("UpdateQuickAction", { params: { id }, json: wire(props) }),
    remove: (id) => client.call("DeleteQuickAction", { params: { id } }).pipe(Effect.asVoid),
  }, list, undefined, () => true);
  return {
    ...service,
    reconcile: Effect.fn(function* (args: {
      instanceId: string; news: QuickActionProps; olds?: QuickActionProps; output?: QuickAction;
    }) {
      if ((args.news.description?.trim().length ?? 0) > markerRoom)
        return yield* new MulticaError({
          message: `Multica: a quick action description can be at most ${markerRoom} characters; Alchemy's ownership marker takes the rest of Multica's 200.`,
        });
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
