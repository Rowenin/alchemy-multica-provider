import { Effect, Option, Schema as S, Stream } from "effect";
import { MulticaError, type makeClient, type RequestOptions } from "./Client.ts";

type Http = ReturnType<typeof makeClient>;
export type Priority = "urgent" | "high" | "medium" | "low" | "none";
export interface LabelProps {
  name: string;
  color: string;
  description?: string;
  resourceType?: "issue" | "skill" | "agent";
}
export type ProjectAttachment = {
  label?: string | null;
  position?: number;
} & (
  | { resourceType: "github_repo"; resourceRef: { url: string; ref?: string; defaultBranchHint?: string } }
  | { resourceType: "local_directory"; resourceRef: {
      localPath: string; daemonId: string; label?: string; executionMode?: "in_place" | "worktree"
    } }
);

export interface ProjectInput {
  title: string;
  description?: string;
  icon?: string | null;
  visibility?: "private" | "workspace";
  memberIds?: string[];
  status?: "planned" | "in_progress" | "paused" | "completed" | "cancelled";
  priority?: Priority;
  leadType?: "member" | "agent" | null;
  leadId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}
export interface IssueInput {
  title: string;
  description?: string;
  status?: string;
  priority?: Priority;
  assigneeType?: "member" | "agent" | "squad";
  assigneeId?: string;
  projectId?: string;
  parentIssueId?: string;
  startDate?: string;
  dueDate?: string;
}
export interface AgentInput {
  name: string;
  runtimeId: string;
  description?: string;
  instructions?: string;
  avatarUrl?: string;
  model?: string;
  thinkingLevel?: string;
  serviceTier?: string;
  maxConcurrentTasks?: number;
  runtimeConfig?: Record<string, unknown>;
  customArgs?: string[];
  visibility?: "workspace" | "private";
  permissionMode?: "private" | "public_to";
  invocationTargets?: { targetType: "workspace" | "member" | "team"; targetId?: string }[];
  conversationStarters?: { label: string; prompt: string }[];
}
export interface SquadInput {
  name: string;
  leaderId: string;
  description?: string;
  avatarUrl?: string;
}
export interface SquadSettings {
  instructions?: string;
  handoffMode?: "leader" | "direct";
}
export interface SkillProps {
  name: string;
  description?: string;
  content?: string;
  config?: Record<string, unknown>;
  files?: { path: string; content: string }[];
}
export interface AutopilotInput {
  title: string;
  description?: string;
  projectId?: string;
  assigneeType?: "agent" | "squad";
  assigneeId: string;
  executionMode: "create_issue" | "run_only";
  issueTitleTemplate?: string;
  subscribers?: { userType: "member"; userId: string }[];
}
export interface IssueWorkflowInput {
  name: string;
  description?: string;
  steps?: {
    statusKey: string;
    handler?: {
      type: "none" | "agent" | "squad" | "member" | "project_lead" | "creator";
      id?: string;
    };
    instructions?: string;
    nextStatusKey?: string;
    backStatusKey?: string;
  }[];
}

const identity = {
  id: S.NonEmptyString,
  workspaceId: S.String,
  createdAt: S.optional(S.String),
  updatedAt: S.optional(S.String),
};
const optionalText = S.optional(S.NullOr(S.String));
const named = { ...identity, name: S.String, description: optionalText };
const titled = { ...identity, title: S.String, description: optionalText };
const archived = { archivedAt: optionalText };

// Map only the declared response fields. Opaque JSON and enum values retain
// their Multica spelling.
function wireKey(key: string) {
  return key.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase());
}

function recordSchema<const F extends S.Struct.Fields>(fields: F) {
  const keys = Object.fromEntries(Object.keys(fields).map((key) => [key, wireKey(key)]));
  return S.Struct(fields).pipe(S.encodeKeys(keys as { [K in keyof F]: string }));
}

const memberFields = {
  memberType: S.Literals(["member", "agent"]),
  memberId: S.String,
  role: S.String,
};
export const squadMemberRecord = recordSchema({
  ...memberFields, id: S.NonEmptyString, squadId: S.String, createdAt: S.String,
});

export const projectResourceRecord = recordSchema({
  ...identity, projectId: S.String, resourceType: S.Literals(["github_repo", "local_directory"]),
  resourceRef: S.Union([
    recordSchema({ url: S.String, ref: S.optional(S.String), defaultBranchHint: S.optional(S.String) }),
    recordSchema({ daemonId: S.String, localPath: S.String, label: S.optional(S.String),
      executionMode: S.optional(S.Literals(["in_place", "worktree"])) }),
  ]),
  label: optionalText, position: S.Number, createdBy: optionalText,
});

const labelRecord = recordSchema({
  ...named, color: S.String, resourceType: S.optional(S.String), usageCount: S.optional(S.Number),
});

export const records = {
  label: labelRecord,
  agent: recordSchema({
    ...named,
    ...archived,
    runtimeId: S.String,
    instructions: optionalText,
    model: optionalText,
    avatarUrl: optionalText,
    systemKey: optionalText,
  }),
  squad: recordSchema({
    ...named,
    ...archived,
    leaderId: S.String,
    handoffMode: S.optional(S.Literals(["leader", "direct"])),
    memberCount: S.optional(S.Number),
    memberPreview: S.optional(S.NullOr(S.Array(recordSchema(memberFields)))),
    creatorId: S.optional(S.String),
    archivedBy: optionalText,
    instructions: optionalText,
    avatarUrl: optionalText,
  }),
  project: recordSchema({
    ...titled,
    ...archived,
    archivedByType: optionalText,
    archivedById: optionalText,
    creatorId: optionalText,
    creatorType: optionalText,
    icon: optionalText,
    leadType: optionalText,
    lastActivityAt: optionalText,
    issueCount: S.optional(S.Number),
    doneCount: S.optional(S.Number),
    resourceCount: S.optional(S.Number),
    progress: S.optional(S.Struct({
      unit: S.String, scope: S.Number, completed: S.Number, started: S.Number,
      unstarted: S.Number, cancelled: S.Number, percent: S.Number,
    })),
    status: S.String,
    priority: S.String,
    visibility: optionalText,
    leadId: optionalText,
    workflowId: optionalText,
    startDate: optionalText,
    dueDate: optionalText,
  }),
  issue: recordSchema({
    ...titled,
    labels: S.optional(S.Array(labelRecord)),
    identifier: S.String,
    status: S.String,
    priority: S.String,
    projectId: optionalText,
    parentIssueId: optionalText,
    assigneeId: optionalText,
    assigneeType: optionalText,
    startDate: optionalText,
    dueDate: optionalText,
  }),
  skill: recordSchema({
    ...named,
    content: S.optional(S.String),
    config: S.optional(S.Unknown),
    revision: S.optional(S.Number),
  }),
  autopilot: recordSchema({
    ...titled,
    executionMode: S.String,
    assigneeId: S.String,
    status: S.String,
  }),
  issueWorkflow: recordSchema({ ...named, isDefault: S.Boolean }),
};

function field(value: unknown, key: string): unknown {
  if (value && typeof value === "object") return (value as Record<string, unknown>)[key];
}

const decode = <T>(schema: S.Decoder<T>, data: unknown, path: string) =>
  S.decodeUnknownEffect(schema)(data).pipe(
    Effect.mapError(
      () =>
        new MulticaError({
          message: "Unexpected Multica response for " + path,
        }),
    ),
  );

export function wireFields(fields: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      // These arrays contain Multica request objects. config and runtimeConfig
      // contain caller-defined keys, which must reach the server verbatim.
      if (key === "resourceRef" && value) return [wireKey(key), wireFields(value)];
      if (Array.isArray(value) && ["steps", "subscribers", "invocationTargets", "resources"].includes(key)) {
        return [wireKey(key), value.map(wireFields)];
      }
      return [wireKey(key), value];
    }),
  );
}

function collection<Props extends object, Update extends object = Partial<Props>>() {
  return <T extends { id: string }>(
    client: Http,
    path: string,
    schema: S.Decoder<T>,
    options: {
      listKey?: string;
      detailKey?: string;
      patch?: boolean;
      archive?: boolean;
      pageSize?: number;
    } = {},
  ) => {
    const itemPath = (id: string) => path + "/" + encodeURIComponent(id);
    const record = (result: unknown) => decode(schema, result, path);
    const listPage = (query?: RequestOptions["query"]) =>
      client
        .request("GET", path, {
          query:
            query &&
            Object.fromEntries(Object.entries(query).map(([key, value]) => [wireKey(key), value])),
        })
        .pipe(
          Effect.flatMap((data) =>
            decode(S.Array(schema), options.listKey ? field(data, options.listKey) : data, path),
          ),
        );
    return {
      listPage,
      list: (query?: RequestOptions["query"]) => {
        const size = options.pageSize;
        if (!size) return Stream.fromIterableEffect(listPage(query));
        return Stream.paginate(0, (offset) =>
          listPage({ ...query, limit: size, offset }).pipe(
            Effect.map(
              (page) =>
                [
                  page,
                  page.length < size ? Option.none() : Option.some(offset + page.length),
                ] as const,
            ),
          ),
        );
      },
      get: (id: string) =>
        client
          .request("GET", itemPath(id))
          .pipe(
            Effect.flatMap((data) =>
              record(options.detailKey ? field(data, options.detailKey) : data),
            ),
          ),
      create: (props: Props) =>
        client.request("POST", path, { json: wireFields(props) }).pipe(Effect.flatMap(record)),
      update: (id: string, props: Update) =>
        client
          .request(options.patch ? "PATCH" : "PUT", itemPath(id), { json: wireFields(props) })
          .pipe(Effect.flatMap(record)),
      remove: (id: string) =>
        client
          .request(
            options.archive ? "POST" : "DELETE",
            itemPath(id) + (options.archive ? "/archive" : ""),
          )
          .pipe(Effect.asVoid),
    };
  };
}

export const api = (client: Http) => ({
  agents: collection<AgentInput>()(client, "/api/agents", records.agent, { archive: true }),
  squads: collection<
    SquadInput,
    Partial<SquadInput> & SquadSettings
  >()(client, "/api/squads", records.squad),
  issues: collection<IssueInput & { labelIds?: string[] }, Partial<IssueInput>>()(client, "/api/issues", records.issue, {
    listKey: "issues",
    pageSize: 100,
  }),
  projects: collection<ProjectInput & { workflowId?: string | null; resources?: ProjectAttachment[] }, Partial<ProjectInput>>()(client, "/api/projects", records.project, {
    listKey: "projects", pageSize: 100,
  }),
  skills: collection<SkillProps, Partial<SkillProps> & { base_revision?: number }>()(
    client,
    "/api/skills",
    records.skill,
  ),
  labels: collection<LabelProps, Partial<Omit<LabelProps, "resourceType">>>()(
    client,
    "/api/labels",
    records.label,
    { listKey: "labels" },
  ),
  autopilots: collection<AutopilotInput>()(client, "/api/autopilots", records.autopilot, {
    listKey: "autopilots",
    detailKey: "autopilot",
    patch: true,
  }),
  issueWorkflows: collection<IssueWorkflowInput>()(
    client,
    "/api/issue-workflows",
    records.issueWorkflow,
    { listKey: "workflows", patch: true },
  ),
});
