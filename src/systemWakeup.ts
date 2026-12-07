import * as Multica from "@distilled.cloud/multica";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { MulticaError, type MulticaClient } from "./Client.ts";

export type SystemWakeupProps = {
  /** The wakeup rule. `child_done` wakes a parent issue's assignee when a sub-issue finishes. */
  rule: "child_done";
  /** Turn the rule on or off. Unset leaves the current value. */
  enabled?: boolean;
  /** Custom instruction sent on wakeup. Unset leaves the current value. */
  instruction?: string;
};

const ruleRecord = S.Struct({
  rule: S.String, enabled: S.Boolean, instruction: S.String,
  builtinInstruction: S.String, customized: S.Number,
}).pipe(S.encodeKeys({ builtinInstruction: "builtin_instruction" }));
const rules = S.Array(ruleRecord);
export type SystemWakeupAttributes = typeof ruleRecord.Type;

function changes(news: SystemWakeupProps, current: SystemWakeupAttributes) {
  const instruction = news.instruction?.trim();
  return {
    ...(news.enabled !== undefined && news.enabled !== current.enabled && { enabled: news.enabled }),
    ...(instruction !== undefined && instruction !== current.instruction && { instruction }),
  };
}

export function systemWakeupLifecycle(client: MulticaClient) {
  const list = () => client.sdkAs(rules)(Multica.listWorkspaceSystemWakeups({}), { read: true });
  const lookup = ({ rule }: { rule: string }) => list().pipe(Effect.map((rows) => rows.find((row) => row.rule === rule)));
  return {
    list: () => list().pipe(Effect.map((rows) => [...rows])),
    nuke: { singleton: true },
    lookup,
    read: ({ output, olds }: { output?: SystemWakeupAttributes; olds?: SystemWakeupProps }) =>
      output ? lookup(output) : olds ? lookup(olds) : Effect.undefined,
    diff: ({ output, news }: { output?: SystemWakeupAttributes; news: Input<SystemWakeupProps> }) => Effect.sync(() => {
      if (output && isResolved(news) && Object.keys(changes(news, output)).length) return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news }: { news: SystemWakeupProps }) {
      const current = yield* lookup(news);
      if (!current) return yield* new MulticaError({ message: `Workspace system wakeup '${news.rule}' is unavailable.` });
      const json = changes(news, current);
      if (!Object.keys(json).length) return current;
      const updated = yield* client.sdkAs(rules)(Multica.updateWorkspaceSystemWakeup({ rule: news.rule, ...json }));
      const row = updated.find((rule) => rule.rule === news.rule);
      if (!row) return yield* new MulticaError({ message: `Updated workspace rule '${news.rule}' missing from response.` });
      return row;
    }),
    // Multica owns the default. Removing the declaration releases management.
    delete: () => Effect.void,
  };
}
