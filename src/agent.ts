import * as Multica from "@distilled.cloud/multica";
import { Effect, Redacted, Schema as S } from "effect";
import type { Input } from "alchemy/Input";
import { api, records, wireFields } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import { currentUser, lifecycle, sameText } from "./lifecycle.ts";
import { agentInput, id as resourceId, type AgentProps, type RuntimeSkillOverride } from "./relationships.ts";

type Client = MulticaClient;
type Agent = typeof records.agent.Type;
type Desired = ReturnType<typeof agentInput>;

const mcpBindings = S.Array(S.Struct({ id: S.String, enabled: S.Boolean }));
function syncServers(client: Client, id: string, servers: NonNullable<Desired["mcpServers"]>, previous: Desired["mcpServers"]) {
  return Effect.gen(function* () {
    const rows = yield* client.runAs(mcpBindings)(Multica.listAgentMcpServers, { agentId: id });
    const enabledById = new Map(rows.map((row) => [row.id, row.enabled]));
    for (const { serverId, enabled = true } of servers) {
      let current = enabledById.get(serverId);
      if (current === undefined) {
        const added = yield* client.runAs(mcpBindings)(Multica.addAgentMcpServer, { agentId: id, server_id: serverId });
        current = added.find((row) => row.id === serverId)?.enabled;
      }
      if (current !== enabled)
        yield* client.run(Multica.setAgentMcpServerEnabled, { agentId: id, serverId, enabled });
    }
    for (const { serverId } of previous ?? []) {
      if (enabledById.has(serverId) && !servers.some((row) => row.serverId === serverId))
        yield* client.run(Multica.removeAgentMcpServer, { agentId: id, serverId }).pipe(
          Effect.catchIf((e) => e.status === 404, () => Effect.void),
        );
    }
  });
}

const skillKey = (s: { root: string; key: string; plugin?: string }) => JSON.stringify([s.root, s.key, s.plugin ?? ""]);
function syncOverrides(client: Client, agent: Agent, desired: RuntimeSkillOverride[], previous: RuntimeSkillOverride[]) {
  const current = new Map((agent.disabledRuntimeSkills ?? []).filter((s) => s.runtimeId === agent.runtimeId).map((s) => [skillKey(s), s]));
  const wanted = new Set(desired.map(skillKey));
  const set = (s: RuntimeSkillOverride, enabled: boolean) => client.run(Multica.setAgentRuntimeSkillEnabled, {
    agentId: agent.id, ...s, runtime_id: agent.runtimeId, enabled,
  });
  return Effect.gen(function* () {
    for (const skill of previous)
      if (!wanted.has(skillKey(skill)) && current.has(skillKey(skill))) yield* set(skill, true);
    for (const skill of desired) {
      const existing = current.get(skillKey(skill));
      if (!existing || existing.name !== skill.name) yield* set(skill, false);
    }
  });
}

function mcpDocument(specs: NonNullable<Desired["mcpConfig"]>) {
  return { mcpServers: Object.fromEntries(specs.map(({ name, config }) => [name, Redacted.value(config)])) };
}

const workspaceServers = S.Array(S.Struct({ id: S.String, name: S.String }));
const checkMcpNames = Effect.fn(function* (client: Client, desired: Desired) {
  const names = (desired.mcpConfig ?? []).map((spec) => spec.name);
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated) return yield* new MulticaError({ message: `Multica.Agent: MCP server "${repeated}" is listed twice.` });
  const bound = new Set(desired.mcpServers?.map((row) => row.serverId));
  if (!names.length || !bound.size) return;
  const workspace = yield* client.workspace;
  const rows = yield* client.runAs(workspaceServers)(Multica.listWorkspaceMcpServers, { workspaceId: workspace });
  const clash = rows.find((row) => bound.has(row.id) && names.includes(row.name));
  if (clash) return yield* new MulticaError({
    message: `Multica.Agent: inline MCP server "${clash.name}" has the same name as a bound workspace server, which it would hide.`,
  });
});

export function agentLifecycle(client: Client) {
  const agents = api(client).agents;
  const list = () => agents.listPage({ includeArchived: true }).pipe(Effect.map((rows) => rows.filter((row) => !row.systemKey)));
  const apply = Effect.fn(function* (currentId: string | undefined, desired: Desired, old?: Desired, revive = false) {
    const { skills, apps, mcpConfig, mcpServers, customEnv, template, status, toolDetailsVisibility,
      disabledRuntimeSkills, ...fields } = desired;
    yield* checkMcpNames(client, desired);
    const current = currentId ? yield* agents.get(currentId) : undefined;
    if (current?.archivedAt && revive) yield* client.run(Multica.restoreAgent, { id: current.id });
    if (current && current.runtimeId !== fields.runtimeId && current.runtimeId === old?.runtimeId && old.disabledRuntimeSkills?.length)
      yield* syncOverrides(client, current, [], old.disabledRuntimeSkills);
    const mutable = {
      ...fields,
      mcpConfig: mcpConfig ? mcpDocument(mcpConfig) : (old?.mcpConfig ? null : undefined),
      composioToolkitAllowlist: fields.composioToolkitAllowlist === undefined && old?.composioToolkitAllowlist && !apps
        ? null : fields.composioToolkitAllowlist,
      thinkingLevel: fields.thinkingLevel ?? (old?.thinkingLevel !== undefined ? "" : undefined),
      serviceTier: fields.serviceTier ?? (old?.serviceTier !== undefined ? "" : undefined),
    };
    const env = customEnv ? Object.fromEntries(Object.entries(customEnv).map(([k, v]) => [k, Redacted.value(v)])) :
      old?.customEnv ? {} : undefined;
    const skillIds = skills?.map(resourceId) ?? (old?.skills ? [] : undefined);
    const update = { status, toolDetailsVisibility: toolDetailsVisibility ?? (old?.toolDetailsVisibility ? "everyone" as const : undefined) };
    let row = current
      ? yield* agents.update(current.id, { ...mutable, ...update })
      : yield* agents.create({ ...mutable, customEnv: env, template, skillIds });
    if (!current && (status || toolDetailsVisibility)) row = yield* agents.update(row.id, update);
    if (current && env) yield* client.run(Multica.updateAgentEnv, { id: row.id, custom_env: env });
    if (current && skillIds) yield* client.run(Multica.setAgentSkills, { agentId: row.id, skill_ids: skillIds });
    if (apps || (old?.apps && fields.composioToolkitAllowlist === undefined))
      yield* client.run(Multica.updateAgentApps, { agentId: row.id, apps: (apps ?? []).map(wireFields) as unknown as Multica.UpdateAgentAppsRequest["apps"] });
    if (mcpServers?.length || old?.mcpServers) yield* syncServers(client, row.id, mcpServers ?? [], old?.mcpServers);
    if (disabledRuntimeSkills || old?.disabledRuntimeSkills)
      yield* syncOverrides(client, row, disabledRuntimeSkills ?? [], old?.runtimeId === row.runtimeId ? old.disabledRuntimeSkills ?? [] : []);
    return env || skillIds || disabledRuntimeSkills || old?.disabledRuntimeSkills || apps ? yield* agents.get(row.id) : row;
  });
  // multica server/internal/handler/agent.go: names stay reserved after archive, so
  // reuse an archived agent with the name when the token's user owns it.
  const dormant = Effect.fn(function* (name: string) {
    const archived = (yield* list()).filter((row) => row.archivedAt && sameText(row.name, name));
    if (!archived.length) return undefined;
    const user = yield* currentUser(client);
    return archived.find((row) => row.ownerId === user);
  });
  const attempted = new Set<string>();
  const service = (old?: Desired) => lifecycle({
    ...agents,
    create: (news: Desired) => dormant(news.name).pipe(
      Effect.flatMap((row) => row
        ? apply(row.id, { ...news, description: news.description ?? (row.description ? "" : undefined) }, old, true)
        : apply(undefined, news, old)),
    ),
    update: (id: string, news: Desired) => apply(id, news, old),
    remove: (id: string) => agents.get(id).pipe(Effect.flatMap((row) => row.archivedAt ? Effect.void : agents.remove(id))),
  }, list, {
    client, type: "Multica.Agent", noun: "agent", active: () => true, unique: true, attempted,
    creator: (row) => row.ownerId,
    matches: (props: { name: string }) => (row) => sameText(row.name, props.name),
  });
  const base = service();
  return {
    ...base,
    // alchemy Provider.ts nuke: an archived agent cannot be deleted further, so list leaves it out.
    list: () => base.list().pipe(Effect.map((rows) => rows.filter((row) => !row.archivedAt))),
    reconcile: ({ news, olds, ...args }: { news: AgentProps; olds?: AgentProps; instanceId: string; output?: Agent }) => {
      const old = olds && agentInput(olds);
      const desired = agentInput(news);
      const dropped = !desired.mcpServers && (old?.mcpConfig || old?.mcpServers);
      return service(old).reconcile({ ...args, news: dropped ? { ...desired, mcpServers: [] } : desired });
    },
  };
}
