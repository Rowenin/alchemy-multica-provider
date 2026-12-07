import * as Multica from "@distilled.cloud/multica";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { api, records, wireFields, type RuntimeProfileProps } from "./Api.ts";
import type { MulticaClient, MulticaError } from "./Client.ts";
import type { Runtime } from "./Providers.ts";
import { lifecycle, sameText } from "./lifecycle.ts";
import { id } from "./relationships.ts";

type Client = MulticaClient;
type Profile = typeof records.runtimeProfile.Type;
type Runner = typeof records.runtime.Type;

export function runtimeProfileLifecycle(client: Client) {
  const profiles = <A>(f: (collection: ReturnType<ReturnType<typeof api>["runtimeProfiles"]>) => Effect.Effect<A, MulticaError>) =>
    Effect.flatMap(client.workspace, (workspaceId) => f(api(client).runtimeProfiles(workspaceId)));
  const service = lifecycle({
    get: (id: string) => profiles((p) => p.get(id)),
    create: (props: RuntimeProfileProps) => profiles((p) => p.create(props)),
    update: (id: string, { runtimeType, protocolFamily, ...mutable }: RuntimeProfileProps) =>
      profiles((p) => p.update(id, mutable)),
    remove: (id: string) => profiles((p) => p.remove(id)),
  }, () => profiles((p) => p.listPage()), {
    client, type: "Multica.RuntimeProfile", noun: "runtime profile", creator: (row) => row.createdBy,
    matches: (props: { displayName: string }) => (row) => sameText(row.displayName, props.displayName),
  });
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
  /** The runtime: a `Runtime` lookup or runtime ID. */
  runtime: Runtime | string;
  /** Display name that overrides the daemon's name. */
  customName?: string;
  /** Apply `customName` to every runtime on the same machine. */
  applyToMachine?: boolean;
  /** Tasks the runtime may run at once. `null` clears the limit. */
  maxConcurrentTasks?: number | null;
  /** `public` lets every workspace member use the runtime. */
  visibility?: "public" | "private";
  /** User IDs that may use a private runtime. */
  sharedWith?: string[];
}

export function runtimeSettingsLifecycle(client: Client) {
  const list = () => client.sdkAs(S.Array(records.runtime))(Multica.listRuntimes({}), { read: true });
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
      const runtimeId = id(runtime);
      const oldId = olds && id(olds.runtime);
      const previous = oldId === runtimeId ? olds : undefined;
      return client.sdkAs(records.runtime)(Multica.updateRuntime({ runtimeId, ...wireFields({
        ...settings,
        applyToMachine: settings.applyToMachine ?? (previous?.customName !== undefined && settings.customName === undefined ? previous.applyToMachine : undefined),
        customName: settings.customName ?? (previous?.customName !== undefined ? "" : undefined),
        maxConcurrentTasks: settings.maxConcurrentTasks === undefined && previous?.maxConcurrentTasks !== undefined
          ? null : settings.maxConcurrentTasks,
        sharedWith: settings.sharedWith ?? (previous?.sharedWith !== undefined ? [] : undefined),
      }) }));
    },
    // The daemon owns the runtime. Removing the settings releases management.
    delete: () => Effect.void,
  };
}
