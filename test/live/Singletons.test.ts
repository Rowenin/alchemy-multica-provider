import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

const wakeups = S.Array(S.Struct({ rule: S.String, enabled: S.Boolean, instruction: S.String }));
const runtimes = S.Array(S.Struct({ id: S.String, custom_name: S.NullishOr(S.String) }));

test.provider.skipIf(!live)("system wakeup: set an instruction, restore it, release on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const rule = Effect.map(client.runAs(wakeups)(Api.listWorkspaceSystemWakeups, {}), (rows) => rows.find((row) => row.rule === "child_done")!);
    const original = yield* rule;
    yield* stack.destroy();

    yield* stack.deploy(Multica.SystemWakeup("Wakeup", { rule: "child_done", instruction: "Live test instruction." }));
    expect((yield* rule).instruction).toBe("Live test instruction.");

    yield* stack.deploy(
      Multica.SystemWakeup("Wakeup", { rule: "child_done", enabled: original.enabled, instruction: original.instruction }),
    );
    yield* stack.destroy();
    expect(yield* rule).toMatchObject({ enabled: original.enabled, instruction: original.instruction });
  }),
  { timeout: 60_000 },
);

test.provider.skipIf(!live)("default workflow: edit the description, restore it, release on destroy", (stack) =>
  Effect.gen(function* () {
    const workflows = Multica.api(yield* Multica.Client).issueWorkflows;
    const current = Effect.map(workflows.listPage(), (rows) => rows.find((row) => row.isDefault)!);
    const original = (yield* current).description ?? "";
    yield* stack.destroy();

    yield* stack.deploy(Multica.DefaultIssueWorkflow("Default", { description: "Live test description." }));
    expect((yield* current).description).toBe("Live test description.");

    yield* stack.deploy(Multica.DefaultIssueWorkflow("Default", { description: original }));
    yield* stack.destroy();
    expect((yield* current).description ?? "").toBe(original);
  }),
  { timeout: 60_000 },
);

test.provider.skipIf(!live)("issue view preference: order a project's view bar, release on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    yield* stack.destroy();
    const name = named(stack.stage, "preference");
    const deployed = yield* stack.deploy(
      Effect.gen(function* () {
        const project = yield* Multica.Project("Project", { title: name });
        const view = yield* Multica.IssueView("View", { name, scope: "project", project });
        yield* Multica.IssueViewPreference("Preference", { scope: "project", project, order: [view] });
        return { projectId: project.id, viewId: view.id };
      }),
    );
    const prefs = yield* client.run(Api.getIssueViewPreference, { scope_type: "project", scope_id: deployed.projectId });
    expect(JSON.stringify(prefs)).toContain(`view:${deployed.viewId}`);
    yield* stack.destroy();
  }),
  { timeout: 90_000 },
);

test.provider.skipIf(!live || !runtimeId)("runtime settings: rename a runtime, clear the name, release on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const customName = Effect.map(client.runAs(runtimes)(Api.listRuntimes, {}), (rows) => rows.find((row) => row.id === runtimeId)?.custom_name ?? null);
    const original = yield* customName;
    yield* stack.destroy();

    yield* stack.deploy(Multica.RuntimeSettings("Settings", { runtime: runtimeId!, customName: named(stack.stage, "runtime") }));
    expect(yield* customName).toBe(named(stack.stage, "runtime"));

    yield* stack.deploy(
      Multica.RuntimeSettings("Settings", { runtime: runtimeId!, ...(original ? { customName: original } : {}) }),
    );
    yield* stack.destroy();
    expect(yield* customName).toBe(original);
  }),
  { timeout: 60_000 },
);
