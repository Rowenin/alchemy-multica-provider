import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema } from "effect";
import { api, squadMemberRecord } from "./Api.ts";
import type { makeClient } from "./Client.ts";
import { membershipKey, type MembershipKey, type SquadMemberProps } from "./relationships.ts";

function sameMembership(a: MembershipKey, b: MembershipKey) {
  return a.squadId === b.squadId && a.memberType === b.memberType && a.memberId === b.memberId;
}
type Member = typeof squadMemberRecord.Type;

export function memberLifecycle(client: ReturnType<typeof makeClient>) {
  const lookup = (key: MembershipKey) =>
    client.callAs(Schema.Array(squadMemberRecord))("ListSquadMembers", { params: { id: key.squadId } }).pipe(
      Effect.map((rows) => rows.find((row) => sameMembership(row, key))),
      Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
    );
  const remove = (member: Member) =>
    client.call("RemoveSquadMember", {
      params: { id: member.squadId },
      json: { member_type: member.memberType, member_id: member.memberId },
    }).pipe(
      Effect.asVoid,
      Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
      Effect.catchIf((error) => error.status === 400 && member.memberType === "agent", (error) =>
        api(client).squads.get(member.squadId).pipe(Effect.flatMap((squad) =>
          squad.leaderId === member.memberId ? Effect.undefined : Effect.fail(error)
        )),
      ),
    );
  return {
    lookup,
    read: ({ output, olds }: { output?: Member; olds?: SquadMemberProps }) =>
      output ? lookup(output) : olds ? lookup(membershipKey(olds)) : Effect.undefined,
    diff: ({ news, output }: { news: Input<SquadMemberProps>; output?: Member }) => Effect.sync(() => {
      if (!output || !isResolved(news)) return;
      const key = membershipKey(news);
      if (!sameMembership(key, output))
        return { action: "replace" as const };
      if (output.role !== (news.role ?? "")) return { action: "update" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output }: { news: SquadMemberProps; output?: Member }) {
      const key = membershipKey(news);
      const params = { id: key.squadId };
      const json = { member_type: key.memberType, member_id: key.memberId, role: news.role ?? "" };
      let desired = yield* lookup(key);
      if (!desired) {
        desired = yield* client.callAs(squadMemberRecord)("AddSquadMember", { params, json });
      } else if (desired.role !== json.role) {
        desired = yield* client.callAs(squadMemberRecord)("UpdateSquadMemberRole", { params, json });
      }
      // A reference may resolve to a new ID only during apply.
      if (output && !sameMembership(key, output))
        yield* remove(output);
      return desired;
    }),
    delete: ({ output }: { output: Member }) => remove(output),
  };
}
