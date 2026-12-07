import * as Multica from "@distilled.cloud/multica";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { projectMemberRecord } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import type { Project } from "./Providers.ts";
import { id, userId, type MemberInput } from "./relationships.ts";

export type ProjectMemberProps = {
  /** The project: a `Project` resource or project ID. Changing it replaces the membership. */
  project: Project | string;
} & (
  | { /** A `WorkspaceMember` lookup or user ID. Changing it replaces the membership. */ member: MemberInput; userId?: never }
  | { member?: never; /** User ID. Changing it replaces the membership. */ userId: string }
);
type Member = typeof projectMemberRecord.Type;
export type ProjectMemberKey = Pick<Member, "projectId" | "userId">;

const roster = S.Struct({ members: S.Array(projectMemberRecord) });
const keyOf = (props: ProjectMemberProps) => ({ projectId: id(props.project), userId: userId(props.member ?? props.userId) });
const matches = (a: ProjectMemberKey, b: ProjectMemberKey) => a.projectId === b.projectId && a.userId === b.userId;

export function projectMemberLifecycle(client: MulticaClient) {
  const lookup = (key: ProjectMemberKey) =>
    client.sdkAs(roster)(Multica.getProjectMembers({ id: key.projectId }), { read: true }).pipe(
      Effect.map(({ members }) => members.find((member) => matches(member, key))),
      Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
    );
  const remove = (key: ProjectMemberKey) =>
    client.sdk(Multica.removeProjectMember({ id: key.projectId, userId: key.userId })).pipe(
      Effect.asVoid, Effect.catchIf((error) => error.status === 404, () => Effect.void),
    );
  return {
    lookup,
    read: ({ output, olds }: { output?: Member; olds?: ProjectMemberProps }) =>
      output ? lookup(output) : olds ? lookup(keyOf(olds)) : Effect.undefined,
    diff: ({ output, news }: { output?: Member; news: Input<ProjectMemberProps> }) => Effect.sync(() => {
      if (output && isResolved(news) && !matches(output, keyOf(news))) return { action: "replace" as const };
    }),
    reconcile: Effect.fn(function* ({ news, output }: { news: ProjectMemberProps; output?: Member }) {
      const key = keyOf(news);
      let member = yield* lookup(key);
      if (!member) {
        const { members } = yield* client.sdkAs(roster)(Multica.addProjectMembers({ id: key.projectId, user_ids: [key.userId] }));
        member = members.find((row) => matches(row, key));
        if (!member) return yield* new MulticaError({ message: "Updated project roster omitted the requested member" });
      }
      if (output && !matches(output, key)) yield* remove(output);
      return member;
    }),
    delete: ({ output }: { output: Member }) => remove(output),
  };
}
