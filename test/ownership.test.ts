import { expect, test } from "bun:test";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { scheduleTriggerLifecycle } from "../src/autopilot.ts";
import { makeClient, type MulticaClient } from "../src/Client.ts";
import { lifecycle } from "../src/lifecycle.ts";
import { squadLifecycle } from "../src/squad.ts";
import { stageRecordsOf } from "../src/stageRecords.ts";

const run = Effect.runPromise;

type Row = Record<string, unknown> & { id: string };

/** A squad API that keeps rows in memory. */
const squadServer = (rows: Row[]) => {
  const writes: string[] = [];
  const fetch = async (url: URL, init: RequestInit) => {
    if (url.pathname === "/api/me") return Response.json({ id: "me" });
    const id = url.pathname.split("/")[3];
    if (init.method === "GET") return id ? Response.json(rows.find((row) => row.id === id)) : Response.json(rows);
    writes.push(`${init.method} ${url.pathname} ${init.body ?? ""}`);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === "POST") {
      const row = { id: "s" + (rows.length + 1), workspace_id: "w", leader_id: "a", creator_id: "me", ...body };
      rows.push(row);
      return Response.json(row);
    }
    const row = rows.find((entry) => entry.id === id)!;
    Object.assign(row, body);
    return Response.json(row);
  };
  return { writes, client: makeClient({ token: "test", workspaceId: "w", fetch }) };
};

/** The stage's records: an unfinished create of `interrupted`, and a created squad `s9`. */
const withStage = (client: MulticaClient, interrupted: string): MulticaClient => ({
  ...client,
  stage: stageRecordsOf(Effect.succeed([
    { resourceType: "Multica.Squad", fqn: "Team", logicalId: "Team", instanceId: interrupted, providerVersion: 0,
      status: "creating", downstream: [], bindings: [], namespace: undefined, props: { name: "Team" } },
    { resourceType: "Multica.Squad", fqn: "Ops", logicalId: "Ops", instanceId: "ops", providerVersion: 0,
      status: "created", downstream: [], bindings: [], namespace: undefined, props: { name: "Ops" },
      attr: { id: "s9", workspaceId: "w", name: "Ops", leaderId: "a" } },
  ] as never)),
});

const team = { name: "Team", leaderId: "a" };

test("an interrupted create is recovered by name, only from the token's user", async () => {
  const { client } = squadServer([
    { id: "s1", workspace_id: "w", name: "Team", leader_id: "a", creator_id: "someone-else" },
    { id: "s2", workspace_id: "w", name: "Team", leader_id: "a", creator_id: "me" },
  ]);
  const service = squadLifecycle(withStage(client, "interrupted"));
  expect(await run(service.read({ olds: team, instanceId: "interrupted" }))).toMatchObject({ id: "s2" });
  // A fresh create never claims a squad by its name: Multica allows duplicates.
  expect(await run(service.read({ olds: team, instanceId: "fresh" }))).toBeUndefined();
});

test("an interrupted create with several candidates fails instead of guessing", async () => {
  const { client, writes } = squadServer([
    { id: "s1", workspace_id: "w", name: "Team", leader_id: "a", creator_id: "me" },
    { id: "s2", workspace_id: "w", name: " Team ", leader_id: "a", creator_id: "me" },
  ]);
  const service = squadLifecycle(withStage(client, "interrupted"));
  const error = await run(Effect.flip(service.read({ olds: team, instanceId: "interrupted" })));
  expect(error.message).toContain("2 squads match it (s1, s2)");
  expect(writes).toEqual([]);
});

test("nuke lists only what the stage's records hold", async () => {
  const { client } = squadServer([
    { id: "s1", workspace_id: "w", name: "Team", leader_id: "a", creator_id: "me" },
    { id: "s9", workspace_id: "w", name: "Ops", leader_id: "a", creator_id: "me" },
  ]);
  expect((await run(squadLifecycle(withStage(client, "x")).list())).map((row) => row.id)).toEqual(["s9"]);
  // Outside a stack there are no records, so nothing is listed.
  expect(await run(squadLifecycle(client).list())).toEqual([]);
});

test("an update clears the marker an earlier version wrote, and writes none", async () => {
  const { client, writes } = squadServer([
    { id: "s1", workspace_id: "w", name: "Team", leader_id: "a", description: "Leads.\n[alchemy:instance=abc]" },
  ]);
  const service = squadLifecycle(client);
  const output = { id: "s1", workspaceId: "w", name: "Team", leaderId: "a" };
  const updated = await run(service.reconcile({ news: { ...team, description: "Leads." }, olds: team, output, instanceId: "abc" }));
  expect(updated.description).toBe("Leads.");
  const cleared = await run(service.reconcile({ news: team, olds: team, output, instanceId: "abc" }));
  expect(cleared.description).toBe("");
  expect(writes.join("\n")).not.toContain("alchemy:instance");
});

test("a unique name on a fresh create is reported as not ours, so the engine asks for --adopt", async () => {
  const rows = [{ id: "x", name: "Taken" }];
  const service = lifecycle({
    get: (id: string) => Effect.succeed(rows.find((row) => row.id === id)!),
    create: () => Effect.die("unexpected create"),
    update: () => Effect.die("unexpected update"),
    remove: () => Effect.void,
  }, () => Effect.succeed(rows), {
    client: makeClient({ token: "test" }), type: "Multica.Test", noun: "thing", unique: true,
    matches: (props: { name: string }) => (row) => row.name === props.name,
  });
  const found = await run(service.read({ olds: { name: "Taken" }, instanceId: "fresh" }));
  expect(found && Unowned.is(found)).toBe(true);
  expect(await run(service.read({ olds: { name: "Free" }, instanceId: "fresh" }))).toBeUndefined();
});

test("a trigger label stamped by an earlier version plans no update, and the next update clears it", async () => {
  const row = {
    id: "t", autopilot_id: "p", kind: "schedule", enabled: true, has_signing_secret: false,
    label: "Nightly [alchemy:instance=abc]", cron_expression: "0 3 * * *", timezone: "UTC",
  };
  const patches: unknown[] = [];
  const service = scheduleTriggerLifecycle(makeClient({ token: "test", fetch: async (_, init) => {
    if (init.method === "GET") return Response.json({ triggers: [row] });
    patches.push(JSON.parse(String(init.body)));
    Object.assign(row, JSON.parse(String(init.body)));
    return Response.json(row);
  } }));
  const news = { autopilot: "p", label: "Nightly", cronExpression: "0 3 * * *" };
  const output = { id: "t", autopilotId: "p", kind: "schedule", enabled: true, hasSigningSecret: false,
    label: row.label, cronExpression: row.cron_expression, timezone: "UTC" };
  expect(await run(service.diff({ news, output, instanceId: "abc", olds: news }))).toBeUndefined();
  expect(await run(service.diff({ news: { ...news, enabled: false }, output, instanceId: "abc", olds: news })))
    .toEqual({ action: "update" });
  const updated = await run(service.reconcile({ news: { ...news, enabled: false }, output, olds: news, instanceId: "abc" }));
  expect(updated.label).toBe("Nightly");
  expect(patches).toEqual([{ label: "Nightly", enabled: false }]);
});
