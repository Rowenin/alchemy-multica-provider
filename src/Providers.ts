import { issueViewLifecycle, issueViewPreferenceLifecycle, type IssueViewProps, type IssueViewPreferenceProps } from "./issueView.ts";
import { mcpServerLifecycle, type McpServerProps } from "./mcpServer.ts";
import { lookupRuntimeModel, type RuntimeModelSelector, type RuntimeModelAttributes } from "./runtimeModel.ts";
import {
  workflowInput,
  type DefaultIssueWorkflowProps,
  type LabelAssignmentInputs,
  type LabelAssignmentKey,
  type ProjectResourceProps,
  type MembershipKey,
  type SquadMemberProps,
  type AgentProps,
  type AgentSkillProps,
  type AgentSkillKey,
  type AutopilotProps,
  type IssueWorkflowProps,
  type ProjectProps,
  type SquadProps,
} from "./relationships.ts";
import type { PropsInput } from "alchemy/Input";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Effect, Layer, Schema as S, Stream } from "effect";
import { api, records, projectMemberRecord, squadMemberRecord, type LabelProps, type RuntimeProfileProps } from "./Api.ts";
import {
  Client,
  MulticaError,
  clientLayer,
  resolveWorkspace,
  type ClientOptions,
} from "./Client.ts";
import { lifecycle, mapInputs } from "./lifecycle.ts";
import { defaultWorkflowLifecycle } from "./defaultWorkflow.ts";
import { runtimeProfileLifecycle, runtimeSettingsLifecycle, type RuntimeSettingsProps } from "./runtimeSettings.ts";
import { projectMemberLifecycle, type ProjectMemberKey, type ProjectMemberProps } from "./projectMember.ts";
import { projectLifecycle } from "./project.ts";
import { labelAssignmentLifecycle } from "./labelAssignment.ts";
import { attachmentLifecycle } from "./projectResource.ts";
import { autopilotLifecycle, scheduleTriggerLifecycle, webhookTriggerLifecycle, collaboratorLifecycle, type AutopilotCollaboratorKey, type AutopilotCollaboratorProps, type AutopilotScheduleTriggerProps, scheduleCronFields, type ScheduleTriggerInputs, type AutopilotWebhookTriggerProps } from "./autopilot.ts";
import { autopilotTriggerRecord, projectResourceRecord } from "./Api.ts";
import { squadLifecycle } from "./squad.ts";
import { memberLifecycle } from "./squadMember.ts";
import { agentLifecycle } from "./agent.ts";
import { agentSkillLifecycle } from "./agentSkill.ts";
import { skillContent, skillLifecycle, type SkillResourceProps } from "./skill.ts";

export type { InlineSkillProps, SkillResourceProps } from "./skill.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Multica") {}

type Managed<
  Name extends string,
  Props extends object,
  RecordType extends keyof typeof records,
> = Resource<
  `Multica.${Name}`,
  Props,
  (typeof records)[RecordType]["Type"],
  never,
  Providers,
  { id: string }
>;

export type Label = Managed<"Label", LabelProps, "label">;
export const Label = Resource<Label>("Multica.Label");
export const LabelProvider = () =>
  Provider.effect(
    Label,
    Effect.gen(function* () {
      const labels = api(yield* Client).labels;
      return {
        ...lifecycle(
          {
            ...labels,
            update: (id, { resourceType: _, ...mutable }: Partial<LabelProps>) =>
              labels.update(id, mutable),
          },
          () =>
            Effect.all(
              ["issue", "agent", "skill"].map((resourceType) => labels.listPage({ resourceType })),
            ).pipe(Effect.map((pages) => pages.flat())),
        ),
        diff: ({ olds, news }) =>
          Effect.sync(() => {
            if (
              isResolved(news) &&
              (olds.resourceType ??
                (olds as { resource_type?: LabelProps["resourceType"] }).resource_type ??
                "issue") !== (news.resourceType ?? "issue")
            ) {
              return { action: "replace" as const };
            }
          }),
      };
    }),
  );

export type Issue = Resource<
  "Multica.Issue", never, typeof records.issue.Type, never, Providers, { id: string }
>;
const issueReference = Resource<Issue>("Multica.Issue");
export const Issue = { lookup: issueReference.lookup };
const IssueLookupProvider = () => Provider.effect(issueReference, Client.use((client) => {
  const readOnly = () => Effect.fail(new MulticaError({ message: "Use Issue.lookup to reference an existing issue." }));
  return Effect.succeed({
    lookup: ({ id }: { id: string }) => api(client).issues.get(id).pipe(
      Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
    ),
    reconcile: readOnly,
    delete: readOnly,
  });
}));

export type LabelAssignmentProps = { label: Label; resource: Agent | Skill | Issue };

export type LabelAssignment = Resource<
  "Multica.LabelAssignment", LabelAssignmentInputs, LabelAssignmentKey, never, Providers, LabelAssignmentKey
>;
const assignmentResource = Resource<LabelAssignment>("Multica.LabelAssignment");

// Capture the target kind while Alchemy still exposes the reference's static Type.
// Keep the stored inputs compatible with already-deployed assignments.
export function LabelAssignment(id: string, { label, resource }: LabelAssignmentProps) {
  switch (resource.Type) {
    case "Multica.Agent": return assignmentResource(id, { label, agent: resource });
    case "Multica.Skill": return assignmentResource(id, { label, skill: resource });
    case "Multica.Issue": return assignmentResource(id, { label, issueId: resource.id });
    default: throw new TypeError("A label can be assigned to a Multica agent, skill, or issue.");
  }
}
LabelAssignment.lookup = assignmentResource.lookup;
LabelAssignment.ref = assignmentResource.ref;

export const LabelAssignmentProvider = () =>
  Provider.effect(assignmentResource, Client.use((client) => Effect.succeed(labelAssignmentLifecycle(client))));

export type Project = Managed<"Project", ProjectProps, "project">;
export const Project = Resource<Project>("Multica.Project");
export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Client.use((client) => Effect.succeed(projectLifecycle(client))),
  );

export type ProjectMember = Resource<
  "Multica.ProjectMember", ProjectMemberProps, typeof projectMemberRecord.Type, never, Providers, ProjectMemberKey
>;
export const ProjectMember = Resource<ProjectMember>("Multica.ProjectMember");
export const ProjectMemberProvider = () =>
  Provider.effect(ProjectMember, Client.use((client) => Effect.succeed(projectMemberLifecycle(client))));

export type ProjectResource = Resource<
  "Multica.ProjectResource", ProjectResourceProps, typeof projectResourceRecord.Type,
  never, Providers, { projectId: string; id: string }
>;
export const ProjectResource = Resource<ProjectResource>("Multica.ProjectResource");
type AttachmentOptions = Pick<ProjectResourceProps, "project" | "label" | "position">;
type AttachmentRef<Kind extends ProjectResourceProps["resourceType"]> =
  Extract<ProjectResourceProps, { resourceType: Kind }>["resourceRef"];

export type ProjectRepositoryProps = AttachmentOptions & AttachmentRef<"github_repo">;
export function ProjectRepository(
  id: string,
  { project, label, position, ...resourceRef }: PropsInput<ProjectRepositoryProps>,
) {
  return ProjectResource(id, { project, label, position, resourceType: "github_repo", resourceRef });
}

export type ProjectDirectoryProps = AttachmentOptions &
  Omit<AttachmentRef<"local_directory">, "label"> & { refLabel?: string };
export function ProjectDirectory(
  id: string,
  { project, label, position, refLabel, ...directory }: PropsInput<ProjectDirectoryProps>,
) {
  const resourceRef = refLabel === undefined ? directory : { ...directory, label: refLabel };
  return ProjectResource(id, { project, label, position, resourceType: "local_directory", resourceRef });
}

export const ProjectResourceProvider = () =>
  Provider.effect(ProjectResource, Client.use((client) => Effect.succeed(attachmentLifecycle(client))));

export type Skill = Managed<"Skill", SkillResourceProps, "skill">;
export const Skill = Resource<Skill>("Multica.Skill")(skillContent);
export const SkillProvider = () =>
  Provider.effect(
    Skill,
    Client.use((client) => Effect.succeed(skillLifecycle(client))),
  );

export type AgentSkill = Resource<
  "Multica.AgentSkill", AgentSkillProps, AgentSkillKey & { enabled: boolean }, never, Providers, AgentSkillKey
>;
export const AgentSkill = Resource<AgentSkill>("Multica.AgentSkill");
export const AgentSkillProvider = () =>
  Provider.effect(AgentSkill, Client.use((client) => Effect.succeed(agentSkillLifecycle(client))));

export type Agent = Managed<"Agent", AgentProps, "agent">;
export const Agent = Resource<Agent>("Multica.Agent");
export const AgentProvider = () =>
  Provider.effect(
    Agent,
    Client.use((client) => Effect.succeed(agentLifecycle(client))),
  );

export type Squad = Managed<"Squad", SquadProps, "squad">;
export const Squad = Resource<Squad>("Multica.Squad");
export const SquadProvider = () =>
  Provider.effect(
    Squad,
    Client.use((client) => Effect.succeed(squadLifecycle(client))),
  );

export type SquadMember = Resource<
  "Multica.SquadMember", SquadMemberProps, typeof squadMemberRecord.Type, never, Providers, MembershipKey
>;
export const SquadMember = Resource<SquadMember>("Multica.SquadMember");
export const SquadMemberProvider = () =>
  Provider.effect(SquadMember, Client.use((client) => Effect.succeed(memberLifecycle(client))));

export type Autopilot = Managed<"Autopilot", AutopilotProps, "autopilot">;
export const Autopilot = Resource<Autopilot>("Multica.Autopilot");
export const AutopilotProvider = () =>
  Provider.effect(
    Autopilot,
    Client.use((client) => Effect.succeed(autopilotLifecycle(client))),
  );

export type AutopilotScheduleTrigger = Resource<
  "Multica.AutopilotScheduleTrigger", ScheduleTriggerInputs, typeof autopilotTriggerRecord.Type, never, Providers,
  { autopilotId: string; id: string }
>;
const scheduleTriggerResource = Resource<AutopilotScheduleTrigger>("Multica.AutopilotScheduleTrigger");
export function AutopilotScheduleTrigger(
  id: string,
  { cron, timezone, ...props }: PropsInput<Omit<AutopilotScheduleTriggerProps, "cron">> & Pick<AutopilotScheduleTriggerProps, "cron">,
) {
  const schedule = scheduleCronFields(cron);
  return scheduleTriggerResource(id, { ...props, ...schedule, timezone: timezone ?? schedule.timezone });
}
AutopilotScheduleTrigger.lookup = scheduleTriggerResource.lookup;
AutopilotScheduleTrigger.ref = scheduleTriggerResource.ref;
AutopilotScheduleTrigger.Type = scheduleTriggerResource.Type;
export const AutopilotScheduleTriggerProvider = () =>
  Provider.effect(scheduleTriggerResource, Client.use((client) => Effect.succeed(scheduleTriggerLifecycle(client))));

export type AutopilotWebhookTrigger = Resource<
  "Multica.AutopilotWebhookTrigger", AutopilotWebhookTriggerProps, typeof autopilotTriggerRecord.Type, never, Providers,
  { autopilotId: string; id: string }
>;
export const AutopilotWebhookTrigger = Resource<AutopilotWebhookTrigger>("Multica.AutopilotWebhookTrigger");
export const AutopilotWebhookTriggerProvider = () =>
  Provider.effect(AutopilotWebhookTrigger, Client.use((client) => Effect.succeed(webhookTriggerLifecycle(client))));

export type AutopilotCollaborator = Resource<
  "Multica.AutopilotCollaborator", AutopilotCollaboratorProps, AutopilotCollaboratorKey, never, Providers, AutopilotCollaboratorKey
>;
export const AutopilotCollaborator = Resource<AutopilotCollaborator>("Multica.AutopilotCollaborator");
export const AutopilotCollaboratorProvider = () =>
  Provider.effect(AutopilotCollaborator, Client.use((client) => Effect.succeed(collaboratorLifecycle(client))));

export type IssueView = Managed<"IssueView", IssueViewProps, "issueView">;
export const IssueView = Resource<IssueView>("Multica.IssueView");
export const IssueViewProvider = () => Provider.effect(IssueView, Client.use((client) =>
  Effect.succeed(issueViewLifecycle(client))));

export type IssueViewPreference = Resource<"Multica.IssueViewPreference", IssueViewPreferenceProps,
  typeof records.issueViewPreference.Type, never, Providers>;
export const IssueViewPreference = Resource<IssueViewPreference>("Multica.IssueViewPreference");
export const IssueViewPreferenceProvider = () => Provider.effect(IssueViewPreference, Client.use((client) =>
  Effect.succeed(issueViewPreferenceLifecycle(client))));

export type IssueWorkflow = Managed<"IssueWorkflow", IssueWorkflowProps, "issueWorkflow">;
export const IssueWorkflow = Resource<IssueWorkflow>("Multica.IssueWorkflow");
export const IssueWorkflowProvider = () =>
  Provider.effect(
    IssueWorkflow,
    Effect.gen(function* () {
      const issueWorkflows = api(yield* Client).issueWorkflows;
      const service = lifecycle(mapInputs(issueWorkflows, workflowInput), () =>
        issueWorkflows
          .listPage()
          .pipe(Effect.map((items) => items.filter((workflow) => !workflow.isDefault))),
      );
      return {
        ...service,
        reconcile: (args) => service.reconcile({
          ...args,
          news: { ...args.news, steps: args.news.steps ?? (args.olds?.steps ? [] : undefined) },
        }),
      };
    }),
  );

export type DefaultIssueWorkflow = Resource<
  "Multica.DefaultIssueWorkflow", DefaultIssueWorkflowProps, typeof records.issueWorkflow.Type, never, Providers
>;
export const DefaultIssueWorkflow = Resource<DefaultIssueWorkflow>("Multica.DefaultIssueWorkflow");
export const DefaultIssueWorkflowProvider = () =>
  Provider.effect(DefaultIssueWorkflow, Client.use((client) => Effect.succeed(defaultWorkflowLifecycle(client))));

export type McpServer = Managed<"McpServer", McpServerProps, "mcpServer">;
export const McpServer = Resource<McpServer>("Multica.McpServer");
export const McpServerProvider = () => Provider.effect(McpServer, Client.use((client) =>
  Effect.succeed(mcpServerLifecycle(client, client.workspaceId!))));

export type RuntimeProfile = Managed<"RuntimeProfile", RuntimeProfileProps, "runtimeProfile">;
export const RuntimeProfile = Resource<RuntimeProfile>("Multica.RuntimeProfile");
export const RuntimeProfileProvider = () => Provider.effect(RuntimeProfile, Client.use((client) =>
  Effect.succeed(runtimeProfileLifecycle(client, client.workspaceId!))));

export type RuntimeSettings = Resource<
  "Multica.RuntimeSettings", RuntimeSettingsProps, typeof records.runtime.Type, never, Providers
>;
export const RuntimeSettings = Resource<RuntimeSettings>("Multica.RuntimeSettings");
export const RuntimeSettingsProvider = () => Provider.effect(RuntimeSettings, Client.use((client) =>
  Effect.succeed(runtimeSettingsLifecycle(client))));

export type RuntimeLookup =
  | { id: string; name?: never; provider?: never; daemonId?: never; profileId?: never }
  | { id?: never; name?: string; provider?: string; daemonId?: string; profileId?: string } &
    ({ name: string } | { provider: string } | { daemonId: string } | { profileId: string });

export type Runtime = Resource<
  "Multica.Runtime",
  never,
  typeof records.runtime.Type,
  never,
  Providers,
  RuntimeLookup
>;
const runtimeResource = Resource<Runtime>("Multica.Runtime");

export const Runtime = { lookup: runtimeResource.lookup };

export const RuntimeProvider = () =>
  Provider.effect(
    runtimeResource,
    Effect.gen(function* () {
      const client = yield* Client;
      const readOnly = () =>
        Effect.fail(
          new MulticaError({
            message: "Use Runtime.lookup to reference an existing Multica runtime.",
          }),
        );
      return {
        lookup: Effect.fn(function* (selector) {
          const runtimes = yield* client.callAs(S.Array(records.runtime))("ListAgentRuntimes");
          const matches = runtimes.filter((runtime) => {
            if (selector.id !== undefined) return runtime.id === selector.id;
            return (
              (selector.profileId === undefined || runtime.profileId === selector.profileId) &&
              (selector.daemonId === undefined || runtime.daemonId === selector.daemonId) &&
              (selector.provider === undefined || runtime.provider === selector.provider) &&
              (selector.name === undefined ||
                (runtime.customName ?? runtime.name) === selector.name)
            );
          });
          if (matches.length > 1)
            return yield* new MulticaError({
              message:
                "Multiple runtimes match " + JSON.stringify(selector) + ". Select a runtime by ID.",
            });
          return matches[0];
        }),
        reconcile: readOnly,
        delete: readOnly,
      };
    }),
  );

export type RuntimeModel = Resource<
  "Multica.RuntimeModel",
  never,
  RuntimeModelAttributes,
  never,
  Providers,
  RuntimeModelSelector
>;
const modelResource = Resource<RuntimeModel>("Multica.RuntimeModel");

export const RuntimeModel = {
  lookup: ({
    runtime,
    id,
    provider,
  }: {
    runtime: Runtime | string;
    id: string;
    provider?: string;
  }) =>
    modelResource.lookup({
      runtimeId: typeof runtime === "string" ? runtime : runtime.id,
      id,
      provider,
    }),
};

export const RuntimeModelProvider = () =>
  Provider.effect(
    modelResource,
    Effect.gen(function* () {
      const client = yield* Client;
      const readOnly = () =>
        Effect.fail(new MulticaError({ message: "RuntimeModel is a read-only lookup." }));
      return {
        lookup: (selector) => lookupRuntimeModel(client, selector),
        reconcile: readOnly,
        delete: readOnly,
      };
    }),
  );

export const providers = (options?: ClientOptions) =>
  Layer.effect(
    Providers,
    Provider.collection([
      Agent,
      AgentSkill,
      Autopilot,
      AutopilotCollaborator,
      scheduleTriggerResource,
      AutopilotWebhookTrigger,
      DefaultIssueWorkflow,
      IssueView,
      IssueViewPreference,
      IssueWorkflow,
      Label,
      assignmentResource,
      issueReference,
      Project,
      ProjectMember,
      ProjectResource,
      Skill,
      Squad,
      SquadMember,
      runtimeResource,
      McpServer,
      RuntimeProfile,
      RuntimeSettings,
      modelResource,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AgentProvider(),
        AgentSkillProvider(),
        AutopilotProvider(),
        AutopilotCollaboratorProvider(),
        AutopilotScheduleTriggerProvider(),
        AutopilotWebhookTriggerProvider(),
        DefaultIssueWorkflowProvider(),
        IssueViewProvider(),
        IssueViewPreferenceProvider(),
        IssueWorkflowProvider(),
        LabelProvider(),
        LabelAssignmentProvider(),
        IssueLookupProvider(),
        ProjectProvider(),
        ProjectMemberProvider(),
        ProjectResourceProvider(),
        SkillProvider(),
        SquadProvider(),
        SquadMemberProvider(),
        RuntimeProvider(),
        McpServerProvider(),
        RuntimeProfileProvider(),
        RuntimeSettingsProvider(),
        RuntimeModelProvider(),
      ),
    ),
    Layer.provideMerge(
      Layer.effect(Client, Client.use(resolveWorkspace)).pipe(Layer.provide(clientLayer(options))),
    ),
    Layer.orDie,
  );
