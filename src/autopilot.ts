import * as Multica from "@distilled.cloud/multica";
import { isDeepStrictEqual } from "node:util";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Cron, DateTime, Effect, Option, Redacted, Schema as S } from "effect";
import { api, autopilotTriggerRecord, records, wireFields } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import { lifecycle, recoverCreate, sameText, withoutMarker } from "./lifecycle.ts";
import type { Autopilot } from "./Providers.ts";
import { autopilotInput, id, type AutopilotProps, userId, type MemberInput } from "./relationships.ts";

type Client = MulticaClient;
type Trigger = typeof autopilotTriggerRecord.Type;
type TriggerKey = Pick<Trigger, "id" | "autopilotId">;
type Parent = Autopilot | string;
const parentId = (parent: Parent) => id(parent);
type Scalar = string | number | boolean;
/** One condition on a webhook payload field. */
export type WebhookCondition = {
  /** Dot path into the JSON payload, for example `pull_request.base.ref`. */
  path: string;
  /**
   * Compare strings case-insensitively.
   * @default false
   */
  ignoreCase?: boolean;
} & (
  | { op: "exists" }
  | { op: "equals" | "not_equals"; value: Scalar }
  | { op: "contains"; value: string }
  | { op: "in"; values: Scalar[] }
);
type AutopilotTriggerProps = {
  /** The autopilot: an `Autopilot` resource or autopilot ID. Changing it replaces the trigger. */
  autopilot: Parent;
  /** Trigger label. */
  label?: string;
  /**
   * Whether the trigger fires.
   * @default true
   */
  enabled?: boolean;
} & (
  | {
      kind: "schedule";
      /** Five-field cron expression. */
      cronExpression: string;
      /**
       * IANA timezone for the schedule.
       * @default "UTC"
       */
      timezone?: string;
    }
  | {
      kind: "webhook";
      provider?: "generic" | "github";
      /** Secret Multica uses to verify webhook signatures. `null` removes it. */
      signingSecret?: Redacted.Redacted<string> | null;
      /** Events that fire the trigger. Unset fires on every event. */
      eventFilters?: {
        /** Event name, for example `pull_request`. */
        event: string;
        /** Event actions to match, for example `opened`. */
        actions?: string[];
        /** Payload conditions that must all hold. */
        conditions?: WebhookCondition[];
      }[];
    }
);
export type ScheduleTriggerInputs = Omit<Extract<AutopilotTriggerProps, { kind: "schedule" }>, "kind">;
export type AutopilotScheduleTriggerProps = Omit<ScheduleTriggerInputs, "cronExpression"> & {
  /** An Effect `Cron` at second zero. Its timezone is used when `timezone` is unset. */
  cron: Cron.Cron;
};

// Lower the Effect value at declaration time so Alchemy persists the same
// serializable inputs (and resource identity) across provider versions.
export function scheduleCronFields(cron: Cron.Cron) {
  if (!Cron.isCron(cron)) throw new TypeError("Schedule triggers require an Effect Cron value.");
  if (cron.seconds.size !== 1 || !cron.seconds.has(0))
    throw new RangeError("Multica schedules require a five-field cron at second zero.");
  const zone = Option.getOrUndefined(cron.tz);
  const cronExpression = Cron.format(cron);
  if (!Cron.equals(cron, Cron.parseUnsafe(cronExpression, zone, { onDstOverlap: cron.onDstOverlap })))
    throw new RangeError("This schedule cannot be represented by Multica’s five-field cron syntax.");
  if (zone && DateTime.isTimeZoneOffset(zone) && zone.offset !== 0)
    throw new RangeError("Multica schedules require UTC or a named IANA timezone.");
  return {
    cronExpression,
    timezone: zone && (DateTime.isTimeZoneOffset(zone) ? "UTC" : DateTime.zoneToString(zone)),
  };
}

export type AutopilotWebhookTriggerProps = Omit<Extract<AutopilotTriggerProps, { kind: "webhook" }>, "kind" | "provider"> & {
  /**
   * Webhook source. `generic` is the legacy spelling of `general`. Changing it replaces the trigger.
   * @default "general"
   */
  provider?: "general" | "github" | "generic";
};

export type AutopilotCollaboratorProps = {
  /** The autopilot: an `Autopilot` resource or autopilot ID. */
  autopilot: Parent;
} & (
  | { /** A `WorkspaceMember` or `ProjectMember` reference, or user ID. */ member: MemberInput; memberId?: never }
  | { member?: never; /** User ID of the collaborator. */ memberId: string }
);
export type AutopilotCollaboratorKey = { autopilotId: string; memberId: string };

export function autopilotLifecycle(client: Client) {
  const pilots = api(client).autopilots;
  const create = Effect.fn(function* ({ status, ...props }: ReturnType<typeof autopilotInput>) {
    const row = yield* pilots.create(props);
    return status && row.status !== status ? yield* pilots.update(row.id, { status }) : row;
  });
  const service = lifecycle({ ...pilots, create }, () =>
    Effect.all([pilots.listPage(), pilots.listPage({ status: "archived" })]).pipe(Effect.map((pages) => pages.flat())), {
    client, type: "Multica.Autopilot", noun: "autopilot", creator: (row) => row.createdById,
    matches: (props: { title: string }) => (row) => row.status !== "archived" && sameText(row.title, props.title),
  });
  return {
    ...service,
    // multica server/internal/handler/autopilot.go: DeleteAutopilot archives, so nuke skips archived rows.
    list: () => service.list().pipe(Effect.map((rows) => rows.filter((row) => row.status !== "archived"))),
    diff: ({ news, output }: { news: Input<AutopilotProps>; output?: typeof records.autopilot.Type }) =>
      Effect.sync(() => {
        if (output && isResolved(news) && news.status && news.status !== output.status) return { action: "update" as const };
      }),
    reconcile: (args: Omit<Parameters<typeof service.reconcile>[0], "news"> & { news: AutopilotProps; olds?: AutopilotProps }) => {
      const { olds, news } = args;
      const clearProject = news.project === undefined && news.projectId === undefined &&
        (olds?.project != null || olds?.projectId != null);
      const input = autopilotInput(news);
      return service.reconcile({ ...args, news: {
        ...input, ...(clearProject && { projectId: null }),
        issueTitleTemplate: news.issueTitleTemplate === undefined && olds?.issueTitleTemplate != null ? null : news.issueTitleTemplate,
        subscribers: input.subscribers ?? (olds?.subscribers ? [] : undefined),
      } });
    },
  };
}

const absent = <A>(op: Effect.Effect<A, MulticaError>) =>
  op.pipe(Effect.catchIf((e) => e.status === 404, () => Effect.undefined));

export function collaboratorLifecycle(client: Client) {
  const detail = S.Struct({ collaborators: S.Array(S.Struct({ user_id: S.String })) });
  const keyFor = (props: AutopilotCollaboratorProps) => ({ autopilotId: parentId(props.autopilot), memberId: userId(props.member ?? props.memberId) });
  const lookup = (key: AutopilotCollaboratorKey) =>
    absent(client.sdkAs(detail)(Multica.getAutopilot({ id: key.autopilotId }), { read: true })).pipe(
      Effect.map((data) => data?.collaborators.some((row) => row.user_id === key.memberId) ? key : undefined),
    );
  const remove = (key: AutopilotCollaboratorKey) =>
    absent(client.sdk(Multica.revokeAutopilotAccess({ id: key.autopilotId, userId: key.memberId }))).pipe(Effect.asVoid);
  return {
    lookup,
    read: ({ output, olds }: { output?: AutopilotCollaboratorKey; olds?: AutopilotCollaboratorProps }) =>
      output ? lookup(output) : olds ? lookup(keyFor(olds)) : Effect.undefined,
    reconcile: Effect.fn(function* ({ news, output }: { news: AutopilotCollaboratorProps; output?: AutopilotCollaboratorKey }) {
      const key = keyFor(news);
      if (!(yield* lookup(key))) {
        yield* client.sdk(Multica.grantAutopilotAccess({ id: key.autopilotId, user_id: key.memberId }));
      }
      if (output && (output.autopilotId !== key.autopilotId || output.memberId !== key.memberId)) yield* remove(output);
      return key;
    }),
    delete: ({ output }: { output: AutopilotCollaboratorKey }) => remove(output),
  };
}

const triggerLabel = (props: AutopilotTriggerProps) => props.label?.trim() ?? "";

function normalizedFilters(filters: Trigger["eventFilters"]) {
  return (filters ?? []).map(({ event, actions, conditions }) => ({
    event, actions: actions ?? [], conditions: (conditions ?? []).map((condition) => ({
      ...condition, ignoreCase: condition.ignoreCase ?? false,
    })),
  }));
}

/**
 * The fields to change. `tidy` also drops a label stamp an earlier version wrote;
 * a diff leaves it out, so the stamp alone never plans an update.
 */
function triggerPatch(row: Trigger, news: AutopilotTriggerProps, olds: AutopilotTriggerProps | undefined, tidy: boolean) {
  const changes: Record<string, unknown> = {};
  const label = triggerLabel(news);
  const current = row.label ?? "";
  if ((tidy ? current : withoutMarker(current)) !== label) changes.label = label;
  if (row.enabled !== (news.enabled ?? true)) changes.enabled = news.enabled ?? true;
  if (news.kind === "schedule") {
    if (row.cronExpression !== news.cronExpression) changes.cronExpression = news.cronExpression;
    if ((row.timezone || "UTC") !== (news.timezone || "UTC")) changes.timezone = news.timezone || "UTC";
  } else {
    const filters = news.eventFilters ?? (olds?.kind === "webhook" && olds.eventFilters ? [] : undefined);
    if (filters && !isDeepStrictEqual(normalizedFilters(filters), normalizedFilters(row.eventFilters))) changes.eventFilters = filters;
  }
  return changes;
}

export const scheduleTriggerLifecycle = (client: Client) => triggerLifecycle(client, "schedule",
  (props: ScheduleTriggerInputs) => ({ ...props, kind: "schedule" }));
export const webhookTriggerLifecycle = (client: Client) => triggerLifecycle(client, "webhook",
  ({ provider = "general", ...props }: AutopilotWebhookTriggerProps) => ({
    ...props, kind: "webhook", provider: provider === "general" ? "generic" : provider,
  }));

function triggerLifecycle<P extends object>(client: Client, kind: AutopilotTriggerProps["kind"], definition: (props: P) => AutopilotTriggerProps) {
  const triggers = S.Struct({ triggers: S.Array(autopilotTriggerRecord) });
  const list = (id: string) => absent(client.sdkAs(triggers)(Multica.getAutopilot({ id }), { read: true })).pipe(
    Effect.map((data) => (data?.triggers ?? []).filter((trigger) => trigger.kind === kind)),
  );
  const lookup = (key: TriggerKey) => list(key.autopilotId).pipe(Effect.map((rows) => rows.find((row) => row.id === key.id)));
  // Triggers started in this run.
  const attempted = new Set<string>();
  // A trigger has no name, so an interrupted create is found by its autopilot, kind and configuration.
  const sameDefinition = (props: AutopilotTriggerProps) => (row: Trigger) =>
    sameText(withoutMarker(row.label ?? ""), triggerLabel(props)) &&
    (props.kind === "schedule"
      ? row.cronExpression === props.cronExpression && (row.timezone || "UTC") === (props.timezone || "UTC")
      : (row.provider ?? "generic") === (props.provider ?? "generic"));
  const recover = (props: AutopilotTriggerProps, instanceId: string) => recoverCreate({
    client, instanceId, attempted, noun: `${kind} trigger`,
    candidates: list(parentId(props.autopilot)).pipe(Effect.map((rows) => rows.filter(sameDefinition(props)))),
  });
  const immutableChanged = (row: Trigger, news: AutopilotTriggerProps) =>
    row.autopilotId !== parentId(news.autopilot) || row.kind !== news.kind ||
    (news.kind === "webhook" && (row.provider ?? "generic") !== (news.provider ?? "generic"));
  return {
    lookup,
    read: ({ output, olds, instanceId }: { output?: Trigger; olds?: P; instanceId: string }) =>
      output ? lookup(output) : olds ? recover(definition(olds), instanceId) : Effect.undefined,
    diff: ({ news: inputs, output, instanceId, olds }: {
      news: Input<P>; output?: Trigger; instanceId: string; olds?: P;
    }) => Effect.sync(() => {
      if (!output || !isResolved(inputs)) return;
      const news = definition(inputs);
      if (immutableChanged(output, news)) return { action: "replace" as const };
      if (Object.keys(triggerPatch(output, news, olds && definition(olds), false)).length ||
          (news.kind === "webhook" && news.signingSecret !== undefined && output.hasSigningSecret !== Boolean(news.signingSecret && Redacted.value(news.signingSecret).trim())))
        return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news: inputs, output, olds: previous, instanceId }: {
      news: P; output?: Trigger; olds?: P; instanceId: string;
    }) {
      const news = definition(inputs);
      const olds = previous && definition(previous);
      const id = parentId(news.autopilot);
      const label = triggerLabel(news);
      const fields = news.kind === "schedule"
        ? { cronExpression: news.cronExpression, timezone: news.timezone ?? "UTC" }
        : { eventFilters: news.eventFilters ?? (olds?.kind === "webhook" && olds.eventFilters ? [] : undefined) };
      const existing = output ? yield* lookup(output) : yield* recover(news, instanceId);
      if (existing && immutableChanged(existing, news))
        return yield* new MulticaError({ message: "Changing trigger kind, webhook provider, or autopilot requires replacement" });
      if (!existing) attempted.add(instanceId);
      let row = existing ?? (yield* client.sdkAs(autopilotTriggerRecord)(Multica.createAutopilotTrigger({
        autopilotId: id,
        ...wireFields({ ...fields, label: label || undefined, kind: news.kind, provider: news.kind === "webhook" ? news.provider : undefined }),
      })));
      const params = { id, triggerId: row.id };
      if (news.kind === "webhook") {
        const secret = news.signingSecret;
        if (secret != null || (row.hasSigningSecret && (secret === null || (olds?.kind === "webhook" && olds.signingSecret != null)))) {
          row = yield* client.callAs(autopilotTriggerRecord)("SetAutopilotTriggerSigningSecret", {
            params, json: { signing_secret: secret ? Redacted.value(secret) : "" },
          });
        }
      }
      const changes = triggerPatch(row, news, olds, true);
      if (Object.keys(changes).length)
        row = yield* client.sdkAs(autopilotTriggerRecord)(Multica.updateAutopilotTrigger({
          autopilotId: id, triggerId: row.id, ...wireFields(changes),
        }));
      return row;
    }),
    delete: Effect.fn(function* ({ output }: { output: TriggerKey }) {
      if (yield* lookup(output)) yield* absent(client.sdk(Multica.deleteAutopilotTrigger({
        autopilotId: output.autopilotId, triggerId: output.id,
      })));
    }),
  };
}
