import { expect, test } from "bun:test";
import { Stack } from "alchemy";
import * as Output from "alchemy/Output";
import { Effect } from "effect";
import { Agent, IssueView, Property, WorkspaceMember, makeClient, prompt, providers } from "../src/index.ts";
import { issueViewQuery } from "../src/issueViewQuery.ts";
import { propertyLifecycle } from "../src/property.ts";
import { runWithPlatform } from "./support.ts";

const server = (options: { loseCreate?: boolean; rows?: Record<string, unknown>[] } = {}) => {
  const state = { rows: options.rows ?? [] as Record<string, unknown>[], writes: [] as string[] };
  let lose = options.loseCreate ?? false;
  let ids = 0;
  const assign = (config: { options?: { id?: string }[] } | undefined) =>
    ({ options: config?.options?.map((option) => ({ id: option.id ?? "o" + ++ids, ...option })) });
  const fetch = async (url: URL, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === "GET" && url.pathname === "/api/properties") {
      expect(url.searchParams.get("include_archived")).toBe("true");
      return Response.json({ properties: state.rows, total: state.rows.length });
    }
    const row = state.rows.find((entry) => url.pathname.endsWith("/" + entry.id));
    if (init.method === "GET") return row ? Response.json(row) : Response.json({ error: "property not found" }, { status: 404 });
    state.writes.push(init.method + " " + url.pathname + " " + String(init.body));
    if (init.method === "POST") {
      const created = {
        id: "p" + (state.rows.length + 1), workspace_id: "w", position: 0, archived: false, archived_at: null,
        ...body, config: assign(body.config),
      };
      state.rows.push(created);
      if (lose) {
        lose = false;
        throw new Error("lost create response");
      }
      return Response.json(created, { status: 201 });
    }
    if (!row) return Response.json({ error: "property not found" }, { status: 404 });
    for (const option of body.config?.options ?? []) {
      if (!option.id) continue;
      expect((row.config as { options: { id: string }[] }).options.map((entry) => entry.id)).toContain(option.id);
    }
    Object.assign(row, body, body.config && { config: assign(body.config) },
      body.archived !== undefined && { archived_at: body.archived ? "now" : null });
    return Response.json(row);
  };
  return { state, service: propertyLifecycle(makeClient({ token: "test", workspaceId: "w", fetch })) };
};

const instanceId = "0123456789abcdef0123456789abcdef";
const severity = {
  name: " Severity ", type: "select" as const, icon: "circle-alert" as const,
  options: [{ name: "Critical", color: "D73A4A" }, { name: "Minor", color: "#8b949e" }],
};

test("a select property is recovered after a lost create, keeps option IDs, and archives on destroy", async () => {
  const { state, service } = server({ loseCreate: true });
  await Effect.runPromise(Effect.flip(service.reconcile({ instanceId, news: severity })));
  const created = await Effect.runPromise(service.reconcile({ instanceId, news: severity }));
  expect(created).toMatchObject({ id: "p1", name: "Severity", type: "select", icon: "circle-alert", description: "" });
  expect(state.writes.filter((write) => write.startsWith("POST"))).toHaveLength(1);
  expect(state.writes[0]).not.toContain("archived");

  const settled = await Effect.runPromise(service.reconcile({ instanceId, news: severity, output: created }));
  const writes = state.writes.length;
  expect(await Effect.runPromise(service.reconcile({ instanceId, news: severity, output: settled }))).toEqual(settled);
  expect(state.writes).toHaveLength(writes);

  const critical = settled.config.options!.find((option) => option.name === "Critical")!;
  const edited = await Effect.runPromise(service.reconcile({ instanceId, output: settled, news: {
    ...severity, description: "Impact", options: [{ name: "Major", color: "#f59e0b" }, { name: "critical", color: "#d73a4a" }],
  } }));
  expect(edited.config.options!.map((option) => option.name)).toEqual(["Major", "critical"]);
  expect(edited.config.options![1]!.id).toBe(critical.id);
  expect(state.writes.at(-1)).not.toContain('"type"');

  await Effect.runPromise(service.delete({ output: edited }));
  expect(state.writes.at(-1)).toBe('PATCH /api/properties/p1 {"archived":true}');
  expect(state.rows[0]).toMatchObject({ archived: true });
});

test("declaring an archived property's name restores it, and a different type is refused", async () => {
  const { state, service } = server({ rows: [{
    id: "old", workspace_id: "w", name: "Severity", type: "select", description: "", icon: "", position: 0,
    archived: true, archived_at: "then", config: { options: [{ id: "keep", name: "Critical", color: "#d73a4a" }] },
  }] });
  const restored = await Effect.runPromise(service.reconcile({ instanceId, news: severity }));
  expect(restored).toMatchObject({ id: "old", archived: false });
  expect(restored.config.options![0]!.id).toBe("keep");
  expect(state.writes.some((write) => write.startsWith("POST"))).toBe(false);

  state.rows[0]!.archived = true;
  const error = await Effect.runPromise(Effect.flip(service.reconcile({ instanceId: "other", news: { name: "severity", type: "text" } })));
  expect(error.message).toContain('an archived select property is already named "Severity"');
  const live = await Effect.runPromise(service.reconcile({ instanceId, news: severity }));
  const clash = await Effect.runPromise(Effect.flip(service.reconcile({ instanceId: "replacement", news: { name: "Severity", type: "number" } })));
  expect(live.archived).toBe(false);
  expect(clash.message).toContain('a select property is already named "Severity"');
});

test("changing the type replaces the property", async () => {
  const { service } = server();
  expect(await Effect.runPromise(service.diff({ olds: severity, news: { ...severity, type: "multi_select" } }))).toEqual({ action: "replace" });
  expect(await Effect.runPromise(service.diff({ olds: severity, news: { ...severity, name: "Impact" } }))).toBeUndefined();
});

const inStack = <A>(effect: Effect.Effect<A, never, any>) =>
  runWithPlatform(Effect.exit(effect.pipe(
    Effect.provideService(Stack, { name: "property", stage: "test", actions: {}, bindings: {}, resources: {} }),
    Effect.provide(providers({ token: "fixture", workspaceId: "workspace" })),
  )) as Effect.Effect<import("effect").Exit.Exit<A>>);
const value = async <A>(effect: Effect.Effect<A, never, any>) => {
  const exit = await inStack(effect);
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
};
const text = (output: unknown, attributes: Record<string, unknown>) =>
  runWithPlatform(Output.evaluate(output as Output.Output<string>, attributes).pipe(Effect.orDie) as Effect.Effect<string>);

const Severity = Property.Select("Severity", {
  name: "Severity",
  options: [{ name: "Critical", color: "#d73a4a" }, { name: "Minor", color: "#8b949e" }],
});
const Launch = Property.Date("Launch", { name: "Launch" });
const Estimate = Property.Number("Estimate", { name: "Estimate" });
const Shipped = Property.Checkbox("Shipped", { name: "Shipped" });
const Owner = Property.Member("Owner", { name: "Owner" });
const Notes = Property.Text("Notes", { name: "Notes" });
const deployed = {
  Severity: { id: "p1", name: "Severity", type: "select", config: { options: [
    { id: "o1", name: "Critical", color: "#d73a4a" }, { id: "o2", name: "Minor", color: "#8b949e" },
  ] } },
  Launch: { id: "p2", name: "Launch", type: "date", config: {} },
};

test("each constructor declares a property of its Multica type", async () => {
  const declared = await value(Effect.gen(function* () {
    return {
      severity: yield* Severity,
      tags: yield* Property.MultiSelect("Platforms", { name: "Platforms", options: [{ name: "iOS", color: "#000000" }] }),
      owner: yield* Owner,
      reviewers: yield* Property.Members("Reviewers", { name: "Reviewers" }),
      links: yield* Property.UrlList("Links", { name: "Links" }),
      aliases: yield* Property.TextList("Aliases", { name: "Aliases" }),
      site: yield* Property.Url("Site", { name: "Site" }),
    };
  }));
  expect(Object.fromEntries(Object.entries(declared).map(([key, property]) => [key, property.Props.type]))).toEqual({
    severity: "select", tags: "multi_select", owner: "actor", reviewers: "multi_actor",
    links: "multi_url", aliases: "multi_text", site: "url",
  });
  expect(declared.severity.Props).toMatchObject({ name: "Severity", options: [{ name: "Critical" }, { name: "Minor" }] });
});

test("a prompt describes a property's type and values, and names one option", async () => {
  // A resource answers any property, `then` included, so return it wrapped.
  const { agent } = await value(Effect.gen(function* () {
    return { agent: yield* Agent("Triage", {
      name: "Triage", runtimeId: "runtime",
      instructions: prompt`Set ${Severity} (${Property.option(Severity, "Critical")} for outages) and ${Launch}.`,
    }) };
  }));
  expect(Object.keys(Output.upstreamAny(agent.Props)).sort()).toEqual(["Launch", "Severity"]);
  expect(await text(agent.Props.instructions, deployed)).toBe(
    'Set the "Severity" property (ID p1; value: one of "Critical" (option ID o1), "Minor" (option ID o2))' +
      ' ("Critical" (option ID o1) for outages) and the "Launch" property (ID p2; value: a date, YYYY-MM-DD).',
  );
  const renamed = { ...deployed, Severity: { ...deployed.Severity, config: { options: [deployed.Severity.config.options[1]] } } };
  await expect(text(agent.Props.instructions, renamed)).rejects.toThrow('has no option "Critical"');
});

test("property filters encode each type's values in Multica's format", () => {
  // Alchemy resolves the references in a view's props before reconcile.
  const resolved = (id: string, type: string, options?: object[]) => ({ id, type, name: id, config: { options } }) as never;
  const severity = resolved("p1", "select", deployed.Severity.config.options);
  expect(issueViewQuery({
    propertyFilters: [
      Property.filter(severity as Property.Select<"Critical" | "Minor">, ["Critical", "__none__"]),
      Property.filter(resolved("p3", "number") as Property.Number, [2, { op: "gte", value: 3.5 }]),
      Property.filter(resolved("p4", "checkbox") as Property.Checkbox, [true]),
      Property.filter(resolved("p5", "actor") as Property.Member, ["u1", { userId: "u2" } as never]),
      Property.filter(resolved("p6", "text") as Property.Text, [{ op: "contains", value: "flaky" }]),
    ],
    advancedFilter: { type: "group", match: "any", children: [
      { type: "condition", ...Property.filter(severity as Property.Select<"Critical" | "Minor">, ["Minor"]), negated: true },
      { type: "condition", ...Property.filter(resolved("p2", "date") as Property.Date, [{ op: "before", value: "2027-01-01" }]) },
    ] },
  })).toEqual({
    propertyFilters: {
      p1: ["o1", "__none__"], p3: ["2", { op: "gte", value: "3.5" }], p4: ["true"],
      p5: ["member:u1", "member:u2"], p6: [{ op: "contains", value: "flaky" }],
    },
    advancedFilter: { type: "group", match: "any", children: [
      { type: "condition", field: "property:p1", values: ["o2"], negated: true },
      { type: "condition", field: "property:p2", values: [{ op: "before", value: "2027-01-01" }] },
    ] },
  });
  expect(() => issueViewQuery({ propertyFilters: [{ property: severity, values: ["Major"] }] })).toThrow(
    'Its options are "Critical", "Minor".',
  );
  expect(issueViewQuery({ propertyFilters: { raw: ["x"] } })).toEqual({ propertyFilters: { raw: ["x"] } });
});

test("the declaration's type carries the property type and option names", () => {
  Property.option(Severity, "Minor");
  // @ts-expect-error "Major" is not one of Severity's options.
  Property.option(Severity, "Major");
  // @ts-expect-error A date property has no options.
  Property.option(Launch, "Minor");
  // @ts-expect-error A select property needs options.
  Property.Select("Bad", { name: "Bad" });
  // @ts-expect-error A text property takes no options.
  Property.Text("Bad", { name: "Bad", options: [{ name: "x", color: "#000000" }] });
  Property.filter(Severity, ["Critical", "__none__"]);
  // @ts-expect-error "Major" is not one of Severity's options.
  Property.filter(Severity, ["Major"]);
  Property.filter(Estimate, [3, { op: "lt", value: 8 }]);
  // @ts-expect-error A number filter takes numbers.
  Property.filter(Estimate, ["3"]);
  // @ts-expect-error A number filter has no contains.
  Property.filter(Estimate, [{ op: "contains", value: 3 }]);
  Property.filter(Shipped, [false]);
  // @ts-expect-error A checkbox filter takes booleans.
  Property.filter(Shipped, ["yes"]);
  Property.filter(Owner, [WorkspaceMember.lookup({ email: "ada@example.com" })]);
  Property.filter(Notes, [{ op: "contains", value: "flaky" }]);
  // @ts-expect-error Text has no before.
  Property.filter(Notes, [{ op: "before", value: "2027-01-01" }]);
  IssueView("Critical", { name: "Critical", query: { propertyFilters: [Property.filter(Severity, ["Critical"])] } });
});
