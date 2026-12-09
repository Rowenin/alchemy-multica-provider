import { expect } from "bun:test";
import { Effect } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { expectGone, live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("issue view: create, rename, replace on scope change, delete", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const get = (id: string) => client.run(Api.getIssueView, { id });
    yield* stack.destroy();
    const name = named(stack.stage, "view");

    const created = yield* stack.deploy(
      Multica.IssueView("View", { name, query: { priorityFilters: ["urgent"] }, display: { viewMode: "list" } }),
    );
    expect(yield* get(created.id)).toMatchObject({ name, scope_type: "workspace" });

    const renamed = yield* stack.deploy(
      Multica.IssueView("View", { name: name + "-renamed", query: { priorityFilters: ["urgent"] }, display: { viewMode: "list" } }),
    );
    expect(renamed.id).toBe(created.id);
    expect(yield* get(created.id)).toMatchObject({ name: name + "-renamed" });

    const moved = yield* stack.deploy(
      Effect.gen(function* () {
        const project = yield* Multica.Project("Project", { title: name });
        return yield* Multica.IssueView("View", { name, scope: "project", project, display: { viewMode: "list" } });
      }),
    );
    expect(moved.id).not.toBe(created.id);
    yield* expectGone(get(created.id));

    yield* stack.destroy();
    yield* expectGone(get(moved.id));
  }),
  { timeout: 120_000 },
);
