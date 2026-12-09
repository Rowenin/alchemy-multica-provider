import { expect } from "bun:test";
import { Effect } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { projectFolderListing } from "../../src/Api.ts";
import { live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("project folder: create, file a project, rename, unfile, delete", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const listing = client.runAs(projectFolderListing)(Api.listProjectFolders, {});
    yield* stack.destroy();
    const title = named(stack.stage, "foldered");
    const declare = (name: string, filed: boolean) =>
      Effect.gen(function* () {
        const folder = yield* Multica.ProjectFolder("Folder", { name });
        const project = yield* Multica.Project("Project", filed ? { title, folder } : { title });
        return { folderId: folder.id, projectId: project.id };
      });

    const first = yield* stack.deploy(declare(named(stack.stage, "folder"), true));
    let state = yield* listing;
    expect(state.folders.find((row) => row.id === first.folderId)?.name).toBe(named(stack.stage, "folder"));
    expect(state.filed).toContainEqual({ projectId: first.projectId, folderId: first.folderId });

    const second = yield* stack.deploy(declare(named(stack.stage, "renamed"), false));
    expect(second).toEqual(first);
    state = yield* listing;
    expect(state.folders.find((row) => row.id === first.folderId)?.name).toBe(named(stack.stage, "renamed"));
    expect(state.filed.some((row) => row.projectId === first.projectId)).toBe(false);

    yield* stack.destroy();
    expect((yield* listing).folders.some((row) => row.id === first.folderId)).toBe(false);
  }),
  { timeout: 120_000 },
);
