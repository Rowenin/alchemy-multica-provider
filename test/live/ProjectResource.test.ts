import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named } from "./support.ts";

const { test } = makeLive();

const resources = S.Struct({ resources: S.Array(S.Struct({ id: S.String, label: S.NullishOr(S.String) })) });

test.provider.skipIf(!live)("project resource: attach a repository, relabel, detach", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const list = (id: string) => client.runAs(resources)(Api.listProjectResources, { projectId: id });
    yield* stack.destroy();
    const declare = (label: string) =>
      Effect.gen(function* () {
        const project = yield* Multica.Project("Project", { title: named(stack.stage, "project-resource") });
        const repository = yield* Multica.ProjectRepository("Repository", {
          project, url: "https://github.com/octocat/Hello-World", label,
        });
        return { projectId: project.id, repositoryId: repository.id };
      });

    const first = yield* stack.deploy(declare("Upstream"));
    expect((yield* list(first.projectId)).resources.find((row) => row.id === first.repositoryId)?.label).toBe("Upstream");

    const second = yield* stack.deploy(declare("Mirror"));
    expect(second.repositoryId).toBe(first.repositoryId);
    expect((yield* list(first.projectId)).resources.find((row) => row.id === first.repositoryId)?.label).toBe("Mirror");

    yield* stack.deploy(Multica.Project("Project", { title: named(stack.stage, "project-resource") }));
    expect((yield* list(first.projectId)).resources.some((row) => row.id === first.repositoryId)).toBe(false);

    yield* stack.destroy();
  }),
  { timeout: 120_000 },
);
