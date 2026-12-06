import type { Output } from "alchemy/Output";
import type * as Api from "./Api.ts";

// Alchemy resolves resource inputs to their attribute records before reconcile.
// Keep the resource type in the declaration so a label can't be used as a project.
type Ref<Name extends string> = { readonly Type: `Multica.${Name}`; readonly id: Output<string> };
type Agent = Ref<"Agent">;
type Squad = Ref<"Squad">;
type Project = Ref<"Project">;
type Issue = Ref<"Issue">;

function id(resource: Ref<string> | string): string {
  return typeof resource === "string" ? resource : (resource as unknown as { id: string }).id;
}

type Choice<New, Old> = (New & { [K in keyof Old]?: never }) | (Old & { [K in keyof New]?: never });
type AgentOrSquad = Agent | Squad;
function actor(resource: AgentOrSquad) {
  // The resolved record has no Alchemy Type tag. leaderId is required in
  // the squad response schema and runtimeId is required in the agent schema.
  return {
    type:
      "leaderId" in resource || "leader_id" in resource ? ("squad" as const) : ("agent" as const),
    id: id(resource),
  };
}

export type AgentProps = Omit<Api.AgentInput, "runtimeId"> &
  Choice<{ runtime: Ref<"Runtime"> | string }, Pick<Api.AgentInput, "runtimeId">>;
export const agentInput = ({ runtime, runtimeId, ...props }: AgentProps): Api.AgentInput => ({
  ...props,
  runtimeId: runtime === undefined ? runtimeId! : id(runtime),
});

export type SquadProps = Omit<Api.SquadInput, "leaderId"> &
  Choice<{ leader: Agent | string }, Pick<Api.SquadInput, "leaderId">>;
export const squadInput = ({ leader, leaderId, ...props }: SquadProps): Api.SquadInput => ({
  ...props,
  leaderId: leader === undefined ? leaderId! : id(leader),
});

type ProjectLink = Choice<{ project?: Project | string }, { projectId?: string }>;
export type ProjectProps = Omit<Api.ProjectInput, "leadType" | "leadId"> &
  Choice<{ lead?: Agent }, Pick<Api.ProjectInput, "leadType" | "leadId">>;
export const projectInput = ({ lead, ...props }: ProjectProps): Api.ProjectInput =>
  lead ? { ...props, leadType: "agent", leadId: id(lead) } : props;

export type IssueProps = Omit<
  Api.IssueInput,
  "projectId" | "parentIssueId" | "assigneeId" | "assigneeType"
> &
  ProjectLink &
  Choice<{ parent?: Issue | string }, { parentIssueId?: string }> &
  Choice<{ assignee?: AgentOrSquad }, Pick<Api.IssueInput, "assigneeType" | "assigneeId">>;
export const issueInput = ({ project, parent, assignee, ...props }: IssueProps): Api.IssueInput => {
  const assigned = assignee && actor(assignee);
  return {
    ...props,
    ...(project !== undefined && { projectId: id(project) }),
    ...(parent !== undefined && { parentIssueId: id(parent) }),
    ...(assigned && { assigneeType: assigned.type, assigneeId: assigned.id }),
  };
};

export type AutopilotProps = Omit<Api.AutopilotInput, "projectId" | "assigneeType" | "assigneeId"> &
  ProjectLink &
  Choice<{ assignee: AgentOrSquad }, Pick<Api.AutopilotInput, "assigneeType" | "assigneeId">>;
export const autopilotInput = ({
  project,
  assignee,
  ...props
}: AutopilotProps): Api.AutopilotInput => {
  const projectId = project === undefined ? props.projectId : id(project);
  if (assignee) {
    const assigned = actor(assignee);
    return { ...props, projectId, assigneeType: assigned.type, assigneeId: assigned.id };
  }
  return { ...props, projectId, assigneeId: props.assigneeId! };
};

type Step = NonNullable<Api.IssueWorkflowInput["steps"]>[number];
export type IssueWorkflowProps = Omit<Api.IssueWorkflowInput, "steps"> & {
  steps?: (Omit<Step, "handler"> & { handler?: Step["handler"] | AgentOrSquad })[];
};
export const workflowInput = ({ steps, ...props }: IssueWorkflowProps): Api.IssueWorkflowInput => ({
  ...props,
  steps: steps?.map(({ handler, ...step }) => ({
    ...step,
    handler: handler && !("type" in handler) ? actor(handler) : handler,
  })),
});
