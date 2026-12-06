import { afterEach, expect, test } from "bun:test";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { inMemoryState } from "alchemy/State";
import { Config, ConfigProvider, Effect, Layer, Redacted } from "effect";
import { Client, byStage, providers, type ClientOptions } from "../src/index.ts";
import { runWithPlatform } from "./support.ts";

const visible = [
  { id: "w-prod", name: "Acme", slug: "acme" },
  { id: "w-sandbox", name: "Sandbox", slug: "sandbox" },
  { id: "w-shared-1", name: "Shared", slug: "shared-1" },
  { id: "w-shared-2", name: "shared ", slug: "shared-2" },
];

let tokens: string[] = [];
const fetch = async (url: URL, init: RequestInit) => {
  tokens.push(new Headers(init.headers).get("Authorization") ?? "");
  expect(url.pathname).toBe("/api/workspaces");
  return Response.json(visible);
};

afterEach(() => {
  tokens = [];
});

const inStage = (stage: string, resources: Record<string, unknown> = {}) =>
  Layer.mergeAll(
    Layer.succeed(Stage, stage),
    Layer.succeed(Stack, { name: "app", stage, resources: {}, bindings: {}, actions: {} }),
    inMemoryState({ app: { [stage]: resources as never } }),
  );

const resolve = (
  options: ClientOptions,
  services?: Layer.Layer<any>,
  env: Record<string, string> = {},
) => {
  const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env }));
  return runWithPlatform(
    Effect.result(Effect.gen(function* () { return yield* (yield* Client).workspace; })).pipe(
      Effect.provide(providers({ fetch, ...options }).pipe(Layer.provide(services ? Layer.merge(services, environment) : environment))),
      Effect.provide(environment),
    ) as Effect.Effect<any, never, never>,
  ).then((result) => (result._tag === "Success" ? result.success : result.failure.message) as string);
};

test("select a workspace by UUID, id, slug or name, and fail on no match or several", async () => {
  expect(await resolve({ token: "t", workspace: "w-sandbox" })).toBe("w-sandbox");
  expect(await resolve({ token: "t", workspace: { id: "w-prod" } })).toBe("w-prod");
  expect(await resolve({ token: "t", workspace: { slug: "SANDBOX" } })).toBe("w-sandbox");
  expect(await resolve({ token: "t", workspace: { name: "acme" } })).toBe("w-prod");
  expect(await resolve({ token: "t", workspaceId: "w-prod" })).toBe("w-prod");
  expect(await resolve({ token: "t", workspace: { slug: "missing" } })).toContain('no workspace visible to this token has slug "missing"');
  expect(await resolve({ token: "t", workspace: { name: "Shared" } })).toContain('2 workspaces have name "Shared"');
  expect(await resolve({ token: "t" })).toContain("can see 4 workspaces");
  expect(await resolve({ token: "t", workspace: { id: "w-prod", slug: "acme" } })).toContain("exactly one");
  // @ts-expect-error A selector is a string or an object.
  expect(await resolve({ token: "t", workspace: ["w-prod"] })).toContain("UUID, { id }, { slug } or { name }");
});

test("the function form receives the stage, and byStage falls back to its default", async () => {
  const seen: string[] = [];
  const workspace = (stage: string) => {
    seen.push(stage);
    return stage === "prod" ? { slug: "acme" } : Effect.succeed({ slug: "sandbox" });
  };
  expect(await resolve({ token: "t", workspace }, inStage("prod"))).toBe("w-prod");
  expect(await resolve({ token: "t", workspace }, inStage("live_jdoe"))).toBe("w-sandbox");
  expect(seen).toEqual(["prod", "live_jdoe"]);
  const mapped = byStage({ prod: { slug: "acme" }, default: { slug: "sandbox" } });
  expect(await resolve({ token: "t", workspace: mapped }, inStage("prod"))).toBe("w-prod");
  expect(await resolve({ token: "t", workspace: mapped }, inStage("pr-12"))).toBe("w-sandbox");
  expect(await resolve({ token: "t", workspace: byStage({ prod: "w-prod" }) }, inStage("dev"))).toContain(
    'no workspace for stage "dev"',
  );
  expect(await resolve({ token: "t", workspace })).toContain("needs a stage");
});

test("a workspace set in code must agree with MULTICA_WORKSPACE_ID", async () => {
  const env = { MULTICA_TOKEN: "from-env", MULTICA_WORKSPACE_ID: "w-prod" };
  expect(await resolve({ token: "t", workspace: { slug: "sandbox" } }, inStage("live_jdoe"), env)).toContain(
    "but MULTICA_WORKSPACE_ID is w-prod",
  );
  expect(await resolve({ token: "t", workspace: { slug: "acme" } }, inStage("prod"), env)).toBe("w-prod");
  expect(await resolve({}, undefined, env)).toBe("w-prod");
});

test("a stage stays in the workspace its resources were deployed into", async () => {
  const project = {
    resourceType: "Multica.Project", fqn: "Roadmap", logicalId: "Roadmap", instanceId: "i", providerVersion: 0,
    status: "created", downstream: [], bindings: [], namespace: undefined,
    attr: { id: "p", workspaceId: "w-prod", title: "Roadmap" },
  };
  const deployed = inStage("prod", { Roadmap: project });
  expect(await resolve({ token: "t", workspace: { slug: "acme" } }, deployed)).toBe("w-prod");
  expect(await resolve({ token: "t", workspace: { slug: "sandbox" } }, deployed)).toContain(
    "this stage's resources, such as Roadmap, are in workspace w-prod",
  );
  const other = { ...project, resourceType: "Other.Thing", attr: { workspaceId: "w-elsewhere" } };
  expect(await resolve({ token: "t", workspace: { slug: "sandbox" } }, inStage("prod", { Other: other }))).toBe("w-sandbox");
});

test("options left out fall back to the environment", async () => {
  const env = { MULTICA_TOKEN: "from-env", OTHER_TOKEN: "from-config" };
  expect(await resolve({ workspace: { slug: "acme" } }, undefined, env)).toBe("w-prod");
  expect(tokens).toEqual(["Bearer from-env"]);
  tokens = [];
  expect(await resolve({ token: Config.Redacted("OTHER_TOKEN"), workspace: { slug: "acme" } }, undefined, env)).toBe("w-prod");
  expect(await resolve({ token: Redacted.make("in-code"), workspace: { slug: "acme" } }, undefined, env)).toBe("w-prod");
  expect(tokens).toEqual(["Bearer from-config", "Bearer in-code"]);
});
