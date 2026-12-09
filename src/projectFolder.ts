import * as Multica from "@distilled.cloud/multica";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { projectFolderListing, projectFolderRecord } from "./Api.ts";
import type { MulticaClient } from "./Client.ts";

export interface ProjectFolderProps {
  /** Folder name, unique in the workspace ignoring case. At most 64 characters. */
  name: string;
}

/** A project folder by ID or by name. */
export type ProjectFolderSelector = { id: string } | { name: string };

type Folder = typeof projectFolderRecord.Type;

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function projectFolderLifecycle(client: MulticaClient) {
  const listing = () => client.runAs(projectFolderListing)(Multica.listProjectFolders, {});
  const find = (selector: ProjectFolderSelector) =>
    listing().pipe(Effect.map(({ folders }) =>
      folders.find((folder) => "id" in selector ? folder.id === selector.id : sameName(folder.name, selector.name))));
  return {
    stables: ["id"] as "id"[],
    // alchemy-provider skill step 4: list returns only owned rows, and folders carry no marker.
    list: () => Effect.succeed([]),
    lookup: (selector: ProjectFolderSelector) => find(selector),
    read: ({ output, olds }: { output?: Folder; olds: ProjectFolderProps }) =>
      output
        ? find({ id: output.id })
        : find({ name: olds.name }).pipe(Effect.map((folder) => folder && Unowned(folder))),
    reconcile: Effect.fn(function* ({ news, output }: { news: ProjectFolderProps; output?: Folder }) {
      const current = output && (yield* find({ id: output.id }));
      if (!current) return yield* client.runAs(projectFolderRecord)(Multica.createProjectFolder, { name: news.name });
      if (current.name === news.name.trim()) return current;
      return yield* client.runAs(projectFolderRecord)(Multica.renameProjectFolder, { id: current.id, name: news.name });
    }),
    delete: ({ output }: { output: Folder }) =>
      client.run(Multica.deleteProjectFolder, { id: output.id }).pipe(
        Effect.asVoid, Effect.catchIf((error) => error.status === 404, () => Effect.void),
      ),
  };
}

/** Moves a project into `folderId`, or out of every folder when it is `null`, unless it is there already. */
export const fileProject = Effect.fn(function* (client: MulticaClient, projectId: string, folderId: string | null) {
  const { filed } = yield* client.runAs(projectFolderListing)(Multica.listProjectFolders, {});
  const current = filed.find((entry) => entry.projectId === projectId)?.folderId ?? null;
  if (current === folderId) return;
  yield* client.run(Multica.fileProject, { project_id: projectId, folder_id: folderId });
});
