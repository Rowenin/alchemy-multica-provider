import { expect } from "bun:test";
import { Effect } from "effect";
import * as Multica from "../../src/index.ts";
import { expectGone, live, makeLive, named } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("runtime profile: create, update, replace on runtime type, delete", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const profiles = Multica.api(client).runtimeProfiles(yield* client.workspace);
    yield* stack.destroy();
    const displayName = named(stack.stage, "profile");

    const created = yield* stack.deploy(
      Multica.RuntimeProfile("Profile", { displayName, runtimeType: "codex", commandName: "codex", fixedArgs: ["--quiet"] }),
    );
    expect((yield* profiles.get(created.id)).fixedArgs).toEqual(["--quiet"]);

    const updated = yield* stack.deploy(
      Multica.RuntimeProfile("Profile", { displayName, runtimeType: "codex", commandName: "codex", description: "Live test" }),
    );
    expect(updated.id).toBe(created.id);
    expect((yield* profiles.get(created.id)).fixedArgs ?? []).toEqual([]);

    const replaced = yield* stack.deploy(
      Multica.RuntimeProfile("Profile", { displayName, runtimeType: "claude", commandName: "claude" }),
    );
    expect(replaced.id).not.toBe(created.id);
    yield* expectGone(profiles.get(created.id));

    yield* stack.destroy();
    yield* expectGone(profiles.get(replaced.id));
  }),
  { timeout: 120_000 },
);
