import { expect } from "bun:test";
import { Effect } from "effect";
import * as Multica from "../../src/index.ts";
import { expectGone, live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("project: create, update, archive, restore, delete", (stack) =>
  Effect.gen(function* () {
    const projects = Multica.api(yield* Multica.Client).projects;
    yield* stack.destroy();
    const title = named(stack.stage, "project");

    const created = yield* stack.deploy(
      Multica.Project("Project", { title, description: "Live test project", priority: "low" }),
    );
    const read = yield* projects.get(created.id);
    expect(read.priority).toBe("low");
    expect(read.description).toContain("Live test project");

    const updated = yield* stack.deploy(
      Multica.Project("Project", { title: title + "-renamed", status: "in_progress", priority: "low" }),
    );
    expect(updated.id).toBe(created.id);
    expect((yield* projects.get(created.id))).toMatchObject({ title: title + "-renamed", status: "in_progress" });

    const archived = yield* stack.deploy(
      Multica.Project("Project", { title: title + "-renamed", archived: true }),
    );
    expect(archived.archivedAt).toBeTruthy();
    const restored = yield* stack.deploy(Multica.Project("Project", { title: title + "-renamed", archived: false }));
    expect(restored.archivedAt ?? null).toBeNull();

    yield* stack.destroy();
    yield* expectGone(projects.get(created.id));
  }),
  { timeout: 120_000 },
);
