import { expect, test } from "bun:test";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { projectLifecycle } from "../src/project.ts";
import { projectFolderLifecycle } from "../src/projectFolder.ts";

type Folder = { id: string; workspace_id: string; name: string };

const server = () => {
  const state = { folders: [] as Folder[], filed: [] as { project_id: string; folder_id: string }[], writes: [] as string[] };
  let project: Record<string, unknown> | undefined;
  const fetch = async (url: URL, init: RequestInit) => {
    const path = url.pathname;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === "GET") {
      if (path === "/api/project-folders") return Response.json({ folders: state.folders, filed: state.filed });
      if (path === "/api/projects") return Response.json({ projects: project ? [project] : [] });
      return Response.json(project);
    }
    state.writes.push(init.method + " " + path + (init.body ? " " + String(init.body) : ""));
    if (path === "/api/project-folders") {
      if (state.folders.some((folder) => folder.name.toLowerCase() === body.name.trim().toLowerCase()))
        return Response.json({ error: "a folder with that name already exists" }, { status: 409 });
      const folder = { id: "f" + (state.folders.length + 1), workspace_id: "w", name: body.name.trim() };
      state.folders.push(folder);
      return Response.json(folder, { status: 201 });
    }
    if (path === "/api/project-folders/file") {
      state.filed = state.filed.filter((entry) => entry.project_id !== body.project_id);
      if (body.folder_id) state.filed.push({ project_id: body.project_id, folder_id: body.folder_id });
      return Response.json(body);
    }
    if (path.startsWith("/api/project-folders/")) {
      const folder = state.folders.find((entry) => entry.id === path.split("/").pop());
      if (!folder) return Response.json({ error: "project folder not found" }, { status: 404 });
      if (init.method === "DELETE") {
        state.folders = state.folders.filter((entry) => entry !== folder);
        state.filed = state.filed.filter((entry) => entry.folder_id !== folder.id);
        return new Response(null, { status: 204 });
      }
      folder.name = body.name.trim();
      return Response.json(folder);
    }
    project = { ...project, ...body, id: "p", workspace_id: "w", status: "planned", priority: "none" };
    return Response.json(project);
  };
  return { state, client: makeClient({ token: "test", fetch }) };
};

test("a folder is created, renamed in place, reported unowned by name, and deleted", async () => {
  const { state, client } = server();
  const service = projectFolderLifecycle(client);
  const news = { name: "Planning" };
  expect(await Effect.runPromise(service.read({ olds: news }))).toBeUndefined();
  const created = await Effect.runPromise(service.reconcile({ news }));
  expect(created).toMatchObject({ id: "f1", workspaceId: "w", name: "Planning" });
  expect(await Effect.runPromise(service.read({ output: created, olds: news }))).toEqual(created);
  expect(Unowned.is(await Effect.runPromise(service.read({ olds: { name: " planning " } })))).toBe(true);
  expect(await Effect.runPromise(service.reconcile({ news, output: created }))).toEqual(created);
  const renamed = await Effect.runPromise(service.reconcile({ news: { name: "Plans" }, output: created }));
  expect(renamed).toMatchObject({ id: "f1", name: "Plans" });
  expect(await Effect.runPromise(service.lookup({ name: "PLANS" }))).toEqual(renamed);
  await Effect.runPromise(service.delete({ output: renamed }));
  await Effect.runPromise(service.delete({ output: renamed }));
  const conflict = { id: "f9", workspace_id: "w", name: "Taken" };
  state.folders.push(conflict);
  expect((await Effect.runPromise(Effect.flip(service.reconcile({ news: { name: "taken" } })))).status).toBe(409);
  expect(state.writes).toEqual([
    'POST /api/project-folders {"name":"Planning"}',
    'PATCH /api/project-folders/f1 {"name":"Plans"}',
    "DELETE /api/project-folders/f1",
    "DELETE /api/project-folders/f1",
    'POST /api/project-folders {"name":"taken"}',
  ]);
});

test("a project is filed in its folder, moved, and moved out when the prop is removed", async () => {
  const { state, client } = server();
  state.folders.push({ id: "a", workspace_id: "w", name: "A" }, { id: "b", workspace_id: "w", name: "B" });
  const service = projectLifecycle(client);
  const instanceId = "project";
  const filed = { title: "Roadmap", folder: "a" };
  const project = await Effect.runPromise(service.reconcile({ instanceId, news: filed }));
  expect(state.filed).toEqual([{ project_id: "p", folder_id: "a" }]);
  await Effect.runPromise(service.reconcile({ instanceId, output: project, olds: filed, news: filed }));
  const moved = { title: "Roadmap", folderId: "b" };
  await Effect.runPromise(service.reconcile({ instanceId, output: project, olds: filed, news: moved }));
  expect(state.filed).toEqual([{ project_id: "p", folder_id: "b" }]);
  await Effect.runPromise(service.reconcile({ instanceId, output: project, olds: moved, news: { title: "Roadmap" } }));
  expect(state.filed).toEqual([]);
  await Effect.runPromise(service.reconcile({ instanceId, output: project, olds: { title: "Roadmap" }, news: { title: "Roadmap" } }));
  const files = state.writes.filter((write) => write.startsWith("POST /api/project-folders/file"));
  expect(files).toEqual([
    'POST /api/project-folders/file {"project_id":"p","folder_id":"a"}',
    'POST /api/project-folders/file {"project_id":"p","folder_id":"b"}',
    'POST /api/project-folders/file {"project_id":"p","folder_id":null}',
  ]);
  expect(state.writes.some((write) => write.includes("folder_id") && !write.includes("/file"))).toBe(false);
});
