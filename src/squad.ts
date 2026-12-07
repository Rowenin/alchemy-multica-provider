import { Effect } from "effect";
import { api } from "./Api.ts";
import type { MulticaClient } from "./Client.ts";
import { lifecycle, mapInputs, sameText } from "./lifecycle.ts";
import { squadInput, type SquadProps } from "./relationships.ts";

export function squadLifecycle(client: MulticaClient) {
  const squads = api(client).squads;
  const create = Effect.fn(function* ({ instructions, handoffMode, ...props }: ReturnType<typeof squadInput>) {
    const squad = yield* squads.create(props);
    if (instructions === undefined && handoffMode === undefined) return squad;
    return yield* squads.update(squad.id, { instructions, handoffMode });
  });
  const service = lifecycle(mapInputs({ ...squads, create }, squadInput), () => squads.listPage(), {
    client, type: "Multica.Squad", noun: "squad", creator: (row) => row.creatorId,
    matches: (props: { name: string }) => (row) => sameText(row.name, props.name),
  });
  return {
    ...service,
    reconcile: (args: Parameters<typeof service.reconcile>[0] & { olds?: SquadProps }) =>
      service.reconcile({
        ...args,
        news: {
          ...args.news,
          instructions: args.news.instructions ?? (args.olds?.instructions !== undefined ? "" : undefined),
          handoffMode: args.news.handoffMode ?? (args.olds?.handoffMode !== undefined ? "leader" : undefined),
        },
      }),
  };
}
