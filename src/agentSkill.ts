import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Multica from "@distilled.cloud/multica";
import { Effect, Schema as S } from "effect";
import type { MulticaClient } from "./Client.ts";
import { agentSkillKey, type AgentSkillProps, type AgentSkillKey } from "./relationships.ts";

const assignments = S.Array(S.Struct({ id: S.String, enabled: S.optional(S.Boolean) }));
type Assignment = AgentSkillKey & { enabled: boolean };

export function agentSkillLifecycle(client: MulticaClient) {
  const lookup = (key: AgentSkillKey) =>
    client.callAs(assignments)("ListAgentSkills", { params: { id: key.agentId } }).pipe(
      Effect.map((rows) => {
        const skill = rows.find((row) => row.id === key.skillId);
        return skill && { ...key, enabled: skill.enabled ?? true };
      }),
      Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
    );
  const detach = (key: AgentSkillKey) =>
    client.sdk(Multica.removeAgentSkill({ agentId: key.agentId, skillId: key.skillId })).pipe(
      Effect.asVoid, Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
    );

  return {
    lookup,
    read: ({ output, olds }: { output?: Assignment; olds?: AgentSkillProps }) =>
      output ? lookup(output) : olds ? lookup(agentSkillKey(olds)) : Effect.undefined,
    diff: ({ output, news }: { output?: Assignment; news: Input<AgentSkillProps> }) => Effect.sync(() => {
      if (output && isResolved(news) && output.enabled !== (news.enabled ?? true))
        return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output }: { news: AgentSkillProps; output?: Assignment }) {
      const key = agentSkillKey(news);
      const enabled = news.enabled ?? true;
      let current = yield* lookup(key);
      if (!current) {
        const rows = yield* client.sdkAs(assignments)(Multica.addAgentSkills({ agentId: key.agentId, skill_ids: [key.skillId] }));
        const added = rows.find((row) => row.id === key.skillId);
        if (added) current = { ...key, enabled: added.enabled ?? true };
      }
      if (!current || current.enabled !== enabled) {
        yield* client.sdk(Multica.setAgentSkillEnabled({ agentId: key.agentId, skillId: key.skillId, enabled }));
      }
      if (output && (key.agentId !== output.agentId || key.skillId !== output.skillId)) yield* detach(output);
      return { ...key, enabled };
    }),
    delete: ({ output }: { output: Assignment }) => detach(output),
  };
}
