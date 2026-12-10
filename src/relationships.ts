import type { Redacted } from "effect";
import type { Output } from "alchemy/Output";
import type * as Api from "./Api.ts";
import type { McpServerSpec } from "./mcpServer.ts";
import { statusKey, type IssueStatusSpec } from "./issueWorkflowStep.ts";

type Ref<Name extends string> = { readonly Type: `Multica.${Name}`; readonly id: Output<string> };

// review.md §2 widening casts: alchemy/Provider.ts types reconcile `news` as declared Props, but the engine passes resolved values.
const resolved = <T>(value: Output<T>): T => value as unknown as T;
type Agent = Ref<"Agent">;
type Squad = Ref<"Squad">;
type Project = Ref<"Project">;
type ProjectFolder = Ref<"ProjectFolder">;

export function id(resource: Ref<string> | string): string {
  return typeof resource === "string" ? resource : resolved(resource.id);
}

type Choice<New, Old> = (New & { [K in keyof Old]?: never }) | (Old & { [K in keyof New]?: never });
export type MemberRef = { readonly Type: "Multica.ProjectMember" | "Multica.WorkspaceMember"; readonly userId: Output<string> };
export type MemberInput = MemberRef | string;
export function userId(member: MemberInput): string {
  return typeof member === "string" ? member : resolved(member.userId);
}

export type AgentOrSquad = Agent | Squad;
export function actor(resource: AgentOrSquad) {
  // The resolved record has no Alchemy Type tag. leaderId is required in
  // the squad response schema and runtimeId is required in the agent schema.
  return {
    type:
      "leaderId" in resource || "leader_id" in resource ? ("squad" as const) : ("agent" as const),
    id: id(resource),
  };
}

type Runner = Ref<"Runtime"> | string;
type ModelRef = Ref<"RuntimeModel"> & { readonly runtimeId: Output<string> };
type ManualModel = { runtime: Runner; model: string };

/** A runtime-provided skill to turn off for one agent. */
export type RuntimeSkillOverride = {
  /** Skill key as the runtime reports it. */
  key: string;
  /** Skill display name, for matching. */
  name?: string;
} & (
  | { /** Where the runtime loads the skill from. */ root: "provider" | "universal"; plugin?: never }
  | { /** Where the runtime loads the skill from. */ root: "plugin"; /** Plugin that ships the skill. */ plugin: string }
);
/** A Composio toolkit connected to an agent. */
export interface AgentApp {
  /** Composio toolkit slug, for example `github`. */
  toolkitSlug: string;
  /** Use each member's own connection, or one shared team connection. */
  accountScope: "personal" | "team";
  /** How much the agent may do with the toolkit. */
  level?: "read" | "confirm_writes" | "write";
}
type McpServerBinding = Choice<
  { /** An `McpServer` resource or server ID. */ server: Ref<"McpServer"> | string },
  { /** Workspace MCP server ID. */ serverId: string }
> & {
  /**
   * Whether the bound server is active.
   * @default true
   */
  enabled?: boolean;
};
export type McpServerEntry = McpServerSpec | Ref<"McpServer"> | McpServerBinding;

export type AgentSettings = {
  /** Agent status, for example `offline` to pause it. */
  status?: Api.AgentStatus;
  /** Who can see tool-call details in the agent's transcripts. */
  toolDetailsVisibility?: "everyone" | "restricted";
  /** Multica template to create the agent from. Applies only at creation. */
  template?: string;
  /** Environment variables for the agent's runtime, sent as secrets. */
  customEnv?: Record<string, Redacted.Redacted<string>>;
  /**
   * MCP servers for the agent. A spec (`{ name, config }`) is written to the agent
   * alone, and the list holds all of them. An `McpServer` resource or workspace
   * server ID is bound by reference; servers left out of a later list are detached.
   */
  mcpServers?: McpServerEntry[];
  /** Runtime-provided skills to turn off. */
  disabledRuntimeSkills?: RuntimeSkillOverride[];
  /** Skills attached to the agent. This list replaces the agent's skills; use `AgentSkill` to manage one at a time. */
  skills?: (Ref<"Skill"> | string)[];
} & Choice<
  { /** Composio toolkits the agent may use. */ apps?: AgentApp[] },
  { /** Composio toolkit slugs. Superseded by `apps`. */ composioToolkitAllowlist?: string[] | null }
>;

export type AgentProps = Omit<Api.AgentInput, "runtimeId" | "model" | "mcpConfig" | "composioToolkitAllowlist"> & AgentSettings &
  (
    | (Choice<
        { /** A `Runtime` lookup or runtime ID. */ runtime: Runner },
        { /** Runtime ID. */ runtimeId: string }
      > & { /** Model ID. Unset uses the runtime's default. */ model?: string })
    | {
        /** A `RuntimeModel` lookup, or `{ runtime, model }`, selecting runtime and model together. */
        runtime: ModelRef | ManualModel;
        runtimeId?: never;
        model?: never;
      }
  );

// review.md §2: the engine passes a resolved `McpServer` as its output record, with no `Type` tag.
const isSpec = (entry: McpServerEntry): entry is McpServerSpec => "config" in entry;
const binding = (entry: Ref<"McpServer"> | McpServerBinding) =>
  "server" in entry || "serverId" in entry
    ? { serverId: entry.server === undefined ? entry.serverId! : id(entry.server), enabled: entry.enabled }
    : { serverId: id(entry), enabled: undefined as boolean | undefined };

export const agentInput = (input: AgentProps) => {
  const { runtime, runtimeId, model, mcpServers, ...fields } = input;
  const inline = mcpServers?.filter(isSpec);
  // Props saved by 0.1.0-beta.8 and earlier carry `mcpConfig`; only its presence is read, to clear it.
  const legacy = (input as { mcpConfig?: unknown }).mcpConfig as McpServerSpec[] | null | undefined;
  const mcpConfig = inline?.length ? inline : legacy ?? undefined;
  const props = {
    ...fields,
    ...(mcpConfig && { mcpConfig }),
    ...(mcpServers && { mcpServers: mcpServers.filter((entry): entry is Ref<"McpServer"> | McpServerBinding => !isSpec(entry)).map(binding) }),
  };
  if (runtime && typeof runtime === "object") {
    if ("runtime" in runtime)
      return { ...props, runtimeId: id(runtime.runtime), model: runtime.model };
    if ("runtimeId" in runtime)
      return { ...props, runtimeId: resolved(runtime.runtimeId), model: resolved(runtime.id) };
  }
  return { ...props, runtimeId: runtime === undefined ? runtimeId! : id(runtime), model };
};

export type SquadProps = Api.SquadSettings & Omit<Api.SquadInput, "leaderId"> &
  Choice<{ /** The leader: an `Agent` resource or agent ID. */ leader: Agent | string }, Pick<Api.SquadInput, "leaderId">>;
export const squadInput = ({ leader, leaderId, ...props }: SquadProps): Api.SquadInput & Api.SquadSettings => ({
  ...props,
  leaderId: leader === undefined ? leaderId! : id(leader),
});

type ProjectLink = Choice<
  { /** Project for created issues: a `Project` resource, project ID, or `null` to clear it. */ project?: Project | string | null },
  { /** Project ID for created issues. `null` clears it. */ projectId?: string | null }
>;
export type ProjectProps = Omit<Api.ProjectInput, "leadType" | "leadId" | "memberIds"> &
  Choice<
    { /** Members of a private project: `WorkspaceMember` or `ProjectMember` references, or user IDs. */ members?: MemberInput[] },
    { /** User IDs of the members of a private project. */ memberIds?: string[] }
  > &
  Choice<{ /** An agent that leads the project. */ lead?: Agent }, Pick<Api.ProjectInput, "leadType" | "leadId">> &
  Choice<
    { /** Named issue workflow: an `IssueWorkflow` resource, workflow ID, or `null` for the workspace Default. */ workflow?: Ref<"IssueWorkflow"> | string | null },
    { /** Issue workflow ID. `null` selects the workspace Default. */ workflowId?: string | null }
  > &
  Choice<
    { /** The folder that files the project: a `ProjectFolder` resource, folder ID, or `null` for none. */ folder?: ProjectFolder | string | null },
    { /** Folder ID. `null` moves the project out of its folder. */ folderId?: string | null }
  > & {
    /** Old status key to new status key, for issues whose status the new workflow lacks. */
    statusMapping?: Record<string, string>;
    /** Subscribe the token's user to project updates. */
    subscribed?: boolean;
  };
export const projectInput = ({ lead, workflow, workflowId, folder, folderId, members, ...props }: ProjectProps) => ({
  ...props,
  folderId: folder === undefined ? folderId : folder === null ? null : id(folder),
  ...(members && { memberIds: members.map(userId) }),
  workflowId: workflow === undefined ? workflowId : workflow === null ? null : id(workflow),
  ...(lead && { leadType: "agent" as const, leadId: id(lead) }),
});

export type ProjectResourceProps = Api.ProjectAttachment & {
  /** The project: a `Project` resource or project ID. Changing it replaces the attachment. */
  project: Project | string;
};
export const projectResourceInput = ({ project, ...attachment }: ProjectResourceProps) => ({
  projectId: id(project), ...attachment,
});

export type AutopilotProps = Omit<Api.AutopilotInput, "projectId" | "assigneeType" | "assigneeId" | "subscribers"> &
  {
    /**
     * Members auto-subscribed to every issue the autopilot creates: `WorkspaceMember`
     * or `ProjectMember` references, or user IDs. Removing it clears the list.
     */
    subscribers?: MemberInput[];
    /**
     * `paused` stops scheduled runs.
     * @default "active"
     */
    status?: Exclude<Api.AutopilotStatus, "archived">;
  } & ProjectLink &
  Choice<
    { /** The `Agent` or `Squad` resource that runs the autopilot. */ assignee: AgentOrSquad },
    Pick<Api.AutopilotInput, "assigneeType" | "assigneeId">
  >;
export const autopilotInput = ({
  project,
  assignee,
  subscribers: members,
  ...props
}: AutopilotProps) => {
  const projectId = project === undefined ? props.projectId : project === null ? null : id(project);
  const subscribers = members?.map((member) => ({ userType: "member" as const, userId: userId(member) }));
  if (assignee) {
    const assigned = actor(assignee);
    return { ...props, projectId, subscribers, assigneeType: assigned.type, assigneeId: assigned.id };
  }
  return { ...props, projectId, subscribers, assigneeId: props.assigneeId! };
};

type StackHandoff = Omit<Api.WorkflowHandoff, "handler"> & {
  /** Who picks up issues in this column: an `Agent` or `Squad` resource, or a handler object. */
  handler?: Api.WorkflowHandoff["handler"] | AgentOrSquad;
};
/** An `IssueWorkflowStep` resource. Its output is the step as Multica stores it. */
export type IssueWorkflowStepRef = { readonly Type: "Multica.IssueWorkflowStep"; readonly statusKey: Output<string | undefined> };
/** A step written inline, with status keys. */
export type InlineWorkflowStep = Api.WorkflowStepStatus & StackHandoff;
/** Moves issues off a status that an update removes from the workflow. */
export interface WorkflowRemoval {
  /** The removed status. */
  from: IssueStatusSpec;
  /** Where its issues go. It must remain in the workflow. */
  to: IssueStatusSpec;
}
export type IssueWorkflowProps = Omit<Api.IssueWorkflowInput, "steps"> & {
  /**
   * Board columns in order: `IssueWorkflowStep` declarations, or inline steps.
   * Supplying it replaces the column configuration.
   */
  steps?: (IssueWorkflowStepRef | InlineWorkflowStep)[];
  /**
   * Where issues go when an update removes their status from the workflow.
   * An entry applies only on the update that removes its `from` status, so
   * creating the workflow without it, or deploying again later, moves nothing.
   */
  onRemove?: WorkflowRemoval[];
};
export type DefaultIssueWorkflowProps = Omit<IssueWorkflowProps, "name" | "statusMapping" | "onRemove">;

export const workflowSteps = (steps: IssueWorkflowProps["steps"]) =>
  steps?.map((entry) => {
    // A resolved step resource is already a wire step.
    const { handler, ...step } = entry as unknown as InlineWorkflowStep;
    return { ...step, handler: handler && !("type" in handler) ? actor(handler) : handler };
  });

export const workflowRemovals = (onRemove: IssueWorkflowProps["onRemove"]) =>
  (onRemove ?? []).map(({ from, to }) => ({ from: statusKey(from), to: statusKey(to) }));

export const workflowInput = ({ steps, onRemove: _, ...props }: IssueWorkflowProps): Api.IssueWorkflowInput => ({
  ...props, steps: workflowSteps(steps),
});

export type SquadMemberProps = {
  /** The squad: a `Squad` resource or squad ID. Changing it replaces the membership. */
  squad: Squad | string;
  /**
   * Role text shown for the member.
   * @default ""
   */
  role?: string;
} &
  (
    | { /** An agent member. Changing it replaces the membership. */ agent: Agent | string; member?: never; memberId?: never }
    | ({ agent?: never } & Choice<
        { /** A human member: a `WorkspaceMember` or `ProjectMember` reference, or user ID. Changing it replaces the membership. */ member: MemberInput },
        { /** User ID of a human member. Changing it replaces the membership. */ memberId: string }
      >)
  );

export const membershipKey = (props: SquadMemberProps) => ({
  squadId: id(props.squad),
  memberType: props.agent === undefined ? "member" as const : "agent" as const,
  memberId: props.agent === undefined ? userId(props.member ?? props.memberId) : id(props.agent),
});

export type MembershipKey = ReturnType<typeof membershipKey>;

export type LabelAssignmentInputs = { /** The label: a `Label` resource or label ID. */ label: Ref<"Label"> | string } & (
  | { /** Agent that carries the label. */ agent: Agent | string; skill?: never }
  | { /** Skill that carries the label. */ skill: Ref<"Skill"> | string; agent?: never }
);

export function labelAssignmentKey(props: LabelAssignmentInputs) {
  const labelId = id(props.label);
  if (props.agent !== undefined) return { labelId, resourceType: "agent" as const, resourceId: id(props.agent) };
  return { labelId, resourceType: "skill" as const, resourceId: id(props.skill) };
}

export type LabelAssignmentKey = ReturnType<typeof labelAssignmentKey>;

export interface AgentSkillProps {
  /** The agent: an `Agent` resource or agent ID. */
  agent: Agent | string;
  /** The skill: a `Skill` resource or skill ID. */
  skill: Ref<"Skill"> | string;
  /**
   * Whether the attached skill is active.
   * @default true
   */
  enabled?: boolean;
}

export const agentSkillKey = ({ agent, skill }: AgentSkillProps) => ({
  agentId: id(agent), skillId: id(skill),
});
export type AgentSkillKey = ReturnType<typeof agentSkillKey>;
