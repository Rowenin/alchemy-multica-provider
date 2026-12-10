import * as Multica from "@distilled.cloud/multica";
import { systemWakeupLifecycle, type SystemWakeupProps, type SystemWakeupAttributes } from "./systemWakeup.ts";
import { issueViewLifecycle, issueViewPreferenceLifecycle, type IssueViewProps, type IssueViewPreferenceProps } from "./issueView.ts";
import { mcpServerLifecycle, type McpServerProps } from "./mcpServer.ts";
import { lookupRuntimeModel, type RuntimeModelSelector, type RuntimeModelAttributes } from "./runtimeModel.ts";
import {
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
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Namespace from "alchemy/Namespace";
import { declarable, resolveDeclarations, type Declared, type DeclaredProps } from "./declared.ts";
import { Effect, Layer, Schema as S, Stream } from "effect";
import { api, records, propertyRecord, projectFolderRecord, quickActionRecord, projectMemberRecord, squadMemberRecord, type LabelProps, type RuntimeProfileProps } from "./Api.ts";
import {
  Client,
  MulticaError,
  clientLayer,
  type ClientOptions,
} from "./Client.ts";
import { MulticaAuth } from "./AuthProvider.ts";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import { lifecycle, mapInputs, sameText } from "./lifecycle.ts";
import { defaultWorkflowLifecycle } from "./defaultWorkflow.ts";
import { runtimeProfileLifecycle, runtimeSettingsLifecycle, type RuntimeSettingsProps } from "./runtimeSettings.ts";
import { lookupWorkspaceMember, type WorkspaceMemberSelector } from "./workspaceMember.ts";
import { projectMemberLifecycle, type ProjectMemberKey, type ProjectMemberProps } from "./projectMember.ts";
import { projectLifecycle } from "./project.ts";
import { quickActionLifecycle, type QuickActionProps } from "./quickAction.ts";
import { propertyLifecycle, type OptionPropertyType, type PropertyBaseProps, type PropertyOptionProps, type PropertyProps, type PropertyType } from "./property.ts";
import { propertyOption } from "./prompt.ts";
import { propertyFilter } from "./issueViewQuery.ts";
import { projectFolderLifecycle, type ProjectFolderProps, type ProjectFolderSelector } from "./projectFolder.ts";
import { labelAssignmentLifecycle } from "./labelAssignment.ts";
import { attachmentLifecycle } from "./projectResource.ts";
import { autopilotLifecycle, scheduleTriggerLifecycle, webhookTriggerLifecycle, collaboratorLifecycle, type AutopilotCollaboratorKey, type AutopilotCollaboratorProps, type AutopilotScheduleTriggerProps, scheduleCronFields, type ScheduleTriggerInputs, type AutopilotWebhookTriggerProps } from "./autopilot.ts";
import { autopilotTriggerRecord, projectResourceRecord } from "./Api.ts";
import { squadLifecycle } from "./squad.ts";
import { memberLifecycle } from "./squadMember.ts";
import { agentLifecycle } from "./agent.ts";
import { agentSkillLifecycle } from "./agentSkill.ts";
import { skillContent, skillLifecycle, type SkillResourceProps } from "./skill.ts";
import { issueStatusLifecycle, type IssueStatusAttributes, type IssueStatusProps } from "./issueStatus.ts";
import { issueWorkflowLifecycle } from "./issueWorkflow.ts";
import {
  issueWorkflowStepLifecycle,
  type IssueWorkflowStepAttributes,
  type IssueWorkflowStepProps,
} from "./issueWorkflowStep.ts";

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
/**
 * A workspace label for issues, agents, or skills.
 *
 * Alchemy writes no ownership marker; it finds a label whose create response was
 * lost by its name and resource type. Destroying the resource deletes the label.
 *
 * :::caution
 * Changing `resourceType` replaces the label.
 * :::
 *
 * ### Creating a Label
 * **Example:** Issue label
 * ```typescript
 * const bug = yield* Multica.Label("Bug", { name: "bug", color: "#d73a4a" });
 * ```
 *
 * **Example:** Agent label
 * ```typescript
 * const release = yield* Multica.Label("ReleaseAgents", {
 *   resourceType: "agent",
 *   name: "release",
 *   color: "#3478b9",
 *   description: "Agents that cut releases",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Label = declarable<Label>()(Resource<Label>("Multica.Label"));
export const LabelProvider = () =>
  Provider.effect(
    Label,
    Effect.gen(function* () {
      const client = yield* Client;
      const labels = api(client).labels;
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
          {
            client, type: "Multica.Label", noun: "label",
            matches: (props: { name?: string; resourceType?: string }) => (row) =>
              sameText(row.name, props.name) && (row.resourceType ?? "issue") === (props.resourceType ?? "issue"),
          },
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

export type WorkspaceMember = Resource<
  "Multica.WorkspaceMember", never, typeof records.workspaceMember.Type, never, Providers, WorkspaceMemberSelector
>;
const workspaceMemberReference = Resource<WorkspaceMember>("Multica.WorkspaceMember");
/**
 * A member of the Multica workspace, found by email, membership ID, or display name.
 * `WorkspaceMember` is lookup-only: Alchemy never creates, changes, or removes members.
 *
 * ### Referencing a member
 * **Example:** Add a member to a private project
 * ```typescript
 * const reviewer = Multica.WorkspaceMember.lookup({ email: "reviewer@example.com" });
 * const project = yield* Multica.Project("Launch", {
 *   title: "Launch",
 *   visibility: "private",
 *   members: [reviewer],
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const WorkspaceMember = { lookup: workspaceMemberReference.lookup };
const WorkspaceMemberProvider = () => Provider.effect(workspaceMemberReference, Client.use((client) => {
  const readOnly = () => Effect.fail(new MulticaError({ message: "Use WorkspaceMember.lookup to reference an existing workspace member." }));
  return Effect.succeed({
    lookup: (selector: WorkspaceMemberSelector) => lookupWorkspaceMember(client, selector),
    reconcile: readOnly, delete: readOnly,
  });
}));

export type LabelAssignmentProps = {
  /** The label. Its `resourceType` must match the target. */
  label: Label;
  /** The agent or skill that carries the label. */
  resource: Agent | Skill;
};

export type LabelAssignment = Resource<
  "Multica.LabelAssignment", LabelAssignmentInputs, LabelAssignmentKey, never, Providers, LabelAssignmentKey
>;
const assignmentResource = declarable<LabelAssignment>()(Resource<LabelAssignment>("Multica.LabelAssignment"));

// Capture the target kind while Alchemy still exposes the reference's static Type.
// Keep the stored inputs compatible with already-deployed assignments.
/**
 * Attaches one label to one agent or skill. The label's `resourceType` must match
 * the target.
 *
 * Declaring an assignment that already exists adopts it. Changing `label` or
 * `resource` attaches the new pair and detaches the old one. Destroying the
 * resource detaches the label; the label and the target stay.
 *
 * ### Labeling agents and skills
 * **Example:** Label an agent and a skill
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Coordinator = Multica.Agent("Coordinator", { name: "Coordinator", runtime });
 * const Checklist = Multica.Skill("Checklist", { name: "checklist", content: "# Checklist" });
 * const ReleaseAgents = Multica.Label("ReleaseAgents", {
 *   resourceType: "agent", name: "release", color: "#3478b9",
 * });
 * const ReleaseSkills = Multica.Label("ReleaseSkills", {
 *   resourceType: "skill", name: "release", color: "#3478b9",
 * });
 * yield* Multica.LabelAssignment("CoordinatorLabel", { label: ReleaseAgents, resource: Coordinator });
 * yield* Multica.LabelAssignment("ChecklistLabel", { label: ReleaseSkills, resource: Checklist });
 * ```
 *
 * **Example:** Label an existing agent
 * ```typescript
 * const label = Multica.Label.lookup({ id: "3ea188f6-9202-4728-90a6-8e3266b757c6" });
 * const agent = Multica.Agent.lookup({ id: "375daae6-56fd-498e-b700-6e2f7dd3013f" });
 * yield* Multica.LabelAssignment("ExistingAgentLabel", { label, resource: agent });
 * ```
 *
 * @resource
 * @product Multica
 */
export function LabelAssignment(
  id: string,
  { label, resource }: Pick<DeclaredProps<LabelAssignmentProps>, "label"> & { resource: Declared<Agent | Skill> },
): Effect.Effect<LabelAssignment, never, Providers> {
  if (Effect.isEffect(resource)) {
    const target = resource as Effect.Effect<Agent | Skill, never, Providers>;
    return Effect.flatMap(target, (yielded) => LabelAssignment(id, { label, resource: yielded }));
  }
  switch (resource.Type) {
    case "Multica.Agent": return assignmentResource(id, { label, agent: resource });
    case "Multica.Skill": return assignmentResource(id, { label, skill: resource });
    default: throw new TypeError("A label can be assigned to a Multica agent or skill.");
  }
}
LabelAssignment.lookup = assignmentResource.lookup;
LabelAssignment.ref = assignmentResource.ref;

export const LabelAssignmentProvider = () =>
  Provider.effect(assignmentResource, Client.use((client) => Effect.succeed(labelAssignmentLifecycle(client))));

export type Project = Managed<"Project", ProjectProps, "project">;
/**
 * A Multica project: a container for issues with its own status, lead, members,
 * issue workflow, and attached repositories.
 *
 * Alchemy writes no ownership marker; it finds a project whose create response was
 * lost by its title. Destroying the resource deletes the project.
 *
 * ### Creating a Project
 * **Example:** Minimal project
 * ```typescript
 * const project = yield* Multica.Project("Roadmap", { title: "Roadmap" });
 * ```
 *
 * **Example:** Planned work with dates and priority
 * ```typescript
 * const project = yield* Multica.Project("Launch", {
 *   title: "Launch",
 *   description: "Public launch",
 *   status: "in_progress",
 *   priority: "high",
 *   startDate: "2027-01-04",
 *   dueDate: "2027-02-26",
 * });
 * ```
 *
 * ### Private projects and members
 * `visibility: "private"` limits the project to its members. Members removed from
 * the list are removed from the project on the next deploy.
 *
 * **Example:** Private project with members
 * ```typescript
 * const reviewer = Multica.WorkspaceMember.lookup({ email: "reviewer@example.com" });
 * const project = yield* Multica.Project("Security", {
 *   title: "Security review",
 *   visibility: "private",
 *   members: [reviewer],
 * });
 * ```
 *
 * ### Leads
 * **Example:** An agent leads the project
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Planner = Multica.Agent("Planner", { name: "Planner", runtime });
 * const project = yield* Multica.Project("Roadmap", { title: "Roadmap", lead: Planner });
 * ```
 *
 * ### Issue workflows
 * `workflow` switches the project to a named workflow. Removing it switches back
 * to the workspace Default. Use `statusMapping` when the new workflow lacks a
 * status that existing issues use.
 *
 * **Example:** Project on a named workflow
 * ```typescript
 * const Review = Multica.IssueWorkflow("Review", {
 *   name: "Review",
 *   steps: [{ statusKey: "todo" }, { statusKey: "in_progress" }, { statusKey: "done" }],
 * });
 * const project = yield* Multica.Project("Roadmap", {
 *   title: "Roadmap",
 *   workflow: Review,
 *   statusMapping: { in_review: "in_progress" },
 * });
 * ```
 *
 * ### Folders
 * `folder` files the project in a `ProjectFolder`. Removing it, or setting
 * `null`, moves the project out of its folder.
 *
 * **Example:** Project in a folder
 * ```typescript
 * const Planning = Multica.ProjectFolder("Planning", { name: "Planning" });
 * yield* Multica.Project("Roadmap", { title: "Roadmap", folder: Planning });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Project = declarable<Project>()(Resource<Project>("Multica.Project"));
export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Client.use((client) =>
      Effect.succeed({
        ...projectLifecycle(client),
        // multica server/internal/handler/issue_workflow.go: DeleteIssueWorkflow returns 409 while a project uses it.
        nuke: { dependsOn: ["Multica.IssueWorkflow"] },
      }),
    ),
  );

export type QuickAction = Resource<
  "Multica.QuickAction", QuickActionProps, typeof quickActionRecord.Type, never, Providers, { id: string }
>;
/**
 * A quick action: a saved prompt that members run on an issue from its sidebar
 * or with `/`. Running it posts the prompt as a comment that mentions the
 * `assignee`, which starts that agent or squad on the issue.
 *
 * Alchemy writes no ownership marker; it finds an action whose create response
 * was lost by its name. Destroying the resource deletes the action. Archiving is left to the Multica UI, and Alchemy keeps an
 * action's archived status as it finds it.
 *
 * :::caution
 * A `public` action needs a workspace owner or admin token, and an assignee that
 * every member may invoke. Multica allows 30 active actions per workspace.
 * :::
 *
 * ### Creating a quick action
 * **Example:** Ask an agent to review
 * ```typescript
 * const Reviewer = Multica.Agent("Reviewer", { name: "Reviewer", runtimeId });
 * yield* Multica.QuickAction("Review", {
 *   name: "Review",
 *   description: "Review the linked pull request",
 *   prompt: "Review the pull request linked in this issue and list blocking problems first.",
 *   assignee: Reviewer,
 * });
 * ```
 *
 * **Example:** Private action for the token's user
 * ```typescript
 * yield* Multica.QuickAction("Triage", {
 *   name: "Triage",
 *   prompt: "Label this issue and set its priority.",
 *   assignee: TriageSquad,
 *   visibility: "private",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const QuickAction = declarable<QuickAction>()(Resource<QuickAction>("Multica.QuickAction"));
export const QuickActionProvider = () =>
  Provider.effect(QuickAction, Client.use((client) => Effect.succeed(quickActionLifecycle(client))));

export type Property<Type extends PropertyType = PropertyType, Options extends string = string> = Resource<
  "Multica.Property", PropertyProps<Type, Options>, typeof propertyRecord.Type, never, Providers, { id: string }
>;
export declare namespace Property {
  /** A `Property.Select` with these option names. */
  type Select<Options extends string = string> = Property<"select", Options>;
  /** A `Property.MultiSelect` with these option names. */
  type MultiSelect<Options extends string = string> = Property<"multi_select", Options>;
  type Text = Property<"text", never>;
  type Number = Property<"number", never>;
  type Date = Property<"date", never>;
  type Checkbox = Property<"checkbox", never>;
  type Url = Property<"url", never>;
  type Member = Property<"actor", never>;
  type Members = Property<"multi_actor", never>;
  type TextList = Property<"multi_text", never>;
  type UrlList = Property<"multi_url", never>;
}
const propertyResource = declarable<Property>()(Resource<Property>("Multica.Property"));
type Declare<Type extends PropertyType> = (id: string, props: DeclaredProps<PropertyBaseProps>) =>
  Effect.Effect<Property<Type, never>, never, Providers>;
type DeclareOptions<Type extends OptionPropertyType> = <const Options extends string>(
  id: string,
  props: DeclaredProps<PropertyBaseProps> & { options: PropertyOptionProps<Options>[] },
) => Effect.Effect<Property<Type, Options>, never, Providers>;
const declareProperty = (type: PropertyType) => (id: string, props: object) =>
  propertyResource(id, { ...props, type } as DeclaredProps<PropertyProps>);

/**
 * Custom issue properties: typed fields, such as Severity or Environment, that
 * every issue in the workspace can carry. Each value type has its own
 * constructor, and the declaration's TypeScript type records the type and, for
 * `Select` and `MultiSelect`, the option names. {@link Property.option} and
 * {@link Property.filter} take only values that fit the property.
 *
 * Mention a property in a {@link prompt} to tell an agent how to fill it in: it
 * renders with its ID, type, and allowed values, including each option's ID.
 *
 * Multica has no property delete. Destroying the resource archives the property,
 * which hides it from pickers and keeps the values issues already have. Property
 * names stay taken while archived, so declaring the name again restores that
 * property. Options are matched by name across deploys, so they keep their IDs
 * and the issues that use them.
 *
 * :::caution
 * Switching a property to another constructor replaces it and archives the old
 * one. Archived properties keep their names, so the replacement needs a new
 * `name` too. Multica allows 20 active properties per workspace, and only a human
 * workspace owner or admin can manage them, so an agent's token cannot deploy
 * them. Removing or renaming an option that issues still use fails until those
 * issues are changed.
 * :::
 *
 * ### Declaring properties
 * **Example:** Select property
 * ```typescript
 * const Severity = Multica.Property.Select("Severity", {
 *   name: "Severity",
 *   icon: "circle-alert",
 *   options: [
 *     { name: "Critical", color: "#d73a4a" },
 *     { name: "Minor", color: "#8b949e" },
 *   ],
 * });
 * ```
 *
 * **Example:** Other types
 * ```typescript
 * const Launch = Multica.Property.Date("Launch", { name: "Launch date" });
 * const Estimate = Multica.Property.Number("Estimate", { name: "Estimate" });
 * const Owner = Multica.Property.Member("Owner", { name: "Owner" });
 * ```
 *
 * ### Using a property
 * **Example:** Tell an agent how to set it
 * ```typescript
 * instructions: Multica.prompt`
 *   Set ${Severity} on every bug. Use ${Multica.Property.option(Severity, "Critical")} only for outages.
 * `,
 * // Set the "Severity" property (ID 7c1e…; value: one of "Critical" (option ID 52aa…), "Minor" (option ID 0b9d…)) on every bug.
 * // Use "Critical" (option ID 52aa…) only for outages.
 * ```
 *
 * **Example:** Filter a view by it
 * ```typescript
 * yield* Multica.IssueView("Critical", {
 *   name: "Critical",
 *   query: { propertyFilters: [
 *     Multica.Property.filter(Severity, ["Critical"]),
 *     Multica.Property.filter(Estimate, [{ op: "gte", value: 3 }]),
 *   ] },
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Property = {
  /** A single choice from a fixed option list. */
  Select: declareProperty("select") as DeclareOptions<"select">,
  /** Any number of choices from a fixed option list. */
  MultiSelect: declareProperty("multi_select") as DeclareOptions<"multi_select">,
  /** Free text. */
  Text: declareProperty("text") as Declare<"text">,
  /** A number. */
  Number: declareProperty("number") as Declare<"number">,
  /** A date, stored as `YYYY-MM-DD`. */
  Date: declareProperty("date") as Declare<"date">,
  /** True or false. */
  Checkbox: declareProperty("checkbox") as Declare<"checkbox">,
  /** A URL. */
  Url: declareProperty("url") as Declare<"url">,
  /** One workspace member. Multica calls this type `actor`. */
  Member: declareProperty("actor") as Declare<"actor">,
  /** Any number of workspace members. Multica calls this type `multi_actor`. */
  Members: declareProperty("multi_actor") as Declare<"multi_actor">,
  /** A list of text values. Multica calls this type `multi_text`. */
  TextList: declareProperty("multi_text") as Declare<"multi_text">,
  /** A list of URLs. Multica calls this type `multi_url`. */
  UrlList: declareProperty("multi_url") as Declare<"multi_url">,
  option: propertyOption,
  filter: propertyFilter,
  /** References an existing property by ID. */
  lookup: propertyResource.lookup,
};
export const PropertyProvider = () =>
  Provider.effect(propertyResource, Client.use((client) => Effect.succeed(propertyLifecycle(client))));

export type ProjectFolder = Resource<
  "Multica.ProjectFolder", ProjectFolderProps, typeof projectFolderRecord.Type, never, Providers, ProjectFolderSelector
>;
/**
 * A workspace folder that groups projects one level deep. File a project in it
 * with the project's `folder` prop. Folders do not nest and grant no access.
 *
 * Project folders are a Multica Business plan feature, served only by the
 * commercial server build. Without it, the folder endpoints return 404.
 *
 * Folders have no field for an ownership marker. If a folder with the same name
 * already exists, Alchemy reports it as unowned and adopts it only with
 * `--adopt`. `alchemy nuke` skips folders for the same reason. Destroying the
 * resource deletes the folder and moves its projects out of it; the projects
 * themselves are kept.
 *
 * ### Creating a folder
 * **Example:** File two projects in a folder
 * ```typescript
 * const Planning = Multica.ProjectFolder("Planning", { name: "Planning" });
 * yield* Multica.Project("Roadmap", { title: "Roadmap", folder: Planning });
 * yield* Multica.Project("Launch", { title: "Launch", folder: Planning });
 * ```
 *
 * ### Existing folders
 * **Example:** File a project in a folder created in Multica
 * ```typescript
 * const archive = Multica.ProjectFolder.lookup({ name: "Archive" });
 * yield* Multica.Project("Legacy", { title: "Legacy", folder: archive });
 * ```
 *
 * @resource
 * @product Multica
 */
export const ProjectFolder = declarable<ProjectFolder>()(Resource<ProjectFolder>("Multica.ProjectFolder"));
export const ProjectFolderProvider = () =>
  Provider.effect(ProjectFolder, Client.use((client) => Effect.succeed(projectFolderLifecycle(client))));

export type ProjectMember = Resource<
  "Multica.ProjectMember", ProjectMemberProps, typeof projectMemberRecord.Type, never, Providers, ProjectMemberKey
>;
/**
 * One member of a private Multica project. Use it to manage a membership apart
 * from the project's `members` list.
 *
 * :::caution
 * Changing `project` or the member replaces the membership.
 * :::
 *
 * Destroying the resource removes the member from the project.
 *
 * ### Adding a member
 * **Example:** Add a workspace member to a project
 * ```typescript
 * const Security = Multica.Project("Security", { title: "Security review", visibility: "private" });
 * const reviewer = Multica.WorkspaceMember.lookup({ email: "reviewer@example.com" });
 * yield* Multica.ProjectMember("Reviewer", { project: Security, member: reviewer });
 * ```
 *
 * @resource
 * @product Multica
 */
export const ProjectMember = declarable<ProjectMember>()(Resource<ProjectMember>("Multica.ProjectMember"));
export const ProjectMemberProvider = () =>
  Provider.effect(ProjectMember, Client.use((client) => Effect.succeed(projectMemberLifecycle(client))));

export type ProjectResource = Resource<
  "Multica.ProjectResource", ProjectResourceProps, typeof projectResourceRecord.Type,
  never, Providers, { projectId: string; id: string }
>;
/**
 * A repository or local directory attached to a Multica project. Agents working on
 * the project's issues check out these resources.
 *
 * `ProjectRepository` and `ProjectDirectory` are shorthands that create this
 * resource. Alchemy finds an attachment by its repository or directory, so it
 * carries no ownership marker.
 *
 * :::caution
 * Changing `project` or `resourceType` replaces the attachment.
 * :::
 *
 * Destroying the resource detaches it from the project.
 *
 * ### Attaching a resource
 * **Example:** Attach a repository
 * ```typescript
 * const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });
 * yield* Multica.ProjectResource("AppRepo", {
 *   project: Roadmap,
 *   resourceType: "github_repo",
 *   resourceRef: { url: "https://github.com/acme/app", ref: "main" },
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const ProjectResource = declarable<ProjectResource>()(Resource<ProjectResource>("Multica.ProjectResource"));
type AttachmentOptions = Pick<ProjectResourceProps, "project" | "label" | "position">;
type AttachmentRef<Kind extends ProjectResourceProps["resourceType"]> =
  Extract<ProjectResourceProps, { resourceType: Kind }>["resourceRef"];

export type ProjectRepositoryProps = AttachmentOptions & AttachmentRef<"github_repo">;
/**
 * Attaches a GitHub repository to a project. It creates a `ProjectResource` with
 * `resourceType: "github_repo"`.
 *
 * :::caution
 * Changing `project` replaces the attachment.
 * :::
 *
 * ### Attaching a repository
 * **Example:** Repository on a branch
 * ```typescript
 * const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });
 * yield* Multica.ProjectRepository("AppRepo", {
 *   project: Roadmap,
 *   url: "https://github.com/acme/app",
 *   ref: "main",
 *   label: "App",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export function ProjectRepository(
  id: string,
  { project, label, position, ...resourceRef }: DeclaredProps<ProjectRepositoryProps>,
) {
  return ProjectResource(id, { project, label, position, resourceType: "github_repo", resourceRef });
}

export type ProjectDirectoryProps = AttachmentOptions &
  Omit<AttachmentRef<"local_directory">, "label"> & { refLabel?: string };
/**
 * Attaches a directory on a daemon's machine to a project. It creates a
 * `ProjectResource` with `resourceType: "local_directory"`. `refLabel` sets the
 * directory's own label; `label` sets the attachment's.
 *
 * :::caution
 * Changing `project` replaces the attachment.
 * :::
 *
 * ### Attaching a directory
 * **Example:** Directory run in a worktree
 * ```typescript
 * const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });
 * yield* Multica.ProjectDirectory("Checkout", {
 *   project: Roadmap,
 *   daemonId: "01a1c758-8118-7059-a0ac-312f78a68983",
 *   localPath: "/Users/dev/src/app",
 *   executionMode: "worktree",
 *   refLabel: "app checkout",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export function ProjectDirectory(
  id: string,
  { project, label, position, refLabel, ...directory }: DeclaredProps<ProjectDirectoryProps>,
) {
  const resourceRef = refLabel === undefined ? directory : { ...directory, label: refLabel };
  return ProjectResource(id, { project, label, position, resourceType: "local_directory", resourceRef });
}

export const ProjectResourceProvider = () =>
  Provider.effect(ProjectResource, Client.use((client) => Effect.succeed(attachmentLifecycle(client))));

export type Skill = Managed<"Skill", SkillResourceProps, "skill">;
/**
 * A workspace skill: a `SKILL.md` plus supporting files that agents load on demand.
 * Content can be inline text, frontmatter plus a body, a local folder, or a remote
 * source that Multica imports.
 *
 * Remote sources carry the instance ID in `config.alchemy_instance_id`, which
 * Multica does not show. Other skills whose create response was lost are found by
 * name. Destroying the resource deletes the skill.
 *
 * ### Inline content
 * **Example:** `SKILL.md` text
 * ```typescript
 * const checklist = yield* Multica.Skill("Checklist", {
 *   name: "release-checklist",
 *   description: "Steps to cut a release",
 *   content: "# Release checklist\n\n1. Update the changelog.\n2. Tag the release.",
 * });
 * ```
 *
 * **Example:** Frontmatter, body, and supporting files
 * ```typescript
 * const review = yield* Multica.Skill("Review", {
 *   name: "code-review",
 *   content: Multica.Skill.Inline({
 *     frontmatter: { name: "code-review", description: "Review a pull request" },
 *     body: "Read the diff, then run the checklist in checklist.md.",
 *     files: { "checklist.md": "- Tests pass\n- Docs updated" },
 *   }),
 * });
 * ```
 *
 * ### Local folder
 * `Skill.Folder` reads `SKILL.md` and every other non-hidden text file in the
 * directory when the stack is evaluated.
 *
 * **Example:** Skill from a folder
 * ```typescript
 * const deploy = yield* Multica.Skill("Deploy", {
 *   name: "deploy",
 *   content: Multica.Skill.Folder("./skills/deploy"),
 * });
 * ```
 *
 * ### Remote sources
 * Remote sources are imported on create and refreshed on every deploy.
 *
 * **Example:** Skill from GitHub
 * ```typescript
 * const browser = yield* Multica.Skill("Browser", {
 *   name: "agent-browser",
 *   content: Multica.Skill.GitHub("https://github.com/acme/skills/tree/main/agent-browser"),
 * });
 * ```
 *
 * **Example:** Skill from skills.sh or ClawHub
 * ```typescript
 * const fromSkillsSh = yield* Multica.Skill("Docs", {
 *   name: "docs",
 *   content: Multica.Skill.SkillSh("https://skills.sh/acme/docs"),
 * });
 * const fromClawHub = yield* Multica.Skill("Search", {
 *   name: "search",
 *   content: Multica.Skill.ClawHub("https://clawhub.ai/acme/search"),
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Skill = declarable<Skill>()(Resource<Skill>("Multica.Skill")(skillContent));
export const SkillProvider = () =>
  Provider.effect(
    Skill,
    Client.use((client) => Effect.succeed(skillLifecycle(client))),
  );

export type AgentSkill = Resource<
  "Multica.AgentSkill", AgentSkillProps, AgentSkillKey & { enabled: boolean }, never, Providers, AgentSkillKey
>;
/**
 * Attaches one skill to one agent. Use it instead of the agent's `skills` list
 * when skills come from separate stacks or should be toggled one at a time.
 *
 * Changing `agent` or `skill` attaches the new pair and detaches the old one.
 * Destroying the resource detaches the skill; the skill stays.
 *
 * ### Attaching a skill
 * **Example:** Attach a skill, turned off
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Reviewer = Multica.Agent("Reviewer", { name: "Reviewer", runtime });
 * const Checklist = Multica.Skill("Checklist", { name: "checklist", content: "# Checklist" });
 * yield* Multica.AgentSkill("ReviewerChecklist", { agent: Reviewer, skill: Checklist, enabled: false });
 * ```
 *
 * @resource
 * @product Multica
 */
export const AgentSkill = declarable<AgentSkill>()(Resource<AgentSkill>("Multica.AgentSkill"));
export const AgentSkillProvider = () =>
  Provider.effect(AgentSkill, Client.use((client) => Effect.succeed(agentSkillLifecycle(client))));

export type Agent = Managed<"Agent", AgentProps, "agent">;
/**
 * A Multica agent: an AI worker that runs on a runtime, takes issues, and follows
 * its instructions, skills, and MCP servers.
 *
 * Agent names are unique, even after archiving. A redeploy restores an archived
 * agent with the name if the token's user owns it. If a live agent already has
 * the name, adopt it with `--adopt`. Destroying the resource archives the agent;
 * Multica keeps its history.
 *
 * ### Creating an Agent
 * **Example:** Agent on a named runtime
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const reviewer = yield* Multica.Agent("Reviewer", {
 *   name: "Reviewer",
 *   runtime,
 *   instructions: "Review pull requests and leave actionable comments.",
 * });
 * ```
 *
 * **Example:** Workspace-visible agent with a concurrency limit
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ provider: "claude" });
 * const triage = yield* Multica.Agent("Triage", {
 *   name: "Triage",
 *   runtime,
 *   visibility: "workspace",
 *   maxConcurrentTasks: 2,
 * });
 * ```
 *
 * ### Choosing a model
 * `RuntimeModel.lookup` checks that the runtime offers the model at plan time.
 *
 * **Example:** Runtime and model together
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const model = Multica.RuntimeModel.lookup({ runtime, id: "claude-opus-5-5" });
 * const planner = yield* Multica.Agent("Planner", {
 *   name: "Planner",
 *   runtime: model,
 *   thinkingLevel: "high",
 * });
 * ```
 *
 * ### Skills and MCP servers
 * `skills` replaces the agent's skill list. `mcpServers` takes MCP server specs
 * and `McpServer` resources. A spec (`{ name, config }`) stays on this agent
 * alone, and the specs in the list are all of the agent's own servers. A
 * resource or `{ serverId }` is bound by reference; bindings left out of a later
 * list are detached, and bindings made elsewhere are kept. A spec may not share
 * a name with a server bound in the same list.
 *
 * **Example:** Agent with skills, a shared server, and its own local server
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Checklist = Multica.Skill("Checklist", { name: "checklist", content: "# Checklist" });
 * const Docs = Multica.McpServer("Docs", {
 *   name: "docs",
 *   config: Multica.McpConfig.make({ type: "http", url: "https://mcp.example.com/docs" }),
 * });
 * const writer = yield* Multica.Agent("Writer", {
 *   name: "Writer",
 *   runtime,
 *   skills: [Checklist],
 *   mcpServers: [
 *     Docs,
 *     { name: "files", config: Multica.McpConfig.make({ command: "npx", args: ["-y", "mcp-server-filesystem", "/srv/data"] }) },
 *   ],
 * });
 * ```
 *
 * ### Environment and apps
 * `customEnv` values are sent as secrets. `apps` connects Composio toolkits.
 *
 * **Example:** Environment variables and a GitHub toolkit
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const releaser = yield* Multica.Agent("Releaser", {
 *   name: "Releaser",
 *   runtime,
 *   customEnv: { NPM_TOKEN: Redacted.make("npm-token-value") },
 *   apps: [{ toolkitSlug: "github", accountScope: "team", level: "confirm_writes" }],
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Agent = declarable<Agent>()(Resource<Agent>("Multica.Agent"));
export const AgentProvider = () =>
  Provider.effect(
    Agent,
    Client.use((client) =>
      Effect.succeed({
        ...agentLifecycle(client),
        // multica server/internal/handler/runtime_profile.go: profile delete returns 409 while an active agent uses it.
        nuke: { dependsOn: ["Multica.RuntimeProfile"] },
      }),
    ),
  );

export type Squad = Managed<"Squad", SquadProps, "squad">;
/**
 * A Multica squad: a team of agents and members with a leader agent. Assign
 * issues or autopilots to the squad instead of to one agent.
 *
 * Alchemy writes no ownership marker; it finds a squad whose create response was
 * lost by its name. Destroying the resource archives the squad.
 *
 * ### Creating a Squad
 * **Example:** Squad led by an agent
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Lead = Multica.Agent("Lead", { name: "Lead", runtime });
 * const squad = yield* Multica.Squad("Core", {
 *   name: "Core",
 *   leader: Lead,
 *   instructions: "Plan work into small slices and review each one.",
 * });
 * ```
 *
 * ### Adding members
 * Add members with `SquadMember`.
 *
 * **Example:** Squad with an agent member and a human member
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Lead = Multica.Agent("Lead", { name: "Lead", runtime });
 * const Builder = Multica.Agent("Builder", { name: "Builder", runtime });
 * const Core = Multica.Squad("Core", { name: "Core", leader: Lead });
 * yield* Multica.SquadMember("CoreBuilder", { squad: Core, agent: Builder, role: "builds slices" });
 * yield* Multica.SquadMember("CoreReviewer", {
 *   squad: Core,
 *   member: Multica.WorkspaceMember.lookup({ email: "reviewer@example.com" }),
 *   role: "approves releases",
 * });
 * ```
 *
 * ### Handoff mode
 * **Example:** Members hand off to each other directly
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Lead = Multica.Agent("Lead", { name: "Lead", runtime });
 * const squad = yield* Multica.Squad("Pairs", { name: "Pairs", leader: Lead, handoffMode: "direct" });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Squad = declarable<Squad>()(Resource<Squad>("Multica.Squad"));
export const SquadProvider = () =>
  Provider.effect(
    Squad,
    Client.use((client) => Effect.succeed(squadLifecycle(client))),
  );

export type SquadMember = Resource<
  "Multica.SquadMember", SquadMemberProps, typeof squadMemberRecord.Type, never, Providers, MembershipKey
>;
/**
 * One agent or human member of a squad.
 *
 * :::caution
 * Changing `squad`, `agent`, `member`, or `memberId` replaces the membership.
 * Changing `role` updates it in place.
 * :::
 *
 * Destroying the resource removes the member. Removing the squad's leader is
 * skipped, since Multica keeps the leader as a member.
 *
 * ### Adding a member
 * **Example:** Agent member with a role
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Lead = Multica.Agent("Lead", { name: "Lead", runtime });
 * const Builder = Multica.Agent("Builder", { name: "Builder", runtime });
 * const Core = Multica.Squad("Core", { name: "Core", leader: Lead });
 * yield* Multica.SquadMember("CoreBuilder", { squad: Core, agent: Builder, role: "builds slices" });
 * ```
 *
 * @resource
 * @product Multica
 */
export const SquadMember = declarable<SquadMember>()(Resource<SquadMember>("Multica.SquadMember"));
export const SquadMemberProvider = () =>
  Provider.effect(SquadMember, Client.use((client) => Effect.succeed(memberLifecycle(client))));

export type Autopilot = Managed<"Autopilot", AutopilotProps, "autopilot">;
/**
 * A Multica autopilot: recurring or event-driven work assigned to an agent or a
 * squad. Each run either files an issue (`create_issue`) or runs without one
 * (`run_only`). Add `AutopilotScheduleTrigger` or `AutopilotWebhookTrigger` to start runs.
 *
 * Alchemy writes no ownership marker; it finds an autopilot whose create response
 * was lost by its title. Destroying the resource deletes the autopilot and its
 * triggers.
 *
 * ### Creating an Autopilot
 * **Example:** Weekly triage assigned to an agent
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Triage = Multica.Agent("Triage", { name: "Triage", runtime });
 * const autopilot = yield* Multica.Autopilot("WeeklyTriage", {
 *   title: "Weekly triage",
 *   description: "Label and prioritize every new issue.",
 *   assignee: Triage,
 *   executionMode: "run_only",
 * });
 * ```
 *
 * ### Subscribers
 * **Example:** Subscribe members to every issue the autopilot creates
 * ```typescript
 * const reviewer = Multica.WorkspaceMember.lookup({ email: "reviewer@example.com" });
 * yield* Multica.Autopilot("Releases", {
 *   title: "Release notes",
 *   assignee: Writer,
 *   executionMode: "create_issue",
 *   subscribers: [reviewer, ownerUserId],
 * });
 * ```
 *
 * ### Filing issues in a project
 * **Example:** One issue per run, assigned to a squad
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Lead = Multica.Agent("Lead", { name: "Lead", runtime });
 * const Core = Multica.Squad("Core", { name: "Core", leader: Lead });
 * const Maintenance = Multica.Project("Maintenance", { title: "Maintenance" });
 * const autopilot = yield* Multica.Autopilot("DependencyBumps", {
 *   title: "Dependency bumps",
 *   assignee: Core,
 *   project: Maintenance,
 *   executionMode: "create_issue",
 *   issueTitleTemplate: "Dependency bumps for {{date}}",
 * });
 * ```
 *
 * ### Schedules and webhooks
 * **Example:** Run every weekday morning and on new pull requests
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Reviewer = Multica.Agent("Reviewer", { name: "Reviewer", runtime });
 * const Review = Multica.Autopilot("Review", {
 *   title: "Review",
 *   assignee: Reviewer,
 *   executionMode: "run_only",
 * });
 * yield* Multica.AutopilotScheduleTrigger("Weekdays", {
 *   autopilot: Review,
 *   cron: Cron.parseUnsafe("0 9 * * 1-5", "America/New_York"),
 * });
 * yield* Multica.AutopilotWebhookTrigger("PullRequests", {
 *   autopilot: Review,
 *   provider: "github",
 *   eventFilters: [{ event: "pull_request", actions: ["opened"] }],
 * });
 * ```
 *
 * ### Pausing
 * **Example:** Pause runs without removing the autopilot
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Triage = Multica.Agent("Triage", { name: "Triage", runtime });
 * const autopilot = yield* Multica.Autopilot("WeeklyTriage", {
 *   title: "Weekly triage",
 *   assignee: Triage,
 *   executionMode: "run_only",
 *   status: "paused",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const Autopilot = declarable<Autopilot>()(Resource<Autopilot>("Multica.Autopilot"));
export const AutopilotProvider = () =>
  Provider.effect(
    Autopilot,
    Client.use((client) => Effect.succeed(autopilotLifecycle(client))),
  );

export type AutopilotScheduleTrigger = Resource<
  "Multica.AutopilotScheduleTrigger", ScheduleTriggerInputs, typeof autopilotTriggerRecord.Type, never, Providers,
  { autopilotId: string; id: string }
>;
const scheduleTriggerResource = declarable<AutopilotScheduleTrigger>()(Resource<AutopilotScheduleTrigger>("Multica.AutopilotScheduleTrigger"));
/**
 * A cron schedule that starts an autopilot run. Pass an Effect `Cron` at second
 * zero; Alchemy stores it as Multica's five-field cron and timezone.
 *
 * Alchemy writes no ownership marker; it finds a trigger whose create response was
 * lost by its autopilot, label and schedule. Destroying the resource deletes the trigger.
 *
 * :::caution
 * Changing `autopilot` replaces the trigger.
 * :::
 *
 * ### Scheduling runs
 * **Example:** Weekdays at 09:00 New York time
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Triage = Multica.Agent("Triage", { name: "Triage", runtime });
 * const TriageAutopilot = Multica.Autopilot("Triage", {
 *   title: "Triage", assignee: Triage, executionMode: "run_only",
 * });
 * yield* Multica.AutopilotScheduleTrigger("Weekdays", {
 *   autopilot: TriageAutopilot,
 *   label: "weekday mornings",
 *   cron: Cron.parseUnsafe("0 9 * * 1-5", "America/New_York"),
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export function AutopilotScheduleTrigger(
  id: string,
  { cron, timezone, ...props }: DeclaredProps<Omit<AutopilotScheduleTriggerProps, "cron">> & Pick<AutopilotScheduleTriggerProps, "cron">,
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
/**
 * A webhook endpoint that starts an autopilot run. Read the endpoint from the
 * `webhookUrl` attribute and register it with the sender.
 *
 * Alchemy writes no ownership marker; it finds a trigger whose create response was
 * lost by its autopilot, label and provider. Destroying the resource deletes the
 * trigger and its URL.
 *
 * :::caution
 * Changing `autopilot` or `provider` replaces the trigger, which gives it a new URL.
 * :::
 *
 * ### Receiving webhooks
 * **Example:** GitHub pull requests into `main`, verified with a secret
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Reviewer = Multica.Agent("Reviewer", { name: "Reviewer", runtime });
 * const Review = Multica.Autopilot("Review", {
 *   title: "Review", assignee: Reviewer, executionMode: "run_only",
 * });
 * const trigger = yield* Multica.AutopilotWebhookTrigger("PullRequests", {
 *   autopilot: Review,
 *   provider: "github",
 *   signingSecret: Redacted.make("webhook-secret"),
 *   eventFilters: [{
 *     event: "pull_request",
 *     actions: ["opened", "synchronize"],
 *     conditions: [{ path: "pull_request.base.ref", op: "equals", value: "main" }],
 *   }],
 * });
 * return { webhookUrl: trigger.webhookUrl };
 * ```
 *
 * @resource
 * @product Multica
 */
export const AutopilotWebhookTrigger = declarable<AutopilotWebhookTrigger>()(Resource<AutopilotWebhookTrigger>("Multica.AutopilotWebhookTrigger"));
export const AutopilotWebhookTriggerProvider = () =>
  Provider.effect(AutopilotWebhookTrigger, Client.use((client) => Effect.succeed(webhookTriggerLifecycle(client))));

export type AutopilotCollaborator = Resource<
  "Multica.AutopilotCollaborator", AutopilotCollaboratorProps, AutopilotCollaboratorKey, never, Providers, AutopilotCollaboratorKey
>;
/**
 * A workspace member who may edit an autopilot. Changing the autopilot or member
 * adds the new collaborator and removes the old one. Destroying the resource
 * removes the collaborator.
 *
 * ### Adding a collaborator
 * **Example:** Let a member edit an autopilot
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Triage = Multica.Agent("Triage", { name: "Triage", runtime });
 * const TriageAutopilot = Multica.Autopilot("Triage", {
 *   title: "Triage", assignee: Triage, executionMode: "run_only",
 * });
 * yield* Multica.AutopilotCollaborator("Owner", {
 *   autopilot: TriageAutopilot,
 *   member: Multica.WorkspaceMember.lookup({ email: "owner@example.com" }),
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const AutopilotCollaborator = declarable<AutopilotCollaborator>()(Resource<AutopilotCollaborator>("Multica.AutopilotCollaborator"));
export const AutopilotCollaboratorProvider = () =>
  Provider.effect(AutopilotCollaborator, Client.use((client) => Effect.succeed(collaboratorLifecycle(client))));

export type IssueView = Managed<"IssueView", IssueViewProps, "issueView">;
/**
 * A saved issue view: a named filter, grouping, and sort shown as a tab in the
 * workspace, a project, or "My issues".
 *
 * View names are not unique, so Alchemy stores an `alchemy:instance` key in the
 * view's `display` document, which Multica does not show, to find it again after
 * a lost create response.
 * Destroying the resource deletes the view.
 *
 * :::caution
 * Changing `scope` or `project` replaces the view.
 * :::
 *
 * ### Creating a view
 * **Example:** Workspace board of open bugs
 * ```typescript
 * const Bug = Multica.Label("Bug", { name: "bug", color: "#d73a4a" });
 * const bugs = yield* Multica.IssueView("OpenBugs", {
 *   name: "Open bugs",
 *   visibility: "workspace",
 *   query: { labelFilters: [Bug], statusFilters: ["todo", "in_progress", "in_review"] },
 *   display: { viewMode: "board" },
 * });
 * ```
 *
 * **Example:** View in a project
 * ```typescript
 * const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });
 * const view = yield* Multica.IssueView("RoadmapTable", {
 *   name: "Everything",
 *   scope: "project",
 *   project: Roadmap,
 *   display: { viewMode: "table" },
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const IssueView = declarable<IssueView>()(Resource<IssueView>("Multica.IssueView"));
export const IssueViewProvider = () => Provider.effect(IssueView, Client.use((client) =>
  Effect.succeed(issueViewLifecycle(client))));

export type IssueViewPreference = Resource<"Multica.IssueViewPreference", IssueViewPreferenceProps,
  typeof records.issueViewPreference.Type, never, Providers>;
/**
 * The tab order and hidden tabs of one view bar, for the member who owns the
 * token. Preferences are per member, so destroying the resource only stops
 * Alchemy managing it; the preference stays.
 *
 * :::caution
 * Changing `scope` or `project` replaces the preference.
 * :::
 *
 * ### Ordering tabs
 * **Example:** Put a saved view first in the workspace bar
 * ```typescript
 * const Triage = Multica.IssueView("Triage", { name: "Triage", visibility: "workspace" });
 * yield* Multica.IssueViewPreference("WorkspaceTabs", {
 *   order: [Triage],
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const IssueViewPreference = declarable<IssueViewPreference>()(Resource<IssueViewPreference>("Multica.IssueViewPreference"));
export const IssueViewPreferenceProvider = () => Provider.effect(IssueViewPreference, Client.use((client) =>
  Effect.succeed(issueViewPreferenceLifecycle(client))));

const StepDeclaration = Symbol.for("alchemy-multica/IssueWorkflowStep");
type StepDeclaration = { readonly [StepDeclaration]: { id: string; props: unknown } };
const isStepDeclaration = (value: unknown): value is StepDeclaration =>
  typeof value === "object" && value !== null && StepDeclaration in value;

/**
 * Yields a workflow's step declarations so each step's logical ID is
 * `<Workflow>/<Step>`. What a step references keeps its own logical ID: the
 * step's props are resolved first, outside the workflow's namespace.
 */
function withStepNamespace<C extends (id: string, props: any) => unknown>(resource: C): C {
  const child = (id: string, step: StepDeclaration) => {
    const { id: stepId, props } = step[StepDeclaration];
    return Effect.flatMap(resolveDeclarations(props as never), (resolvedProps) =>
      Namespace.push(id, stepResource(stepId, resolvedProps as never)));
  };
  return new Proxy(resource, {
    apply: (target, self, [id, props]: [string, { steps?: unknown }]) =>
      Reflect.apply(target, self, [
        id,
        Array.isArray(props?.steps)
          ? { ...props, steps: props.steps.map((step) => (isStepDeclaration(step) ? child(id, step) : step)) }
          : props,
      ]),
  });
}

export type IssueStatus = Resource<
  "Multica.IssueStatus", IssueStatusProps, IssueStatusAttributes, never, Providers, { id: string }
>;
/**
 * A custom workspace issue status. Workflows share statuses, so declare one
 * once and reference it from each workflow step with `IssueStatusSpec.managed`.
 *
 * Renaming the status keeps its ID, its key, and the issues on it. Changing
 * `category` or `key` replaces it. Destroying the resource archives the
 * status, which Multica refuses while an issue or a workflow still uses it.
 *
 * A status with the same name that already exists, such as one a workflow
 * created with `newStatus`, is reported as unowned. Deploy with `--adopt` to
 * manage it.
 *
 * ### Declaring a status
 * **Example:** A status for issues waiting on a maintainer
 * ```typescript
 * export const NeedsMaintainerInput = Multica.IssueStatus("NeedsMaintainerInput", {
 *   name: "Needs maintainer input",
 *   category: "started",
 *   color: "#3478b9",
 *   icon: "half",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const IssueStatus = declarable<IssueStatus>()(Resource<IssueStatus>("Multica.IssueStatus"));
export const IssueStatusProvider = () =>
  Provider.effect(IssueStatus, Client.use((client) => Effect.succeed(issueStatusLifecycle(client))));

export type IssueWorkflowStep = Resource<
  "Multica.IssueWorkflowStep", IssueWorkflowStepProps, IssueWorkflowStepAttributes, never, Providers
>;
/**
 * One column of an `IssueWorkflow`: its status, who picks up issues that
 * enter it, their instructions, and where they move the issue next or back.
 *
 * Declare steps in the workflow's `steps`, unyielded. Each gets the logical ID
 * `<Workflow>/<Step>`, so editing a step updates it in place. A step makes no
 * request of its own: the workflow resolves every step, checks the routes,
 * and publishes them in one update. The order of `steps` sets the column
 * order, except that Multica keeps backlog and todo first and blocked, done,
 * and cancelled last.
 * Use `newStatus` instead of `status` to create a status in the workflow write.
 * Multica derives its key or reuses an active status with the same name.
 * Creating a status in a named workflow's write leaves it off Default.
 *
 * ### Declaring steps
 * **Example:** Triage, build, and review with routes between them
 * ```typescript
 * const status = {
 *   todo: Multica.IssueStatusSpec.builtIn("todo"),
 *   inProgress: Multica.IssueStatusSpec.builtIn("in_progress"),
 *   inReview: Multica.IssueStatusSpec.builtIn("in_review"),
 *   done: Multica.IssueStatusSpec.builtIn("done"),
 * };
 * const Step = Multica.IssueWorkflowStep;
 *
 * export const Delivery = Multica.IssueWorkflow("Delivery", {
 *   name: "Delivery",
 *   steps: [
 *     Step("Triage", {
 *       status: status.todo,
 *       assignTo: Multica.WorkflowAssignee.ProjectLead,
 *       instructions: "Confirm the scope and write acceptance criteria.",
 *       next: status.inProgress,
 *     }),
 *     Step("Build", {
 *       status: status.inProgress,
 *       assignTo: Builder,
 *       instructions: "Implement the change and link the pull request.",
 *       next: status.inReview,
 *       back: status.todo,
 *     }),
 *     Step("Review", {
 *       status: status.inReview,
 *       assignTo: Reviewers,
 *       instructions: Multica.prompt`Review the pull request against the acceptance criteria.`,
 *       next: status.done,
 *       back: status.inProgress,
 *     }),
 *     Step("Complete", { status: status.done }),
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
const stepResource = declarable<IssueWorkflowStep>()(Resource<IssueWorkflowStep>("Multica.IssueWorkflowStep"));
export const IssueWorkflowStep = Object.assign(
  (id: string, props: DeclaredProps<IssueWorkflowStepProps>): Effect.Effect<IssueWorkflowStep, never, Providers> =>
    Object.assign(stepResource(id, props), { [StepDeclaration]: { id, props } }),
  { Type: "Multica.IssueWorkflowStep" as const },
);
export const IssueWorkflowStepProvider = () =>
  Provider.effect(stepResource, Effect.succeed(issueWorkflowStepLifecycle()));

export type IssueWorkflow = Managed<"IssueWorkflow", IssueWorkflowProps, "issueWorkflow">;
/**
 * A named issue workflow: the board columns, who handles each column, and where
 * issues move next. Projects opt in with `workflow`; the rest use the workspace
 * Default (manage that one with `DefaultIssueWorkflow`).
 *
 * Declare columns as `IssueWorkflowStep` child resources (see there), or
 * inline as below. `onRemove` moves issues off a status on the update that
 * removes it.
 *
 * Alchemy writes no ownership marker; it finds a workflow whose create response
 * was lost by its name. Destroying the resource deletes the workflow. Multica
 * refuses while a project still uses it, so switch those projects first.
 *
 * ### Creating a workflow
 * **Example:** Columns from existing statuses
 * ```typescript
 * const workflow = yield* Multica.IssueWorkflow("Simple", {
 *   name: "Simple",
 *   steps: [{ statusKey: "todo" }, { statusKey: "in_progress" }, { statusKey: "done" }],
 * });
 * ```
 *
 * ### New statuses
 * `newStatus` reuses an active workspace status with the same name, or creates
 * it. Category, color, and icon apply only on creation.
 *
 * **Example:** A QA column
 * ```typescript
 * const workflow = yield* Multica.IssueWorkflow("Release", {
 *   name: "Release",
 *   steps: [
 *     { statusKey: "todo" },
 *     { newStatus: { name: "Release QA", category: "started", color: "#3478b9", icon: "half" } },
 *     { statusKey: "done" },
 *   ],
 * });
 * ```
 *
 * ### Handoffs
 * **Example:** An agent reviews each issue and sends it on or back
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const Reviewer = Multica.Agent("Reviewer", { name: "Reviewer", runtime });
 * const workflow = yield* Multica.IssueWorkflow("Review", {
 *   name: "Review",
 *   steps: [
 *     { statusKey: "todo" },
 *     {
 *       statusKey: "in_review",
 *       handler: Reviewer,
 *       instructions: "Check the release notes and test results.",
 *       nextStatusKey: "done",
 *       backStatusKey: "todo",
 *     },
 *     { statusKey: "done" },
 *   ],
 * });
 * ```
 *
 * ### Removing a status in use
 * **Example:** Move issues off a removed column
 * ```typescript
 * const workflow = yield* Multica.IssueWorkflow("Simple", {
 *   name: "Simple",
 *   steps: [{ statusKey: "todo" }, { statusKey: "done" }],
 *   statusMapping: { in_progress: "todo" },
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
const issueWorkflowResource = declarable<IssueWorkflow>()(Resource<IssueWorkflow>("Multica.IssueWorkflow"));
export const IssueWorkflow = withStepNamespace(issueWorkflowResource);
export const IssueWorkflowProvider = () =>
  Provider.effect(issueWorkflowResource, Client.use((client) => Effect.succeed(issueWorkflowLifecycle(client))));

export type SystemWakeup = Resource<
  "Multica.SystemWakeup", SystemWakeupProps, SystemWakeupAttributes, never, Providers, Pick<SystemWakeupProps, "rule">
>;
/**
 * A workspace system wakeup rule. Multica defines the rules; this resource changes
 * whether one is on and its instruction. Fields you leave unset keep their
 * current value. Destroying the resource only stops Alchemy managing the rule.
 *
 * ### Configuring a rule
 * **Example:** Wake parent assignees with a custom instruction
 * ```typescript
 * yield* Multica.SystemWakeup("ChildDone", {
 *   rule: "child_done",
 *   enabled: true,
 *   instruction: "A sub-issue finished. Check whether the parent is ready to close.",
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const SystemWakeup = declarable<SystemWakeup>()(Resource<SystemWakeup>("Multica.SystemWakeup"));
export const SystemWakeupProvider = () =>
  Provider.effect(SystemWakeup, Client.use((client) => Effect.succeed(systemWakeupLifecycle(client))));

export type DefaultIssueWorkflow = Resource<
  "Multica.DefaultIssueWorkflow", DefaultIssueWorkflowProps, typeof records.issueWorkflow.Type, never, Providers
>;
/**
 * The workspace's built-in Default workflow, used by projects without a named
 * workflow. Declare it at most once per workspace. Supplying `steps` replaces the
 * columns; omit it to change only the description. Destroying the resource only
 * stops Alchemy managing it, since Multica never deletes the Default.
 *
 * ### Editing the Default
 * **Example:** Change the Default's description
 * ```typescript
 * yield* Multica.DefaultIssueWorkflow("WorkspaceDefault", {
 *   description: "Used by projects without a named workflow.",
 * });
 * ```
 *
 * **Example:** Replace the Default's columns
 * ```typescript
 * yield* Multica.DefaultIssueWorkflow("WorkspaceDefault", {
 *   steps: [{ statusKey: "backlog" }, { statusKey: "todo" }, { statusKey: "in_progress" }, { statusKey: "done" }],
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
const defaultIssueWorkflowResource = declarable<DefaultIssueWorkflow>()(Resource<DefaultIssueWorkflow>("Multica.DefaultIssueWorkflow"));
export const DefaultIssueWorkflow = withStepNamespace(defaultIssueWorkflowResource);
export const DefaultIssueWorkflowProvider = () =>
  Provider.effect(defaultIssueWorkflowResource, Client.use((client) => Effect.succeed(defaultWorkflowLifecycle(client))));

export type McpServer = Managed<"McpServer", McpServerProps, "mcpServer">;
/**
 * A workspace MCP server that agents attach through their `mcpServers` prop. Its
 * props are an MCP server spec, the same `{ name, config }` an agent can hold
 * inline. The configuration is sent as a secret.
 *
 * MCP servers have no field for an ownership marker. If a server with the same
 * name already exists, Alchemy reports it as unowned and adopts it only with
 * `--adopt`. `alchemy nuke` skips MCP servers for the same reason. Destroying the
 * resource deletes the server.
 *
 * ### Creating a server
 * **Example:** Remote server with a header
 * ```typescript
 * const docs = yield* Multica.McpServer("Docs", {
 *   name: "docs",
 *   config: Multica.McpConfig.make({
 *     type: "http",
 *     url: "https://mcp.example.com/docs",
 *     headers: { Authorization: "Bearer docs-token" },
 *   }),
 * });
 * ```
 *
 * **Example:** Local command
 * ```typescript
 * const files = yield* Multica.McpServer("Files", {
 *   name: "files",
 *   config: Multica.McpConfig.make({ command: "npx", args: ["-y", "mcp-server-filesystem", "/srv/data"] }),
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const McpServer = declarable<McpServer>()(Resource<McpServer>("Multica.McpServer"));
export const McpServerProvider = () => Provider.effect(McpServer, Client.use((client) =>
  Effect.succeed(mcpServerLifecycle(client))));

export type RuntimeProfile = Managed<"RuntimeProfile", RuntimeProfileProps, "runtimeProfile">;
/**
 * A runtime profile: a command that daemons launch as an agent runtime. Daemons
 * register one runtime per profile they can run.
 *
 * Alchemy writes no ownership marker; it finds a profile whose create response was
 * lost by its display name. Destroying the resource deletes the profile and its
 * runtimes. Multica refuses while an active agent uses one of them.
 *
 * :::caution
 * Changing `runtimeType` or `protocolFamily`, or changing `daemonId` on a profile
 * already bound to a daemon, replaces the profile. When the display name stays the
 * same, the old profile is deleted before the new one is created.
 * :::
 *
 * ### Creating a profile
 * **Example:** Claude Code with fixed arguments
 * ```typescript
 * const profile = yield* Multica.RuntimeProfile("ClaudeReview", {
 *   displayName: "Claude (review)",
 *   runtimeType: "claude",
 *   commandName: "claude",
 *   fixedArgs: ["--permission-mode", "plan"],
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const RuntimeProfile = declarable<RuntimeProfile>()(Resource<RuntimeProfile>("Multica.RuntimeProfile"));
export const RuntimeProfileProvider = () => Provider.effect(RuntimeProfile, Client.use((client) =>
  Effect.succeed(runtimeProfileLifecycle(client))));

export type RuntimeSettings = Resource<
  "Multica.RuntimeSettings", RuntimeSettingsProps, typeof records.runtime.Type, never, Providers
>;
/**
 * Settings for a runtime that a daemon registered: its display name, concurrency,
 * and who may use it. The daemon owns the runtime, so destroying the resource only
 * stops Alchemy managing these settings.
 *
 * ### Configuring a runtime
 * **Example:** Rename and share a runtime
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Pi (GXT62XDF32)" });
 * yield* Multica.RuntimeSettings("BuildHost", {
 *   runtime,
 *   customName: "Build host",
 *   visibility: "private",
 *   sharedWith: ["bf281d9b-0000-4000-8000-000000000000"],
 *   maxConcurrentTasks: 4,
 * });
 * ```
 *
 * @resource
 * @product Multica
 */
export const RuntimeSettings = declarable<RuntimeSettings>()(Resource<RuntimeSettings>("Multica.RuntimeSettings"));
export const RuntimeSettingsProvider = () => Provider.effect(RuntimeSettings, Client.use((client) =>
  Effect.succeed(runtimeSettingsLifecycle(client))));

/**
 * Selects a runtime by ID, or by any mix of display name, provider, daemon, and
 * profile. The selection must match exactly one runtime.
 */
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

/**
 * A runtime that a daemon registered. `Runtime` is lookup-only: daemons create
 * runtimes, and Alchemy reads them. The lookup fails when more than one runtime
 * matches.
 *
 * ### Referencing a runtime
 * **Example:** By display name, by provider, or by ID
 * ```typescript
 * const byName = Multica.Runtime.lookup({ name: "Build host" });
 * const byProvider = Multica.Runtime.lookup({ provider: "codex", daemonId: "01a1c758-8118-7059-a0ac-312f78a68983" });
 * const byId = Multica.Runtime.lookup({ id: "5d805bb5-f682-4c97-ae6f-f3fb193691fb" });
 * const agent = yield* Multica.Agent("Reviewer", { name: "Reviewer", runtime: byName });
 * ```
 *
 * @resource
 * @product Multica
 */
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
          const runtimes = yield* client.runAs(S.Array(records.runtime))(Multica.listRuntimes, {});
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

/**
 * A model a runtime offers. `RuntimeModel` is lookup-only. The lookup asks the
 * runtime's daemon for its model catalog, so the daemon must be online. It waits
 * up to about 45 seconds for the catalog.
 *
 * ### Choosing a model
 * **Example:** Pin an agent to a model the runtime offers
 * ```typescript
 * const runtime = Multica.Runtime.lookup({ name: "Build host" });
 * const model = Multica.RuntimeModel.lookup({ runtime, id: "claude-opus-5-5" });
 * const agent = yield* Multica.Agent("Planner", { name: "Planner", runtime: model });
 * ```
 *
 * @resource
 * @product Multica
 */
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

/**
 * The Multica providers for an Alchemy stack.
 *
 * Credentials come from, in order: `options`; `MULTICA_TOKEN`,
 * `MULTICA_SERVER_URL`, and `MULTICA_WORKSPACE_ID` in the environment or `.env`;
 * then the selected Alchemy profile (`alchemy profile edit --add Multica`). The
 * workspace is selected automatically when the token can see exactly one.
 * Building the layer makes no request.
 *
 * **Example:** Stack with the Multica providers
 * ```typescript
 * export const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });
 *
 * export default Alchemy.Stack(
 *   "Engineering",
 *   { providers: Multica.providers(), state: Alchemy.localState() },
 *   Effect.gen(function* () {
 *     const project = yield* Roadmap;
 *     return { projectId: project.id };
 *   }),
 * );
 * ```
 */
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
      defaultIssueWorkflowResource,
      SystemWakeup,
      IssueView,
      IssueViewPreference,
      issueWorkflowResource,
      stepResource,
      IssueStatus,
      Label,
      assignmentResource,
      workspaceMemberReference,
      Project,
      ProjectFolder,
      ProjectMember,
      QuickAction,
      propertyResource,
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
        SystemWakeupProvider(),
        IssueViewProvider(),
        IssueViewPreferenceProvider(),
        IssueWorkflowProvider(),
        IssueWorkflowStepProvider(),
        IssueStatusProvider(),
        LabelProvider(),
        LabelAssignmentProvider(),
        WorkspaceMemberProvider(),
        ProjectProvider(),
        ProjectFolderProvider(),
        ProjectMemberProvider(),
        QuickActionProvider(),
        PropertyProvider(),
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
    Layer.provideMerge(clientLayer(options)),
    Layer.provideMerge(MulticaAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
