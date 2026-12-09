import { expect } from "bun:test";
import { Effect, Schema as S } from "effect";
import * as Multica from "../../src/index.ts";
import { propertyRecord } from "../../src/Api.ts";
import { live, makeLive } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live)("property: create, keep option IDs, replace on type, archive", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const get = (id: string) => client.request("GET", "/api/properties/" + encodeURIComponent(id)).pipe(Effect.flatMap(S.decodeUnknownEffect(propertyRecord)));
    yield* stack.destroy();
    // Property names are at most 32 characters.
    const name = ("t-" + stack.stage).slice(0, 26) + "-prop";

    const created = yield* stack.deploy(Multica.Property.Select("Property", {
      name, options: [{ name: "One", color: "#3478b9" }],
    }));
    const one = created.config.options![0]!.id;

    const updated = yield* stack.deploy(Multica.Property.Select("Property", {
      name, description: "edited",
      options: [{ name: "Two", color: "#b93434" }, { name: "One", color: "#3478b9" }],
    }));
    expect(updated.id).toBe(created.id);
    expect((yield* get(created.id)).config.options!.map((option) => option.id)).toContain(one);

    const replaced = yield* stack.deploy(Multica.Property.Number("Property", { name: name + "2" }));
    expect(replaced.id).not.toBe(created.id);
    expect((yield* get(created.id)).archived).toBe(true);

    yield* stack.destroy();
    expect((yield* get(replaced.id)).archived).toBe(true);
  }),
  { timeout: 120_000 },
);
