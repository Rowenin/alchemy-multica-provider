import { expect, test } from "bun:test";
import { runWithPlatform } from "./support.ts";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { parse as parseYaml } from "yaml";
import { api, makeClient, providers, Providers, Skill } from "../src/index.ts";
import { lifecycle } from "../src/lifecycle.ts";
import { skillLifecycle } from "../src/skill.ts";

test("registered providers include every managed resource", async () => {
  const registry = await runWithPlatform(
    Providers.pipe(Effect.provide(providers({ token: "test", workspaceId: "workspace" }))),
  );
  expect(Object.keys(registry.providers).sort()).toEqual(
    [
      "Agent",
      "AgentSkill",
      "Autopilot",
      "AutopilotCollaborator",
      "AutopilotScheduleTrigger",
      "AutopilotWebhookTrigger",
      "DefaultIssueWorkflow",
      "IssueStatus",
      "IssueView",
      "IssueViewPreference",
      "IssueWorkflow",
      "IssueWorkflowStep",
      "Label",
      "LabelAssignment",
      "McpServer",
      "Project",
      "ProjectFolder",
      "ProjectMember",
      "ProjectResource",
      "Property",
      "QuickAction",
      "Runtime",
      "RuntimeModel",
      "RuntimeProfile",
      "RuntimeSettings",
      "Skill",
      "Squad",
      "SquadMember",
      "SystemWakeup",
      "WorkspaceMember",
    ].map((name) => "Multica." + name),
  );
});

test("recover a lost create response, update the same UUID, and handle repeated deletion", async () => {
  const rows = new Map<string, object>();
  let creates = 0;
  const client = makeClient({
    token: "test",
    workspaceId: "workspace",
    fetch: async (url, init) => {
      expect(new Headers(init.headers).get("X-Workspace-ID")).toBe("workspace");
      const id = url.pathname.split("/").at(-1)!;
      if (init.method === "POST" || init.method === "PUT") {
        const key = init.method === "POST" ? String(++creates) : id;
        const row = { ...JSON.parse(String(init.body)), id: key, workspace_id: "workspace" };
        rows.set(key, row);
        if (creates === 1 && init.method === "POST") throw new Error("lost response");
        return Response.json(row);
      }
      if (id === "labels") return Response.json({ labels: Array.from(rows.values()) });
      if (!rows.has(id)) return new Response(null, { status: 404 });
      if (init.method === "DELETE") {
        rows.delete(id);
        return new Response(null, { status: 204 });
      }
      return Response.json(rows.get(id));
    },
  });
  const labels = api(client).labels;
  const service = lifecycle(labels, () => labels.listPage(), {
    client, type: "Multica.Label", noun: "label",
    matches: (props: { name: string }) => (row) => row.name === props.name,
  });
  const input = { news: { name: "bug", color: "#abcdef" }, instanceId: "instance" };
  await Effect.runPromise(Effect.flip(service.reconcile(input)));
  // A fresh create elsewhere never claims the label by its name.
  expect(await Effect.runPromise(service.read({ olds: input.news, instanceId: "other" }))).toBeUndefined();
  // The engine reads the interrupted instance again and gets the label back by name.
  const recovered = await Effect.runPromise(service.read({ olds: input.news, instanceId: "instance" }));
  expect(recovered).toMatchObject({ id: "1", name: "bug" });
  expect(JSON.stringify([...rows.values()])).not.toContain("alchemy:instance");
  const result = await Effect.runPromise(service.reconcile({ ...input, output: recovered }));
  expect(creates).toBe(1);
  expect(result.id).toBe("1");
  const changed = await Effect.runPromise(
    service.reconcile({ ...input, news: { ...input.news, name: "defect" }, output: result }),
  );
  expect(changed.name).toBe("defect");
  expect(await Effect.runPromise(service.lookup(result))).toEqual(changed);
  await Effect.runPromise(service.delete({ output: result }));
  await Effect.runPromise(service.delete({ output: result }));
  expect(
    await Effect.runPromise(service.read({ output: result, instanceId: "instance" })),
  ).toBeUndefined();
  expect(rows.size).toBe(0);
});

test("an authorization failure during refresh never causes a create or delete", async () => {
  const methods: string[] = [];
  const labels = api(
    makeClient({
      token: "fixture",
      fetch: async (_, init) => {
        methods.push(init.method!);
        return Response.json({ error: "forbidden" }, { status: 403 });
      },
    }),
  ).labels;
  const service = lifecycle(labels, () => labels.listPage(), {
    client: makeClient({ token: "fixture" }), type: "Multica.Label", noun: "label", matches: () => () => true,
  });
  const output = { id: "label", workspaceId: "workspace", name: "bug", color: "#abcdef" };
  const error = await Effect.runPromise(
    Effect.flip(service.reconcile({ news: output, output, instanceId: "instance" })),
  );
  expect(error.status).toBe(403);
  await Effect.runPromise(Effect.flip(service.delete({ output })));
  expect(methods).toEqual(["GET", "GET"]);
});

test("recover a remote skill after a lost refresh response and change its source in place", async () => {
  const refreshes: unknown[] = [];
  let creates = 0;
  let row: {
    id: string;
    workspace_id: string;
    name: string;
    description: string;
    config: object;
    content: string;
    files: { path: string; content: string }[];
    revision: number;
  } | undefined;
  const service = skillLifecycle(makeClient({
    token: "test",
    fetch: async (url, init) => {
      const path = url.pathname;
      if (init.method === "GET") {
        if (path === "/api/skills") return Response.json(row ? [row] : []);
        return Response.json(row);
      }
      if (path === "/api/skills") {
        creates++;
        row = {
          id: "same-id", workspace_id: "workspace", content: "", files: [], revision: 1,
          ...JSON.parse(String(init.body)),
        };
      } else if (path === "/api/skills/same-id/refresh" && row) {
        refreshes.push(row.config);
        row.name = "upstream-name";
        row.description = "Upstream description";
        row.content = "# Upstream";
        row.files = [{ path: "references/how.md", content: "Steps" }];
        row.revision++;
        if (refreshes.length === 1) throw new Error("lost response");
      } else if (path === "/api/skills/same-id" && row) {
        const { base_revision, ...patch } = JSON.parse(String(init.body));
        if (base_revision !== undefined) expect(base_revision).toBe(row.revision);
        row = { ...row, ...patch, revision: row.revision + 1 };
      } else {
        throw new Error(`Unexpected ${init.method} ${path}`);
      }
      return Response.json(row);
    },
  }));

  const news = { name: "managed-name", content: Skill.GitHub("github.com/owner/repo") };
  const instanceId = "instance";
  await Effect.runPromise(Effect.flip(service.reconcile({ news, instanceId })));
  expect(row?.name).toBe("upstream-name");
  const imported = await Effect.runPromise(service.reconcile({ news, instanceId }));
  expect(creates).toBe(1);
  expect(imported.name).toBe("managed-name");
  expect(imported.description).toBe("Upstream description");
  expect(row?.files.map((file) => file.path)).toEqual(["references/how.md"]);

  const updated = await Effect.runPromise(service.reconcile({
    news: { ...news, content: Skill.SkillSh("skills.sh/owner/repo/review") },
    instanceId,
    output: imported,
  }));
  expect(updated.id).toBe(imported.id);
  expect(refreshes.at(-1)).toMatchObject({
    origin: { type: "skills_sh", source_url: "https://skills.sh/owner/repo/review" },
  });

  const clawHub = await Effect.runPromise(service.reconcile({
    news: { ...news, content: Skill.ClawHub("clawhub.ai/owner/review") }, instanceId, output: updated,
  }));
  expect(clawHub.id).toBe(imported.id);
  expect(refreshes.at(-1)).toMatchObject({
    origin: { type: "clawhub", source_url: "https://clawhub.ai/owner/review" },
  });

  const inline = await Effect.runPromise(service.reconcile({
    news: { ...news, content: Skill.Inline("# Inline") },
    instanceId,
    output: updated,
  }));
  expect(inline.id).toBe(imported.id);
  expect(inline.content).toBe("# Inline");
  expect(inline.config).toEqual({});
  expect(row?.files).toEqual([]);
});

test("skill bundles update supporting files and inline front matter round-trips through YAML", async () => {
  const directory = mkdtempSync(join(tmpdir(), "multica-skill-"));
  try {
    const subdirectory = join(directory, "references");
    mkdirSync(subdirectory);
    writeFileSync(join(directory, "SKILL.md"), "# Review");
    writeFileSync(join(directory, ".hidden"), "hidden");
    const guide = join(subdirectory, "guide.md");
    writeFileSync(guide, "Guide");
    symlinkSync(guide, join(directory, "linked.md"));

    const writes: unknown[] = [];
    const service = skillLifecycle(makeClient({
      token: "test",
      fetch: async (url, init) => {
        if (init.method === "GET" && url.pathname === "/api/skills") return Response.json([]);
        const props = init.body ? JSON.parse(String(init.body)) : { name: "review" };
        if (init.body) writes.push(props);
        return Response.json({ id: "skill-id", workspace_id: "workspace", ...props });
      },
    }));
    const reconcile = (
      content: Parameters<typeof service.reconcile>[0]["news"]["content"],
      output?: Parameters<typeof service.reconcile>[0]["output"],
    ) =>
      Effect.runPromise(service.reconcile({
        news: { name: "review", content }, instanceId: "instance", output,
      }));
    const output = await reconcile(Skill.Folder(directory));
    expect(writes[0]).toMatchObject({
      content: "# Review", files: [{ path: "references/guide.md", content: "Guide" }],
    });
    rmSync(guide);
    const updated = await reconcile(Skill.Folder(directory), output);
    expect(writes[1]).toMatchObject({ content: "# Review", files: [] });

    const frontmatter = {
      name: "on",
      description: "Review: # checklist\nSecond line",
      metadata: { version: "1.0", date: "2026-12-06" },
      "allowed-tools": "Read Grep",
      "user-invocable": false,
    };
    const body = "# Review\n\nRead [the guide](references/guide.md).";
    const inline = await reconcile(Skill.Inline({
      frontmatter,
      body,
      files: { "references/guide.md": "Guide", "assets/report.md": "Report" },
    }), updated);
    const [, yaml, markdown] = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/.exec(inline.content!)!;
    expect(parseYaml(yaml, { version: "1.1" })).toEqual(frontmatter);
    expect(markdown).toBe(body);
    expect(writes[2]).toMatchObject({
      description: frontmatter.description,
      files: [
        { path: "assets/report.md", content: "Report" },
        { path: "references/guide.md", content: "Guide" },
      ],
    });
    await reconcile(Skill.Inline({ frontmatter, body }), inline);
    expect(writes[3]).toMatchObject({ files: [] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("runtime lookup resolves visible runners by ID, display name or provider and refuses ambiguity", async () => {
  const runtimes = [
    { id: "first", name: "host", custom_name: "Build host", provider: "codex", status: "offline" },
    { id: "second", name: "host", provider: "codex", status: "online", profile_id: "p", daemon_id: "d" },
  ];
  await runWithPlatform(
    Effect.gen(function* () {
      const registry = yield* Providers;
      const lookup = registry.get<import("../src/index.ts").Runtime>("Multica.Runtime")!.lookup!;
      expect((yield* lookup({ id: "second" }))?.name).toBe("host");
      expect((yield* lookup({ name: "Build host", provider: "codex" }))?.id).toBe("first");
      expect(yield* lookup({ profileId: "p", daemonId: "d" })).toMatchObject({ id: "second", status: "online" });
      expect(yield* lookup({ profileId: "p", daemonId: "other" })).toBeUndefined();
      expect(yield* lookup({ provider: "absent" })).toBeUndefined();
      expect((yield* Effect.flip(lookup({ provider: "codex" }))).message).toContain(
        "Multiple runtimes",
      );
    }).pipe(
      Effect.provide(
        providers({
          token: "fixture",
          workspaceId: "test",
          fetch: async (url, init) => {
            expect(init.method).toBe("GET");
            if (url.pathname === "/api/workspaces") return Response.json([{ id: "test", name: "Test", slug: "test" }]);
            expect(url.pathname).toBe("/api/runtimes");
            return Response.json(runtimes);
          },
        }),
      ),
    ),
  );
});
