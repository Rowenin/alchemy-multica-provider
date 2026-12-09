import { Effect, Schema as S } from "effect";
import { records } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";

/** Find a workspace member by exactly one of email, membership ID, or display name (case-insensitive). */
export type WorkspaceMemberSelector =
  | { email: string; id?: never; name?: never }
  | { id: string; email?: never; name?: never }
  | { name: string; email?: never; id?: never };

export const lookupWorkspaceMember = Effect.fn(function* (
  client: MulticaClient, selector: WorkspaceMemberSelector,
) {
  const fields = (["email", "id", "name"] as const).filter((key) => selector[key] !== undefined);
  const field = fields[0];
  const value = field && selector[field];
  if (fields.length !== 1 || !field || typeof value !== "string" || !value.trim())
    return yield* new MulticaError({ message: "Select a workspace member by exactly one nonempty email, id, or name." });
  const workspaceId = yield* client.workspace;
  const roster = yield* client.request("GET", "/api/workspaces/" + encodeURIComponent(workspaceId) + "/members", {
    headers: { "X-Client-Capabilities": "workspace-guests-v1" },
  }).pipe(Effect.flatMap((data) => S.decodeUnknownEffect(S.Array(records.workspaceMember))(data).pipe(
    Effect.mapError(() => new MulticaError({ message: "Unexpected Multica response", body: data })),
  )));
  const target = value.trim().toLowerCase();
  const matches = roster.filter((member) => member[field].trim().toLowerCase() === target);
  if (matches.length > 1)
    return yield* new MulticaError({ message: `Multiple workspace members match ${field} '${value}'. Select a unique membership ID.` });
  return matches[0];
});
