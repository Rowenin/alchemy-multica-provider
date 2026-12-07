import type { StateService } from "alchemy/State";
import { isActionState, type ResourceState } from "alchemy/State";
import { Effect } from "effect";
import { MulticaError } from "./MulticaError.ts";

/**
 * The stage's Multica deployment records, read once when the providers are
 * built. That is before Apply writes anything, so a `creating` row here is a
 * create an earlier run started and never finished.
 */
export interface StageRecords {
  /** The workspace the stage's existing resources were deployed into, if any. */
  readonly pinnedWorkspace: Effect.Effect<{ workspaceId: string; fqn: string } | undefined, MulticaError>;
  /** True when an earlier run started creating this instance and recorded no result. */
  readonly interrupted: (instanceId: string) => Effect.Effect<boolean>;
  /** Every attribute snapshot recorded for a resource type, including older generations. */
  readonly recorded: (resourceType: string) => Effect.Effect<readonly Record<string, unknown>[], MulticaError>;
}

type Row = ResourceState & { old?: { attr?: unknown; old?: unknown } };

const generations = (row: Row) => {
  const attrs: Record<string, unknown>[] = [];
  let current: { attr?: unknown; old?: unknown } | undefined = row;
  while (current) {
    if (current.attr && typeof current.attr === "object") attrs.push(current.attr as Record<string, unknown>);
    current = current.old as typeof current;
  }
  return attrs;
};

/** Builds the records from a snapshot of the stage's rows. */
export const stageRecordsOf = (rows: Effect.Effect<readonly Row[], MulticaError>): StageRecords => ({
  pinnedWorkspace: Effect.map(rows, (all) => {
    for (const row of all) {
      const workspaceId = (row.attr as { workspaceId?: unknown } | undefined)?.workspaceId;
      if (typeof workspaceId === "string" && workspaceId) return { workspaceId, fqn: row.fqn };
    }
    return undefined;
  }),
  interrupted: (instanceId) =>
    rows.pipe(
      Effect.map((all) => all.some((row) => row.status === "creating" && row.attr === undefined && row.instanceId === instanceId)),
      Effect.orElseSucceed(() => false),
    ),
  recorded: (resourceType) =>
    Effect.map(rows, (all) => all.filter((row) => row.resourceType === resourceType).flatMap(generations)),
});

/** Reads the stage's Multica rows. */
export const readStageRows = (state: StateService, stack: string, stage: string) =>
  Effect.gen(function* () {
    const rows: Row[] = [];
    for (const fqn of yield* state.list({ stack, stage })) {
      const row = yield* state.get({ stack, stage, fqn });
      if (row && !isActionState(row) && row.resourceType.startsWith("Multica.")) rows.push(row as Row);
    }
    return rows as readonly Row[];
  }).pipe(
    Effect.mapError((error) => new MulticaError({ message: "Multica: could not read the stage's state: " + error.message })),
  );
