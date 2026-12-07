import { expect, test } from "bun:test";
import { runWithPlatform } from "./support.ts";
import { Stack } from "alchemy";
import { Effect } from "effect";
import { AutopilotCollaborator, IssueView, ProjectMember, SquadMember, WorkspaceMember, makeClient, providers } from "../src/index.ts";
import { lookupWorkspaceMember } from "../src/workspaceMember.ts";

test("look up a visible workspace member by email, membership ID, or unique name", async () => {
  const guest = { id: "membership-1", workspace_id: "ws", user_id: "user-1", role: "guest",
    name: "Sam Lee", email: "Sam@example.com", avatar_url: null, created_at: "today", project_ids: ["release"] };
  const roster = [guest];
  const client = makeClient({ token: "fixture", workspaceId: "ws", fetch: async (url, init) => {
    expect(url.pathname).toBe("/api/workspaces/ws/members");
    expect(new Headers(init.headers).get("X-Client-Capabilities")).toBe("workspace-guests-v1");
    return Response.json(roster);
  } });
  for (const selector of [{ email: " sam@example.com " }, { id: guest.id }, { name: "SAM LEE" }]) {
    expect(await Effect.runPromise(lookupWorkspaceMember(client, selector))).toMatchObject({
      id: guest.id, userId: guest.user_id, role: "guest", projectIds: ["release"],
    });
  }
  expect(await Effect.runPromise(lookupWorkspaceMember(client, { id: guest.user_id }))).toBeUndefined();
  expect(await Effect.runPromise(lookupWorkspaceMember(client, { name: "Sam" }))).toBeUndefined();
  roster.push({ ...guest, id: "membership-2", user_id: "user-2", email: "other@example.com" });
  expect((await Effect.runPromise(Effect.flip(lookupWorkspaceMember(client, { name: "sam lee" })))).message).toContain("Multiple");
  // @ts-expect-error Select exactly one field.
  const invalid = lookupWorkspaceMember(client, { email: guest.email, id: guest.id });
  expect((await Effect.runPromise(Effect.flip(invalid))).message).toContain("exactly one");
});

test("pass a workspace member lookup directly to relationship resources", async () => {
  await runWithPlatform(Effect.gen(function* () {
    const reviewer = WorkspaceMember.lookup({ email: "sam@example.com" });
    const access = yield* ProjectMember("Access", { project: "release", member: reviewer });
    const teammate = yield* SquadMember("Team", { squad: "s", member: reviewer });
    const editor = yield* AutopilotCollaborator("Editor", { autopilot: "a", member: reviewer });
    yield* IssueView("Queue", { name: "Queue", query: { assigneeFilters: [reviewer] } });
    expect(access.Props.member).toBe(reviewer);
    expect(teammate.Props.member).toBe(reviewer);
    expect(editor.Props.member).toBe(reviewer);
  }).pipe(
    Effect.provideService(Stack, { name: "members", stage: "test", actions: {}, bindings: {}, resources: {} }),
    Effect.provide(providers({ token: "fixture", workspaceId: "ws" })),
  ));
});
