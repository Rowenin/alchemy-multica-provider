import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { api, records, wireFields, type RuntimeProfileProps } from "./Api.ts";
import type { makeClient } from "./Client.ts";
import type { Runtime } from "./Providers.ts";
import { lifecycle } from "./lifecycle.ts";

type Client = ReturnType<typeof makeClient>;
type Profile = typeof records.runtimeProfile.Type;
type Runner = typeof records.runtime.Type;

export function runtimeProfileLifecycle(client: Client, workspaceId: string) {
  const profiles = api(client).runtimeProfiles(workspaceId);
  const service = lifecycle({
    ...profiles,
    update: (id: string, { runtimeType, protocolFamily, ...mutable }: RuntimeProfileProps) =>
      profiles.update(id, mutable),
  }, () => profiles.listPage());
  return {
    ...service,
    diff: ({ news, output }: { news: Input<RuntimeProfileProps>; output?: Profile }) => Effect.sync(() => {
      if (!output || !isResolved(news)) return;
      if ((news.daemonId !== undefined && output.daemonId != null && news.daemonId !== output.daemonId) ||
          (news.runtimeType ?? news.protocolFamily) !== (output.runtimeType ?? output.protocolFamily) ||
          (news.protocolFamily !== undefined && news.protocolFamily !== output.protocolFamily))
        return { action: "replace" as const, deleteFirst: output.displayName === news.displayName.trim() };
    }),
    reconcile: (args: Parameters<typeof service.reconcile>[0] & { olds?: RuntimeProfileProps }) =>
      service.reconcile({ ...args, news: {
        ...args.news,
        enabled: args.news.enabled ?? (args.olds?.enabled !== undefined ? true : undefined),
        fixedArgs: args.news.fixedArgs ?? (args.olds?.fixedArgs !== undefined ? [] : undefined),
      } }),
  };
}

export interface RuntimeSettingsProps {
  runtime: Runtime | string;
  customName?: string;
  applyToMachine?: boolean;
  maxConcurrentTasks?: number | null;
  visibility?: "public" | "private";
  sharedWith?: string[];
}

export function runtimeSettingsLifecycle(client: Client) {
  const list = () => client.callAs(S.Array(records.runtime))("ListAgentRuntimes");
  return {
    read: ({ output }: { output?: Runner }) => output
      ? list().pipe(Effect.map((rows) => rows.find((row) => row.id === output.id)))
      : Effect.undefined,
    diff: ({ news, output }: { news: Input<RuntimeSettingsProps>; output?: Runner }) => Effect.sync(() => {
      if (!output || !isResolved(news)) return;
      const sharesChanged = news.sharedWith !== undefined &&
        JSON.stringify([...new Set(news.sharedWith)].sort()) !== JSON.stringify([...(output.sharedWith ?? [])].sort());
      if (sharesChanged || (news.customName !== undefined && news.customName.trim() !== (output.customName ?? "")) ||
          (news.visibility !== undefined && news.visibility !== output.visibility) ||
          (news.maxConcurrentTasks !== undefined && news.maxConcurrentTasks !== (output.maxConcurrentTasks ?? null)))
        return { action: "update" as const };
    }),
    reconcile: ({ news, olds }: { news: RuntimeSettingsProps; olds?: RuntimeSettingsProps }) => {
      const { runtime, ...settings } = news;
      const runtimeId = typeof runtime === "string" ? runtime : runtime.id as unknown as string;
      const oldId = typeof olds?.runtime === "string" ? olds.runtime : olds?.runtime?.id;
      const previous = oldId === runtimeId ? olds : undefined;
      return client.callAs(records.runtime)("UpdateAgentRuntime", { params: { runtimeId }, json: wireFields({
        ...settings,
        applyToMachine: settings.applyToMachine ?? (previous?.customName !== undefined && settings.customName === undefined ? previous.applyToMachine : undefined),
        customName: settings.customName ?? (previous?.customName !== undefined ? "" : undefined),
        maxConcurrentTasks: settings.maxConcurrentTasks === undefined && previous?.maxConcurrentTasks !== undefined
          ? null : settings.maxConcurrentTasks,
        sharedWith: settings.sharedWith ?? (previous?.sharedWith !== undefined ? [] : undefined),
      }) });
    },
    // The daemon owns the runtime. Removing the settings releases management.
    delete: () => Effect.void,
  };
}
