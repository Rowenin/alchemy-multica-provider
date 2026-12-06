import type { Redacted } from "effect";
import type { Output } from "alchemy/Output";
import type * as Api from "./Api.ts";

// Alchemy resolves resource inputs to their attribute records before reconcile.
// Keep the resource type in the declaration so a label can't be used as a project.
type Ref<Name extends string> = { readonly Type: `Multica.${Name}`; readonly id: Output<string> };
type Agent = Ref<"Agent">;
type Squad = Ref<"Squad">;
type Project = Ref<"Project">;

export function id(resource: Ref<string> | string): string {
  return typeof resource === "string" ? resource : (resource as unknown as { id: string }).id;
}

type Choice<New, Old> = (New & { [K in keyof Old]?: never }) | (Old & { [K in keyof New]?: never });
type AgentOrSquad = Agent | Squad;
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

export type RuntimeSkillOverride = { key: string; name?: string } & (
  | { root: "provider" | "universal"; plugin?: never }
  | { root: "plugin"; plugin: string }
);
export interface AgentApp {
  toolkitSlug: string;
  accountScope: "personal" | "team";
  level?: "read" | "confirm_writes" | "write";
}
export type AgentSettings = {
  archived?: boolean;
  status?: Api.AgentStatus;
  toolDetailsVisibility?: "everyone" | "restricted";
  template?: string;
  customEnv?: Record<string, Redacted.Redacted<string>>;
  mcpConfig?: Record<string, Redacted.Redacted<Api.McpServerConfig>> | Redacted.Redacted<Api.AgentMcpConfig> | null;
  mcpServers?: (Choice<{ server: Ref<"McpServer"> | string }, { serverId: string }> & { enabled?: boolean })[];
  disabledRuntimeSkills?: RuntimeSkillOverride[];
  skills?: (Ref<"Skill"> | string)[];
} & Choice<{ apps?: AgentApp[] }, { composioToolkitAllowlist?: string[] | null }>;

export type AgentProps = Omit<Api.AgentInput, "runtimeId" | "model" | "mcpConfig" | "composioToolkitAllowlist"> & AgentSettings &
  (
    | (Choice<{ runtime: Runner }, { runtimeId: string }> & { model?: string })
    | { runtime: ModelRef | ManualModel; runtimeId?: never; model?: never }
  );

export const agentInput = ({ runtime, runtimeId, model, mcpServers, ...fields }: AgentProps) => {
  const props = { ...fields, ...(mcpServers && { mcpServers: mcpServers.map(({ server, serverId, enabled }) =>
    ({ serverId: server === undefined ? serverId! : id(server), enabled })) }) };
  if (runtime && typeof runtime === "object") {
    if ("runtime" in runtime)
      return { ...props, runtimeId: id(runtime.runtime), model: runtime.model };
    if ("runtimeId" in runtime) {
      // Alchemy resolves both output attributes before invoking the provider.
      const selected = runtime as unknown as { runtimeId: string; id: string };
      return { ...props, runtimeId: selected.runtimeId, model: selected.id };
    }
  }
  return { ...props, runtimeId: runtime === undefined ? runtimeId! : id(runtime), model };
};

export type SquadProps = Api.SquadSettings & Omit<Api.SquadInput, "leaderId"> &
  Choice<{ leader: Agent | string }, Pick<Api.SquadInput, "leaderId">>;
export const squadInput = ({ leader, leaderId, ...props }: SquadProps): Api.SquadInput & Api.SquadSettings => ({
  ...props,
  leaderId: leader === undefined ? leaderId! : id(leader),
});

type ProjectLink = Choice<{ project?: Project | string | null }, { projectId?: string | null }>;
export type ProjectProps = Omit<Api.ProjectInput, "leadType" | "leadId"> &
  Choice<{ lead?: Agent }, Pick<Api.ProjectInput, "leadType" | "leadId">> &
  Choice<{ workflow?: Ref<"IssueWorkflow"> | string | null }, { workflowId?: string | null }> & {
    statusMapping?: Record<string, string>;
    archived?: boolean;
    subscribed?: boolean;
  };
export const projectInput = ({ lead, workflow, workflowId, ...props }: ProjectProps) => ({
  ...props,
  workflowId: workflow === undefined ? workflowId : workflow === null ? null : id(workflow),
  ...(lead && { leadType: "agent" as const, leadId: id(lead) }),
});

export type ProjectResourceProps = Api.ProjectAttachment & { project: Project | string };
export const projectResourceInput = ({ project, ...attachment }: ProjectResourceProps) => ({
  projectId: id(project), ...attachment,
});

export type AutopilotProps = Omit<Api.AutopilotInput, "projectId" | "assigneeType" | "assigneeId"> &
  { status?: Api.AutopilotStatus } & ProjectLink &
  Choice<{ assignee: AgentOrSquad }, Pick<Api.AutopilotInput, "assigneeType" | "assigneeId">>;
export const autopilotInput = ({
  project,
  assignee,
  ...props
}: AutopilotProps) => {
  const projectId = project === undefined ? props.projectId : project === null ? null : id(project);
  if (assignee) {
    const assigned = actor(assignee);
    return { ...props, projectId, assigneeType: assigned.type, assigneeId: assigned.id };
  }
  return { ...props, projectId, assigneeId: props.assigneeId! };
};

type StackHandoff = Omit<Api.WorkflowHandoff, "handler"> & { handler?: Api.WorkflowHandoff["handler"] | AgentOrSquad };
export type IssueWorkflowProps = Omit<Api.IssueWorkflowInput, "steps"> & {
  steps?: (Api.WorkflowStepStatus & StackHandoff)[];
};
export type DefaultIssueWorkflowProps = Omit<IssueWorkflowProps, "name" | "statusMapping">;

export const workflowSteps = (steps: IssueWorkflowProps["steps"]) =>
  steps?.map(({ handler, ...step }) => ({
    ...step,
    handler: handler && !("type" in handler) ? actor(handler) : handler,
  }));

export const workflowInput = ({ steps, ...props }: IssueWorkflowProps): Api.IssueWorkflowInput => ({
  ...props, steps: workflowSteps(steps),
});

export type SquadMemberProps = { squad: Squad | string; role?: string } &
  Choice<{ agent: Agent | string }, { memberId: string }>;

export const membershipKey = (props: SquadMemberProps) => ({
  squadId: id(props.squad),
  memberType: props.agent === undefined ? "member" as const : "agent" as const,
  memberId: props.agent === undefined ? props.memberId : id(props.agent),
});

export type MembershipKey = ReturnType<typeof membershipKey>;

export type LabelAssignmentInputs = { label: Ref<"Label"> | string } & (
  | { agent: Agent | string; skill?: never; issueId?: never }
  | { skill: Ref<"Skill"> | string; agent?: never; issueId?: never }
  | { issueId: string; skill?: never; agent?: never }
);

export function labelAssignmentKey(props: LabelAssignmentInputs) {
  const labelId = id(props.label);
  if (props.agent !== undefined) return { labelId, resourceType: "agent" as const, resourceId: id(props.agent) };
  if (props.skill !== undefined) return { labelId, resourceType: "skill" as const, resourceId: id(props.skill) };
  return { labelId, resourceType: "issue" as const, resourceId: props.issueId };
}

export type LabelAssignmentKey = ReturnType<typeof labelAssignmentKey>;

export interface AgentSkillProps {
  agent: Agent | string;
  skill: Ref<"Skill"> | string;
  enabled?: boolean;
}

export const agentSkillKey = ({ agent, skill }: AgentSkillProps) => ({
  agentId: id(agent), skillId: id(skill),
});
export type AgentSkillKey = ReturnType<typeof agentSkillKey>;
