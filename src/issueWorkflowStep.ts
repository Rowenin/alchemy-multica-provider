import type { Output } from "alchemy/Output";
import { Effect } from "effect";
import type * as Api from "./Api.ts";
import { MulticaError } from "./Client.ts";
import type { BuiltInStatusKey } from "./issueStatus.ts";
import type { Prose } from "./prompt.ts";
import type { MemberRef } from "./relationships.ts";

// review.md §2 widening casts: the engine passes resolved values where the props declare references.
const resolved = <T>(value: Output<T> | T): T => value as unknown as T;

type IssueStatusRef = { readonly Type: "Multica.IssueStatus"; readonly key: Output<string> };

/**
 * A workspace status a workflow step or route points to, by key or by
 * `IssueStatus` resource. Build one with `IssueStatusSpec`.
 */
export type IssueStatusSpec =
  | { readonly kind: "builtIn"; readonly key: BuiltInStatusKey }
  | { readonly kind: "existing"; readonly key: string }
  | { readonly kind: "managed"; readonly status: IssueStatusRef };

/** Builds the `IssueStatusSpec` values workflow steps and `onRemove` take. */
export const IssueStatusSpec = {
  /** A status every workspace has, by key. */
  builtIn: (key: BuiltInStatusKey): IssueStatusSpec => ({ kind: "builtIn", key }),
  /** A status by key, including a status created by a step in the same workflow write. */
  existing: (key: string): IssueStatusSpec => ({ kind: "existing", key }),
  /** A custom status: an `IssueStatus` resource or its unyielded declaration. */
  managed: (status: IssueStatusRef | Effect.Effect<IssueStatusRef, never, any>): IssueStatusSpec =>
    ({ kind: "managed", status: status as IssueStatusRef }),
};

/** The status key a resolved spec names. */
export const statusKey = (spec: IssueStatusSpec): string =>
  spec.kind === "managed" ? resolved(spec.status.key) : spec.key;

type RelativeAssignee = { readonly type: "project_lead" | "creator" };

/** Assignees that resolve per issue rather than naming an agent, squad, or member. */
export const WorkflowAssignee = {
  /** The lead of the issue's project, resolved when the issue enters the step. */
  ProjectLead: { type: "project_lead" } as RelativeAssignee,
  /**
   * Whoever created the issue. Multica servers that predate creator handoffs
   * reject a workflow that uses it.
   */
  IssueCreator: { type: "creator" } as RelativeAssignee,
};

type Ref<Name extends string> = { readonly Type: `Multica.${Name}`; readonly id: Output<string> };

/** Who picks up issues that enter a step. */
export type WorkflowStepAssignee = Ref<"Agent"> | Ref<"Squad"> | MemberRef | RelativeAssignee;

export type IssueWorkflowStepProps = (
  | { /** The column's existing status. */ status: IssueStatusSpec; newStatus?: never }
  | {
    status?: never;
    /** Create the column's status in the workflow write. Multica derives its key and reuses active names. */
    newStatus: Api.WorkflowStatus;
  }
) & {
  /** Who picks up an issue that enters the column. Omit it for no automatic handoff. */
  assignTo?: WorkflowStepAssignee;
  /**
   * What the assignee is told to do. Takes a `Multica.prompt`. Multica keeps
   * instructions only on steps with an assignee.
   * @default ""
   */
  instructions?: Prose;
  /** Where the assignee moves the issue when done. Omit it to leave the action unconfigured. */
  next?: IssueStatusSpec;
  /** Where the assignee sends the issue back when it rejects it. Omit it to leave the action unconfigured. */
  back?: IssueStatusSpec;
};

/** The step resource's output, passed to the workflow write. */
export type IssueWorkflowStepAttributes = Api.WorkflowStepStatus & {
  handler: { type: NonNullable<Api.WorkflowHandoff["handler"]>["type"]; id?: string };
  instructions: string;
  nextStatusKey?: string;
  backStatusKey?: string;
};

const handlerOf = (assignee: WorkflowStepAssignee | undefined): IssueWorkflowStepAttributes["handler"] => {
  if (assignee === undefined) return { type: "none" };
  // Resolved records carry no Alchemy Type tag. Members have a userId, squads a
  // leaderId; anything else with an id is an agent.
  const record = assignee as Record<string, unknown>;
  if ("userId" in record) return { type: "member", id: String(record.userId) };
  if ("leaderId" in record || "leader_id" in record) return { type: "squad", id: String(record.id) };
  if ("id" in record) return { type: "agent", id: String(record.id) };
  return { type: (assignee as RelativeAssignee).type };
};

/** The wire step for resolved step props. */
export function stepAttributes(props: IssueWorkflowStepProps): IssueWorkflowStepAttributes {
  const handler = handlerOf(props.assignTo);
  const step: IssueWorkflowStepAttributes = {
    ...(props.newStatus ? { newStatus: props.newStatus } : { statusKey: statusKey(props.status) }),
    handler,
    // Multica drops instructions from steps without a handler.
    instructions: handler.type === "none" ? "" : (props.instructions ?? "").trim(),
  };
  if (props.next) step.nextStatusKey = statusKey(props.next);
  if (props.back) step.backStatusKey = statusKey(props.back);
  return step;
}

// Multica adds these to every workflow when they are missing.
const required = ["todo", "done", "cancelled"];

type WireStep = { statusKey?: string; nextStatusKey?: string; backStatusKey?: string };

/**
 * Checks a workflow's resolved steps before it is applied: each status appears
 * once, and every route and `onRemove` destination is a status of the workflow.
 */
export function validateWorkflow(name: string, steps: readonly WireStep[], onRemove: readonly { from: string; to: string }[] = []) {
  const fail = (message: string) => Effect.fail(new MulticaError({ message: `Multica: workflow "${name}": ${message}` }));
  const keys = new Set<string>();
  for (const step of steps) {
    if (step.statusKey === undefined) continue;
    if (keys.has(step.statusKey)) return fail(`status "${step.statusKey}" has more than one step.`);
    keys.add(step.statusKey);
  }
  // Steps that name a status to create by name have no key yet; Multica checks their routes.
  if (steps.some((step) => step.statusKey === undefined)) return Effect.void;
  const columns = new Set([...keys, ...required]);
  for (const step of steps) {
    for (const [route, target] of [["next", step.nextStatusKey], ["back", step.backStatusKey]] as const) {
      if (target === undefined) continue;
      if (target === step.statusKey) return fail(`the ${route} route of "${step.statusKey}" points to its own status.`);
      if (!columns.has(target)) return fail(`the ${route} route of "${step.statusKey}" points to "${target}", which is not a status of this workflow.`);
    }
  }
  const sources = new Set<string>();
  for (const { from, to } of onRemove) {
    if (sources.has(from)) return fail(`onRemove lists "${from}" more than once.`);
    sources.add(from);
    if (!columns.has(to)) return fail(`onRemove moves issues from "${from}" to "${to}", which is not a status of this workflow.`);
  }
  return Effect.void;
}

/** The status mapping for `onRemove` entries whose source the update removes from `current`. */
export function removalMapping(
  current: readonly { statusKey: string }[] | undefined,
  next: readonly WireStep[],
  onRemove: readonly { from: string; to: string }[],
): Record<string, string> {
  if (!current) return {};
  const had = new Set(current.map((step) => step.statusKey));
  const keeps = new Set([...next.map((step) => step.statusKey), ...required]);
  return Object.fromEntries(onRemove.filter(({ from }) => had.has(from) && !keeps.has(from)).map(({ from, to }) => [from, to]));
}

/** The step resource's lifecycle. Steps live inside their workflow, which publishes them; they make no requests. */
export function issueWorkflowStepLifecycle() {
  return {
    read: ({ output }: { output?: IssueWorkflowStepAttributes }) => Effect.succeed(output),
    reconcile: ({ news }: { news: IssueWorkflowStepProps }) => Effect.sync(() => stepAttributes(news)),
    // The workflow update that drops the step removes its column.
    delete: () => Effect.void,
  };
}
