import * as Multica from "@distilled.cloud/multica";
import { Effect, Option, Schema as S, Stream } from "effect";
import { MulticaError, type MulticaClient, type RequestOptions, type SdkContext } from "./Client.ts";

type Http = MulticaClient;
export type Priority = "urgent" | "high" | "medium" | "low" | "none";
export type RuntimeProfileProps = {
  /** Name shown for the profile and the runtimes it defines. */
  displayName: string;
  /** Daemon that runs the profile. Changing it on a bound profile replaces the profile. */
  daemonId?: string;
  /** Executable the daemon launches, for example `claude` or `codex`. */
  commandName: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /** Arguments passed to the command on every launch. */
  fixedArgs?: string[];
  /** Whether daemons may register runtimes from this profile. */
  enabled?: boolean;
} & (
  | {
      /** Runtime kind, for example `claude`. Changing it replaces the profile. */
      runtimeType: string;
      /** Wire protocol the daemon speaks to the command. Changing it replaces the profile. */
      protocolFamily?: string;
    }
  | {
      /** Wire protocol the daemon speaks to the command. Changing it replaces the profile. */
      protocolFamily: string;
      /** Runtime kind, for example `claude`. Changing it replaces the profile. */
      runtimeType?: string;
    }
);

export interface LabelProps {
  /** Label text. */
  name: string;
  /** Hex color, for example `#3478b9`. */
  color: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /**
   * What the label applies to. Changing it replaces the label.
   * @default "issue"
   */
  resourceType?: "issue" | "skill" | "agent";
}
export type ProjectAttachment = {
  /** Display label for the attachment. `null` clears it. */
  label?: string | null;
  /** Sort position among the project's resources. */
  position?: number;
} & (
  | {
      /** Attachment kind. Changing it replaces the attachment. */
      resourceType: "github_repo";
      resourceRef: {
        /** Repository URL. */
        url: string;
        /** Branch, tag, or commit agents check out. */
        ref?: string;
        /** Default branch name, used when `ref` is unset. */
        defaultBranchHint?: string;
      };
    }
  | {
      /** Attachment kind. Changing it replaces the attachment. */
      resourceType: "local_directory";
      resourceRef: {
        /** Absolute path on the daemon's machine. */
        localPath: string;
        /** Daemon that owns the directory. */
        daemonId: string;
        /** Display label for the directory itself. */
        label?: string;
        /** Run in the directory itself, or in a git worktree created from it. */
        executionMode?: "in_place" | "worktree";
      };
    }
);

export interface ProjectInput {
  /** Project title. */
  title: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /** Emoji or icon name. `null` clears it. */
  icon?: string | null;
  /**
   * `workspace` lets every member see the project. `private` limits it to project members.
   * @default "workspace"
   */
  visibility?: "private" | "workspace";
  /** User IDs of the members of a private project. */
  memberIds?: string[];
  /** @default "planned" */
  status?: "planned" | "in_progress" | "paused" | "completed" | "cancelled";
  /** @default "none" */
  priority?: Priority;
  /** Kind of the project lead. `null` clears the lead. */
  leadType?: "member" | "agent" | null;
  /** User or agent ID of the project lead. */
  leadId?: string | null;
  /** Start date, `YYYY-MM-DD`. */
  startDate?: string | null;
  /** Due date, `YYYY-MM-DD`. */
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
type McpOAuth = false | {
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  callbackPort?: number;
  redirectUri?: string;
};

/** One entry in Multica's MCP server map, or the config of a shared McpServer. */
export type McpServerConfig = {
  enabled?: boolean;
  disabled?: boolean;
  timeout?: number;
} & (
  | {
      type?: "stdio" | "local";
      command: string | readonly [string, ...string[]];
      args?: readonly string[];
      env?: Record<string, string>;
      environment?: Record<string, string>;
      url?: never;
      headers?: never;
    }
  | {
      type?: "http" | "streamable-http" | "http_streamable" | "sse" | "remote";
      url: string;
      headers?: Record<string, string>;
      oauth?: McpOAuth;
      command?: never;
      args?: never;
      env?: never;
      environment?: never;
    }
);

/** mcpServers is the portable container. OpenCode also accepts mcp. */
export type AgentMcpConfig = {
  mcpServers?: Record<string, McpServerConfig>;
  mcp?: Record<string,
    | { type: "local"; command: readonly [string, ...string[]]; environment?: Record<string, string>; enabled?: boolean; timeout?: number }
    | { type: "remote"; url: string; headers?: Record<string, string>; oauth?: McpOAuth; enabled?: boolean; timeout?: number }
    | { type?: never; enabled: boolean; command?: never; url?: never }
  >;
};

export interface AgentInput {
  /** Agent name shown in Multica. */
  name: string;
  /** Runtime that runs the agent's tasks. */
  runtimeId: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /** System instructions the agent receives on every task. */
  instructions?: string;
  /** Avatar image URL. */
  avatarUrl?: string;
  /** Model ID the runtime should use. Unset uses the runtime's default. */
  model?: string;
  /** Reasoning effort, from the model's supported levels. */
  thinkingLevel?: string;
  /** Service tier, from the model's supported tiers. */
  serviceTier?: string;
  /**
   * Tasks the agent may run at once.
   * @default 6
   */
  maxConcurrentTasks?: number;
  /** Runtime-specific settings, passed through unchanged. */
  runtimeConfig?: Record<string, unknown>;
  /** Extra command-line arguments for the runtime. */
  customArgs?: string[];
  /**
   * Who can see the agent.
   * @default "private"
   */
  visibility?: "workspace" | "private";
  /** `private`: only the owner can invoke the agent. `public_to`: the `invocationTargets` allow-list can. */
  permissionMode?: "private" | "public_to";
  /** Who may invoke the agent when `permissionMode` is `public_to`. */
  invocationTargets?: { targetType: "workspace" | "member" | "team"; targetId?: string }[];
  /** Inline MCP server configuration. `null` clears it. */
  mcpConfig?: AgentMcpConfig | null;
  /** Composio toolkits the agent may use. Prefer `apps`. */
  composioToolkitAllowlist?: string[] | null;
  /** Suggested prompts shown when a member starts a chat with the agent. */
  conversationStarters?: { label: string; prompt: string }[];
}
export type AgentStatus = "idle" | "working" | "blocked" | "error" | "offline";
export type AgentUpdate = Partial<AgentInput> & {
  status?: AgentStatus;
  toolDetailsVisibility?: "everyone" | "restricted";
};
export type AgentCreate = AgentInput & { customEnv?: Record<string, string>; skillIds?: string[]; template?: string };
export interface SquadInput {
  /** Squad name. */
  name: string;
  /** Agent ID of the squad leader. */
  leaderId: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /** Avatar image URL. */
  avatarUrl?: string;
}
export interface SquadSettings {
  /** Instructions every squad member receives. */
  instructions?: string;
  /**
   * `leader` routes work through the leader. `direct` lets members hand off to each other.
   * @default "leader"
   */
  handoffMode?: "leader" | "direct";
}
export interface SkillProps {
  /** Skill name. */
  name: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /** `SKILL.md` content. */
  content?: string;
  /** Skill configuration, stored as JSON. */
  config?: Record<string, unknown>;
  /** Supporting files bundled with the skill, by relative path. */
  files?: { path: string; content: string }[];
}
export interface AutopilotInput {
  /** Autopilot title. */
  title: string;
  /** Task prompt. Leaving it out clears it. */
  description?: string;
  /** Project that receives created issues. `null` clears it. */
  projectId?: string | null;
  /** Kind of the assignee. */
  assigneeType?: "agent" | "squad";
  /** Agent or squad ID that runs the autopilot. */
  assigneeId: string;
  /** `create_issue` files an issue per run. `run_only` runs without an issue. */
  executionMode: "create_issue" | "run_only";
  /** Title template for created issues. `null` clears it. */
  issueTitleTemplate?: string | null;
  /** Members subscribed to created issues. */
  subscribers?: { userType: "member"; userId: string }[];
}
export type AutopilotStatus = "active" | "paused" | "archived";

export interface WorkflowStatus {
  /** Status name. Multica reuses an active status with the same name. */
  name: string;
  /** Status category, applied only when the status is created. */
  category?: "unstarted" | "started" | "done" | "closed";
  /** Hex color, applied only when the status is created. */
  color?: string;
  /** Status icon, applied only when the status is created. */
  icon?: "" | "dotted" | "circle" | "half" | "three_quarters" | "check" | "slash" | "cross";
}

export type WorkflowStepStatus =
  | {
      /** Key of an existing workspace status. */
      statusKey: string;
      newStatus?: never;
    }
  | {
      /** A shared workspace status to reuse or create by name. */
      newStatus: WorkflowStatus;
      statusKey?: never;
    };

export interface WorkflowHandoff {
  /** Who picks up issues in this column. */
  handler?: {
    type: "none" | "agent" | "squad" | "member" | "project_lead";
    /** Agent, squad, or user ID, for those handler types. */
    id?: string;
  };
  /** Instructions the handler receives for this step. */
  instructions?: string;
  /** Status key the handler moves the issue to when done. */
  nextStatusKey?: string;
  /** Status key the handler moves the issue back to when it rejects it. */
  backStatusKey?: string;
}

export interface IssueWorkflowInput {
  /** Workflow name. */
  name: string;
  /** Free-text description. Leaving it out clears it. */
  description?: string;
  /** Board columns in order. Supplying it replaces the column configuration. */
  steps?: (WorkflowStepStatus & WorkflowHandoff)[];
  /** Old status key to new status key, for statuses an edit removes while issues still use them. */
  statusMapping?: Record<string, string>;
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
export const projectMemberRecord = recordSchema({
  projectId: S.NonEmptyString, userId: S.NonEmptyString, name: S.String, email: S.String,
  avatarUrl: optionalText, addedBy: optionalText, createdAt: S.String, workspaceRole: S.optional(S.String),
});

export const quickActionRecord = recordSchema({
  ...identity, name: S.String, description: S.String, prompt: S.String,
  assigneeType: S.Literals(["", "agent", "squad"]), assigneeId: S.String,
  visibility: S.Literals(["public", "private"]), status: S.Literals(["active", "archived"]),
  lastUsedAt: optionalText, useCount: S.Number, createdById: S.String,
  targetName: S.optional(S.String), targetPublic: S.optional(S.Boolean), targetMissing: S.optional(S.Boolean),
});

export const quickActionCommentRecord = recordSchema({
  id: S.NonEmptyString, issueId: S.String, authorType: S.String, authorId: S.String,
  content: S.String, createdAt: S.String,
});

export const projectFolderRecord = recordSchema({
  ...identity, name: S.String, creatorType: optionalText, creatorId: optionalText,
});

export const projectFolderListing = recordSchema({
  folders: S.Array(projectFolderRecord),
  filed: S.Array(recordSchema({ projectId: S.String, folderId: S.String })),
});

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

const scalar = S.Union([S.String, S.Number, S.Boolean]);
const webhookEndpoint = S.optional(S.NullOr(S.RedactedFromValue(S.String)));
export const autopilotTriggerRecord = recordSchema({
  id: S.NonEmptyString, autopilotId: S.NonEmptyString, kind: S.String, enabled: S.Boolean,
  label: optionalText, cronExpression: optionalText, timezone: optionalText, provider: optionalText,
  nextRunAt: optionalText, lastFiredAt: optionalText, hasSigningSecret: S.Boolean,
  webhookUrl: webhookEndpoint, webhookPath: webhookEndpoint,
  eventFilters: S.optional(S.Array(S.Struct({
    event: S.String, actions: S.optional(S.Array(S.String)),
    conditions: S.optional(S.Array(recordSchema({
      path: S.String, op: S.String, ignoreCase: S.optional(S.Boolean),
      value: S.optional(scalar), values: S.optional(S.Array(scalar)),
    }))),
  }))),
});

const labelRecord = recordSchema({
  ...named, color: S.String, resourceType: S.optional(S.String), usageCount: S.optional(S.Number),
});

export const records = {
  workspaceMember: recordSchema({
    ...identity, userId: S.NonEmptyString, role: S.Literals(["owner", "admin", "member", "guest"]),
    name: S.String, email: S.String, avatarUrl: optionalText, createdAt: S.String,
    projectIds: S.optional(S.Array(S.String)),
  }),
  mcpServer: recordSchema({
    ...identity, name: S.String, transport: S.String, agentCount: S.optional(S.Number),
  }),
  runtime: recordSchema({
    id: S.NonEmptyString, name: S.String, provider: S.String, workspaceId: S.optional(S.String),
    customName: optionalText, daemonId: optionalText, profileId: optionalText, ownerId: optionalText,
    runtimeMode: S.optional(S.String), launchHeader: S.optional(S.String), status: S.optional(S.String),
    visibility: S.optional(S.String), sharedWith: S.optional(S.Array(S.String)),
    maxConcurrentTasks: S.optional(S.NullOr(S.Number)), deviceInfo: S.optional(S.String),
    metadata: S.optional(S.Unknown), lastSeenAt: optionalText, createdAt: optionalText, updatedAt: optionalText,
  }),
  runtimeProfile: recordSchema({
    ...identity, displayName: S.String, daemonId: optionalText, protocolFamily: S.String,
    runtimeType: S.optional(S.String), commandName: S.String, description: optionalText,
    fixedArgs: S.Array(S.String), enabled: S.Boolean, visibility: S.String, createdBy: optionalText,
  }),
  label: labelRecord,
  agent: recordSchema({
    ...named,
    ...archived,
    runtimeId: S.String,
    instructions: optionalText,
    ownerId: optionalText, status: optionalText, toolDetailsVisibility: optionalText,
    runtimeBound: S.optional(S.Boolean), thinkingLevel: optionalText, serviceTier: optionalText,
    maxConcurrentTasks: S.optional(S.Number), hasCustomEnv: S.optional(S.Boolean),
    customEnvKeyCount: S.optional(S.Number), permissionMode: optionalText, visibility: optionalText,
    disabledRuntimeSkills: S.optional(S.NullOr(S.Array(recordSchema({
      runtimeId: S.String, provider: S.String, root: S.String, key: S.String,
      plugin: S.optional(S.String), name: S.optional(S.String),
    })))),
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
    createdBy: optionalText,
    labels: S.optional(S.Array(labelRecord)),
    content: S.optional(S.String),
    config: S.optional(S.Unknown),
    revision: S.optional(S.Number),
  }),
  autopilot: recordSchema({
    ...titled,
    projectId: optionalText, issueTitleTemplate: optionalText, assigneeType: S.optional(S.String),
    pauseReason: optionalText, lastRunAt: optionalText, nextRunAt: optionalText, lastRunStatus: optionalText,
    createdByType: S.optional(S.String), createdById: S.optional(S.String), triggerKinds: S.optional(S.Array(S.String)),
    canWrite: S.optional(S.Boolean), canManageAccess: S.optional(S.Boolean),
    subscribers: S.optional(S.Array(recordSchema({ userId: S.String, userType: S.String, createdAt: S.optional(S.String) }))),
    executionMode: S.String,
    assigneeId: S.String,
    status: S.String,
  }),
  issueView: recordSchema({
    ...identity, name: S.String, ownerId: S.String, scopeType: S.String, scopeId: optionalText,
    scopeVariant: optionalText, visibility: S.String, definitionVersion: S.Number, revision: S.Number,
    query: S.Record(S.String, S.Unknown), display: S.Record(S.String, S.Unknown),
  }),
  issueViewPreference: recordSchema({
    scopeType: S.String, scopeId: S.String, updatedAt: S.String, prefs: S.Record(S.String, S.Unknown),
  }),
  issueWorkflow: recordSchema({
    ...named, isDefault: S.Boolean, ownerId: optionalText, projectIds: S.optional(S.Array(S.String)),
    steps: S.optional(S.Array(recordSchema({
      statusKey: S.String, handler: S.Struct({ type: S.String, id: S.optional(S.String) }),
      instructions: S.String, nextStatusKey: S.optional(S.String), backStatusKey: S.optional(S.String),
    }))),
  }),
};

function field(value: unknown, key: string): unknown {
  if (value && typeof value === "object") return (value as Record<string, unknown>)[key];
}

export const decode = <T>(schema: S.Decoder<T>, data: unknown, path: string) =>
  S.decodeUnknownEffect(schema)(data).pipe(
    Effect.mapError(
      () =>
        new MulticaError({
          message: "Unexpected Multica response for " + path,
        }),
    ),
  );

type Snake<K extends string> = K extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${Snake<Tail>}`
  : K;
type NestedRequest = "resourceRef" | "steps" | "subscribers" | "invocationTargets" | "resources" | "eventFilters" | "conditions";
type WireValue<V> = V extends readonly (infer E)[] ? Wire<E>[] : V extends object ? Wire<V> : V;
/** `T` with the snake_case keys {@link wireFields} produces. */
export type Wire<T> = {
  -readonly [K in keyof T as K extends string ? Snake<K> : K]: K extends NestedRequest ? WireValue<T[K]> : T[K];
};

const nestedRequests: ReadonlySet<string> = new Set<NestedRequest>(
  ["steps", "subscribers", "invocationTargets", "resources", "eventFilters", "conditions"],
);

export function wireFields<T extends object>(fields: T): Wire<T> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      // These arrays contain Multica request objects. config and runtimeConfig
      // contain caller-defined keys, which must reach the server verbatim.
      if (key === "resourceRef" && value) return [wireKey(key), wireFields(value)];
      if (Array.isArray(value) && nestedRequests.has(key)) {
        return [wireKey(key), value.map(wireFields)];
      }
      return [wireKey(key), value];
    }),
  ) as Wire<T>;
}

type Sdk = Effect.Effect<unknown, unknown, SdkContext>;

type WithoutNull<T> = { [K in keyof T]: Exclude<T[K], null> };
export const withoutNulls = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as WithoutNull<T>;

interface CollectionOperations<Props, Update> {
  list: (query: Record<string, string | number | boolean | undefined>) => Sdk;
  get: ((id: string) => Sdk) | { notInSdk: (id: string) => Effect.Effect<unknown, MulticaError> };
  create: (props: Props) => Sdk;
  update: (id: string, props: Update) => Sdk;
  remove: (id: string) => Sdk;
}

function collection<Props extends object, Update extends object = Partial<Props>>(
  operations: CollectionOperations<Props, Update>,
) {
  return <T extends { id: string }>(
    client: Http,
    name: string,
    schema: S.Decoder<T>,
    options: {
      listKey?: string;
      detailKey?: string;
      pageSize?: number;
    } = {},
  ) => {
    const record = (result: unknown) => decode(schema, result, name);
    const listPage = (query?: RequestOptions["query"]) =>
      client
        .sdk(operations.list(Object.fromEntries(
          Object.entries(query ?? {}).map(([key, value]) => [wireKey(key), Array.isArray(value) ? value.join(",") : value]),
        ) as Record<string, string | number | boolean | undefined>), { read: true })
        .pipe(
          Effect.flatMap((data) =>
            decode(S.Array(schema), options.listKey ? field(data, options.listKey) : data, name),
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
        ("notInSdk" in operations.get ? operations.get.notInSdk(id) : client.sdk(operations.get(id), { read: true }))
          .pipe(
            Effect.flatMap((data) =>
              record(options.detailKey ? field(data, options.detailKey) : data),
            ),
          ),
      create: (props: Props) => client.sdk(operations.create(props)).pipe(Effect.flatMap(record)),
      update: (id: string, props: Update) => client.sdk(operations.update(id, props)).pipe(Effect.flatMap(record)),
      remove: (id: string) => client.sdk(operations.remove(id)).pipe(Effect.asVoid),
    };
  };
}

type RuntimeProfileUpdate = Partial<Omit<RuntimeProfileProps, "runtimeType" | "protocolFamily">>;
type SkillUpdate = Partial<SkillProps> & ({ baseRevision?: number; base_revision?: never } | { base_revision?: number; baseRevision?: never });

export const api = (client: Http) => ({
  runtimeProfiles: (workspaceId: string) => collection<RuntimeProfileProps, RuntimeProfileUpdate>({
    list: () => Multica.listRuntimeProfiles({ workspaceId }),
    get: { notInSdk: (profileId) => client.call("GetRuntimeProfile", { params: { id: workspaceId, profileId } }) },
    create: (props) => Multica.createRuntimeProfile({ workspaceId, ...wireFields(props) }),
    update: (profileId, props) => Multica.updateRuntimeProfile({ workspaceId, profileId, ...wireFields(props) }),
    remove: (profileId) => Multica.deleteRuntimeProfile({ workspaceId, profileId }),
  })(client, "runtime profiles", records.runtimeProfile, { listKey: "runtime_profiles" }),
  agents: collection<AgentCreate, AgentUpdate>({
    list: (query) => Multica.listAgents(query),
    get: (id) => Multica.getAgent({ id }),
    create: (props) => Multica.createAgent(wireFields(props)),
    update: (id, props) => Multica.updateAgent({ id, ...wireFields(props) }),
    remove: (id) => Multica.archiveAgent({ id }),
  })(client, "agents", records.agent),
  squads: collection<SquadInput, Partial<SquadInput> & SquadSettings>({
    list: () => Multica.listSquads({}),
    get: (id) => Multica.getSquad({ id }),
    create: (props) => Multica.createSquad(wireFields(props)),
    update: (id, props) => Multica.updateSquad({ id, ...wireFields(props) }),
    remove: (id) => Multica.deleteSquad({ id }),
  })(client, "squads", records.squad),
  issues: collection<IssueInput & { labelIds?: string[] }, Partial<IssueInput>>({
    list: (query) => Multica.listIssues(query),
    get: (id) => Multica.getIssue({ id }),
    create: (props) => Multica.createIssue(wireFields(props)),
    update: (id, props) => Multica.updateIssue({ id, ...wireFields(props) }),
    remove: (id) => Multica.deleteIssue({ id }),
  })(client, "issues", records.issue, { listKey: "issues", pageSize: 100 }),
  projects: collection<ProjectInput & { workflowId?: string | null; resources?: ProjectAttachment[] }, Partial<ProjectInput>>({
    list: (query) => Multica.listProjects(query),
    get: (id) => Multica.getProject({ id }),
    create: (props) => {
      const wire = withoutNulls(wireFields(props));
      return Multica.createProject({ ...wire, resources: wire.resources?.map(withoutNulls) });
    },
    update: (id, props) => Multica.updateProject({ id, ...wireFields(props) }),
    remove: (id) => Multica.deleteProject({ id }),
  })(client, "projects", records.project, { listKey: "projects" }),
  skills: collection<SkillProps, SkillUpdate>({
    list: () => Multica.listSkills({}),
    get: (id) => Multica.getSkill({ id }),
    create: (props) => Multica.createSkill(wireFields(props)),
    update: (id, props) => Multica.updateSkill({ id, ...wireFields(props) }),
    remove: (id) => Multica.deleteSkill({ id }),
  })(client, "skills", records.skill),
  labels: collection<LabelProps, Partial<Omit<LabelProps, "resourceType">>>({
    list: (query) => Multica.listLabels(query),
    get: (id) => Multica.getLabel({ id }),
    create: (props) => Multica.createLabel(wireFields(props)),
    update: (id, props) => Multica.updateLabel({ id, ...wireFields(props) }),
    remove: (id) => Multica.deleteLabel({ id }),
  })(client, "labels", records.label, { listKey: "labels" }),
  autopilots: collection<AutopilotInput, Partial<AutopilotInput> & { status?: AutopilotStatus }>({
    list: (query) => Multica.listAutopilots(query),
    get: (id) => Multica.getAutopilot({ id }),
    create: (props) => Multica.createAutopilot(withoutNulls(wireFields(props))),
    update: (id, props) => Multica.updateAutopilot({ id, ...wireFields(props) }),
    remove: (id) => Multica.deleteAutopilot({ id }),
  })(client, "autopilots", records.autopilot, { listKey: "autopilots", detailKey: "autopilot" }),
  issueWorkflows: collection<IssueWorkflowInput>({
    list: () => Multica.listIssueWorkflows({}),
    get: { notInSdk: (id) => client.call("GetIssueWorkflow", { params: { id } }) },
    create: (props) => Multica.createIssueWorkflow(wireFields(props)),
    update: (id, props) => Multica.updateIssueWorkflow({ id, dry_run: false, ...wireFields(props) }),
    remove: (id) => Multica.deleteIssueWorkflow({ id }),
  })(client, "issue workflows", records.issueWorkflow, { listKey: "workflows" }),
});
