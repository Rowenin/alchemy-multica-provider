import { expect } from "bun:test";
import { Effect } from "effect";
import * as Api from "@distilled.cloud/multica";
import * as Multica from "../../src/index.ts";
import { live, makeLive, named, runtimeId } from "./support.ts";

const { test } = makeLive();

test.provider.skipIf(!live || !runtimeId)("squad: create, update, add a member, archive on destroy", (stack) =>
  Effect.gen(function* () {
    const client = yield* Multica.Client;
    const squads = Multica.api(client).squads;
    const members = (id: string) => client.run(Api.listSquadMembers, { squadId: id });
    yield* stack.destroy();
    const name = named(stack.stage, "squad");
    const declare = (instructions: string, role: string) =>
      Effect.gen(function* () {
        const leader = yield* Multica.Agent("Leader", { name: name + "-leader", runtimeId: runtimeId! });
        const reviewer = yield* Multica.Agent("Reviewer", { name: name + "-reviewer", runtimeId: runtimeId! });
        const squad = yield* Multica.Squad("Squad", { name, leader, instructions, handoffMode: "direct" });
        const member = yield* Multica.SquadMember("Member", { squad, agent: reviewer, role });
        return { squadId: squad.id, reviewerId: reviewer.id, memberId: member.id };
      });

    const created = yield* stack.deploy(declare("Plan first.", "Review"));
    expect(yield* squads.get(created.squadId)).toMatchObject({ instructions: "Plan first.", handoffMode: "direct" });
    expect(JSON.stringify(yield* members(created.squadId))).toContain(created.reviewerId);

    const updated = yield* stack.deploy(declare("Plan, then build.", "Verify tests"));
    expect(updated.squadId).toBe(created.squadId);
    expect((yield* squads.get(created.squadId)).instructions).toBe("Plan, then build.");
    expect(JSON.stringify(yield* members(created.squadId))).toContain("Verify tests");

    yield* stack.destroy();
    expect((yield* squads.get(created.squadId)).archivedAt).toBeTruthy();
  }),
  { timeout: 120_000 },
);
