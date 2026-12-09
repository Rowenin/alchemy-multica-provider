import { expect, test } from "bun:test";
import { runWithPlatform } from "./support.ts";
import { Stack } from "alchemy";
import { ProjectDirectory, ProjectRepository, providers } from "../src/index.ts";
import { Effect } from "effect";
import { makeClient } from "../src/Client.ts";
import { projectLifecycle } from "../src/project.ts";
import { attachmentLifecycle } from "../src/projectResource.ts";

test("switch workflow, remove members and unsubscribe without replacing the project", async () => {
  const writes: string[] = [];
  let row: Record<string, unknown> | undefined;
  const service = projectLifecycle(makeClient({ token: "test", fetch: async (url, init) => {
    const path = url.pathname;
    if (init.method === "GET") {
      if (path === "/api/projects") return Response.json({ projects: row ? [row] : [] });
      return Response.json(row);
    }
    writes.push(init.method + " " + path);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path === "/api/projects") {
      expect(body.workflow_id).toBe("first");
      row = { ...body, id: "p", workspace_id: "w", status: "planned", priority: "none" };
    } else if (path.endsWith("/workflow")) {
      expect(body).toEqual({ workflow_id: "second", status_mapping: { backlog: "todo" }, dry_run: false });
      row!.workflow_id = body.workflow_id;
      return Response.json({ project: row });
    } else if (path === "/api/projects/p") {
      expect(body).not.toHaveProperty("workflow_id");
      Object.assign(row!, body);
    }
    return Response.json(row);
  } }));
  const news = { title: "Roadmap", workflow: "first", memberIds: ["reviewer"], visibility: "private" as const, subscribed: true };
  const instanceId = "project";
  const created = await Effect.runPromise(service.reconcile({ news, instanceId }));
  expect(await Effect.runPromise(service.read({ instanceId, olds: news }))).toEqual(created);
  const updated = await Effect.runPromise(service.reconcile({
    instanceId, output: created, olds: news, news: {
      ...news, memberIds: [], workflow: "second", subscribed: false, statusMapping: { backlog: "todo" },
    },
  }));
  expect(updated).toMatchObject({ id: "p", workflowId: "second" });
  expect(writes).toEqual([
    "POST /api/projects", "PUT /api/projects/p/subscription", "PUT /api/projects/p", "POST /api/projects/p/workflow",
    "DELETE /api/projects/p/members/reviewer", "DELETE /api/projects/p/subscription",
  ]);
});

test("recover a directory attachment after a lost create response and edit its ref in place", async () => {
  let row: Record<string, unknown> | undefined;
  let creates = 0;
  const service = attachmentLifecycle(makeClient({ token: "test", fetch: async (_, init) => {
    if (init.method === "GET") return Response.json({ resources: row ? [row] : [] });
    if (init.method === "DELETE") {
      const status = row ? 204 : 404;
      row = undefined;
      return new Response(null, { status });
    }
    const body = JSON.parse(String(init.body));
    if (init.method === "POST") {
      creates++;
      expect(body.resource_ref).toEqual({ local_path: "/src", daemon_id: "d", execution_mode: "worktree" });
      row = { ...body, workspace_id: "w", project_id: "p", id: "dir", position: 0 };
      throw new Error("lost response");
    }
    Object.assign(row!, body);
    return Response.json(row);
  } }));
  const news = { project: "p", resourceType: "local_directory" as const, resourceRef: { localPath: "/src", daemonId: "d", executionMode: "worktree" as const } };
  await Effect.runPromise(Effect.flip(service.reconcile({ news })));
  const output = await Effect.runPromise(service.reconcile({ news }));
  const updated = await Effect.runPromise(service.reconcile({
    news: { ...news, resourceRef: { ...news.resourceRef, localPath: "/new" } }, output,
  }));
  expect(creates).toBe(1);
  expect(updated).toMatchObject({ id: "dir", resourceRef: { localPath: "/new" } });
  await Effect.runPromise(service.delete({ output: updated }));
  await Effect.runPromise(service.delete({ output: updated }));
});

test("flat stack declarations preserve attachment identity and nested Multica fields", async () => {
  const [repository, directory] = await runWithPlatform(Effect.gen(function* () {
    const repo = yield* ProjectRepository("Source", {
      project: "p", url: "https://github.com/acme/app", ref: "v2", defaultBranchHint: "main",
      label: "Source", position: 0,
    });
    const dir = yield* ProjectDirectory("Checkout", {
      project: "p", daemonId: "d", localPath: "/src", executionMode: "worktree",
      label: "Checkout", refLabel: "Legacy name", position: 1,
    });
    return [repo, dir] as const;
  }).pipe(
    Effect.provideService(Stack, { name: "test", stage: "test", actions: {}, bindings: {}, resources: {} }),
    Effect.provide(providers({ token: "test", workspaceId: "w" })),
  ));
  expect(repository.Type).toBe("Multica.ProjectResource");
  expect(repository.LogicalId).toBe("Source");
  expect(repository.Props).toEqual({
    project: "p", label: "Source", position: 0, resourceType: "github_repo",
    resourceRef: { url: "https://github.com/acme/app", ref: "v2", defaultBranchHint: "main" },
  });
  expect(directory.Type).toBe("Multica.ProjectResource");
  expect(directory.LogicalId).toBe("Checkout");
  expect(directory.Props).toEqual({
    project: "p", label: "Checkout", position: 1, resourceType: "local_directory",
    resourceRef: { daemonId: "d", localPath: "/src", executionMode: "worktree", label: "Legacy name" },
  });
});
