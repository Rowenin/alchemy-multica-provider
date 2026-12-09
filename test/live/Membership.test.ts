import { expect } from "bun:test";
import { Effect } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, memberId, named, runtimeId } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live || !memberId)("project member: add to a private project, remove on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const members = (id: string) => client.run(Api.getProjectMembers, { id }).pipe(Effect.map(JSON.stringify));
    yield* stack.destroy();
    const project = yield* stack.deploy(
      Effect.gen(function* () {
        const project = yield* Multica.Project("Project", { title: named(stack.stage, "members"), visibility: "private" });
        yield* Multica.ProjectMember("Member", { project, userId: memberId! });
        return project;
      }),
    );
    expect(yield* members(project.id)).toContain(memberId!);
    yield* stack.deploy(Multica.Project("Project", { title: named(stack.stage, "members"), visibility: "private" }));
    expect(yield* members(project.id)).not.toContain(memberId!);
    yield* stack.destroy();
  }),
  { timeout: 90_000 },
);

test.provider.skipIf(!live || !memberId || !runtimeId)("autopilot collaborator: add, remove on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const detail = (id: string) => client.run(Api.getAutopilot, { id }).pipe(Effect.map(JSON.stringify));
    yield* stack.destroy();
    const title = named(stack.stage, "collaborator");
    const base = Effect.gen(function* () {
      const agent = yield* Multica.Agent("Agent", { name: title, runtimeId: runtimeId! });
      return yield* Multica.Autopilot("Autopilot", { title, executionMode: "create_issue", assignee: agent, status: "paused" });
    });
    const autopilot = yield* stack.deploy(
      Effect.gen(function* () {
        const autopilot = yield* base;
        yield* Multica.AutopilotCollaborator("Editor", { autopilot, memberId: memberId! });
        return autopilot;
      }),
    );
    expect(yield* detail(autopilot.id)).toContain(memberId!);
    yield* stack.deploy(base);
    expect(yield* detail(autopilot.id)).not.toContain(memberId!);
    yield* stack.destroy();
  }),
  { timeout: 90_000 },
);
