# Multica provider for Alchemy

Use a Multica personal access token to manage agents, autopilots, issue workflows, labels, projects, skills, and squads from an Alchemy stack. The package also includes a standalone Effect HTTP client for the Multica server API.

> [!NOTE]
> This package is in beta until it moves onto a distilled Multica SDK. Expect breaking changes to the standalone HTTP client (`makeClient`, `api`, `MulticaError`) when that happens.

## Install

```sh
npm install alchemy-multica-provider@beta alchemy@2.0.0-beta.88 effect@4.2.1
```

Under Node, Alchemy also needs `@effect/platform-node` in your project. Bun loads the package's TypeScript source directly; Node loads the compiled `lib/`.

## Configure a stack

Store a Multica personal access token in an Alchemy profile:

```sh
alchemy profile edit --add Multica
```

The profile holds the token, an optional server URL (default `https://api.multica.ai`) and an optional workspace UUID. HTTP, HTTPS, ports, and reverse-proxy path prefixes are supported. In CI, or whenever they are set, `MULTICA_TOKEN`, `MULTICA_SERVER_URL` and `MULTICA_WORKSPACE_ID` take precedence over the profile. `providers()` also takes `{ token, serverUrl, workspace }`. Every field is optional, and one left out falls back to the environment and then the profile. The token can be a string, an Effect `Redacted<string>` or a `Config`.

The provider selects the workspace automatically when the token can see exactly one. Credentials and the workspace are resolved on the first API call, so building the providers layer makes no request.

### Deploy stages into different workspaces

Set `workspace` to a UUID, `{ id }`, `{ slug }` or `{ name }`, or to a function of the stage. `Multica.byStage` covers the common case, and `default` applies to every stage without its own entry:

```ts
Multica.providers({
  workspace: Multica.byStage({
    prod: { slug: "acme" },
    default: { slug: "sandbox" },
  }),
});
```

A slug or name must match exactly one workspace the token can see. Each run logs its target, for example `Multica: stage live_jdoe → workspace "Sandbox" (sandbox)`. Two checks keep a stage in its workspace:

- A workspace set in code must agree with `MULTICA_WORKSPACE_ID` when that is set, so a `.env` pointing at production fails the deploy instead of overriding the code.
- A stage stays in the workspace its resources were deployed into. When the selection resolves to another workspace, the provider fails instead of creating every resource again there. To move a stage, destroy it, then deploy it to the new workspace.

`workspaceId` still works as `workspace: { id }`, and is deprecated.

```ts
import * as Alchemy from "alchemy";
import { Effect } from "effect";
import * as Multica from "alchemy-multica-provider";

export const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });

export default Alchemy.Stack(
  "Engineering",
  { providers: Multica.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const project = yield* Roadmap;
    return { projectId: project.id };
  }),
);
```

Pass another resource into a relationship input, such as `leader` on a squad, `lead` on a project, or `assignee` on an autopilot. The input takes the resource's declaration without `yield*`, at any depth (for example `skills: [Checklist]`), so a stack can declare its resources as top-level constants:

```ts
export const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });

export const Source = Multica.ProjectRepository("Source", {
  project: Roadmap,
  url: "https://github.com/acme/app",
  ref: "main",
});
```

Alchemy yields `Roadmap` when it yields `Source`, so the plan creates the project first and destroys it last. The stack yields only the resources whose outputs it reads and the ones nothing else references; the examples below follow that convention. A yielded resource works in the same inputs. The provider translates those references into Multica IDs when it sends the request. Explicit IDs use camelCase fields such as `projectId`. When upgrading a stack, rename snake_case props and output accessors to camelCase. Enum strings keep their Multica spelling, for example `executionMode: "create_issue"`.

### Mention resources in prompts

Agent and squad `instructions`, an autopilot's `description`, an issue workflow step's `instructions` and a quick action's `prompt` also take `Multica.prompt`, a template that names other resources by their deployed name and ID:

```ts
export const Bug = Multica.Label("Bug", { name: "bug", color: "#d73a4a" });

export const Triage = Multica.Agent("Triage", {
  name: "Triage",
  runtime,
  instructions: Multica.prompt`
    File the issue in ${Roadmap}, assigned to ${Core}.
    Add ${Bug}.
  `,
});
// File the issue in the "Roadmap" project (ID 0f3c…), assigned to the "Core" squad (ID 8a21…).
// Add the "bug" label (ID 5d0e…).
```

Each mention renders as `the "<name>" <kind> (ID <id>)`, using a project's or autopilot's `title`, a runtime profile's `displayName` and every other resource's `name`. Workspace and project members render as `the "<name>" member (user ID <id>)`. A mention can be a declaration, a yielded resource, a lookup, an `Output`, a plain value, or a thunk such as `${() => Core}` when `Core` is declared later or in a module that imports this one. Mentioned resources become dependencies: the plan creates them first, and renaming one rewrites the text on the next deploy. Shared indentation and outer blank lines are removed.

Two resources that mention each other through their props, such as an agent whose instructions mention the squad it leads, fail to plan with a `DeclarationCycleError`. Inside a stack program, ``yield* Multica.prompt`…` `` gives the rendered `Output<string>`.

Top-level managed resources support lookup by UUID, for example `Multica.Project.lookup({ id: projectId })`. Multica has no tags, and Alchemy writes no ownership marker into descriptions or labels. Where Multica has a field it does not show, Alchemy keeps ownership there: issue views use their display document, and remote skills `config.alchemy_instance_id`.

When a create succeeded but its HTTP response was lost, the next deploy recovers it by natural key: an agent, squad, skill or workflow by name, a project or autopilot by title, a label by name and resource type, a profile by display name, and a trigger by its autopilot and configuration. Recovery runs only for a create the stage's records show as started and unfinished, and only matches objects the token's user created. If more than one matches, the deploy fails and names them rather than guess. A fresh create never claims an existing object by name; for agents, whose names are unique, an existing agent needs `--adopt`.

`alchemy unsafe nuke` deletes only the objects recorded in the stage's state. It cannot find objects whose records were lost.

Objects created by 0.1.0-beta.0 through beta.3 still end in an `[alchemy:instance=…]` marker. The next update that touches the object removes it; until then, the marker alone never plans an update.

Destroying an agent, squad, or autopilot archives it, because Multica's delete endpoints archive these. Agent names stay reserved after archive, so redeploying an agent with the same name restores the archived Alchemy agent instead of failing. Changing a label's resource type replaces the label.

## Label assignments

Each assignment manages one label on one target. The label's `resourceType` must match the target. Pass an agent or skill reference as `resource`. Use `.lookup({ id })` when you have an existing target or label UUID.

```ts
const ReleaseAgents = Multica.Label("ReleaseAgents", {
  resourceType: "agent", name: "release", color: "#3478b9",
});
yield* Multica.LabelAssignment("CoordinatorLabel", { label: ReleaseAgents, resource: Coordinator });
yield* Multica.LabelAssignment("ChecklistLabel", { label: ReleaseSkills, resource: Checklist });
```

Declaring an existing assignment adopts it. Removing the declaration detaches that label from that target. The label and other assignments keep their own lifecycles.

The standalone client can attach issue labels in the issue-create transaction. The response exposes the labels returned by the server. For usage counts, query the workspace label list.

```ts
const issue = yield* api(client).issues.create({ title: "Review release", labelIds: [labelId] });
const attached = issue.labels;
const labels = yield* api(client).labels.listPage({ resourceType: "issue" });
const usageCount = labels.find((label) => label.id === labelId)?.usageCount;
```

## Issue workflows

Declare each column as an `IssueWorkflowStep` inside the workflow's `steps`. A step keeps its status, assignee, instructions, and `next` and `back` routes together, and gets the logical ID `<Workflow>/<Step>`, so editing one step updates it in place. Steps make no requests of their own: the workflow resolves them, checks that each status appears once and that every route points to one of its statuses, then publishes all of them in one update. Array order sets the column order, except that Multica always keeps backlog and todo first and blocked, done, and cancelled last.

Use `newStatus: { name: "Release QA", category: "started" }` in place of `status` to create a status when the workflow is written. A named workflow's write leaves Default's columns alone. Multica derives the key from the name, such as `release_qa`, or reuses an active status with the same name. Use `IssueStatusSpec.existing("release_qa")` for routes to that key. Deleting the workflow leaves its statuses in the workspace catalog. A standalone `IssueStatus` adds a column to Default and manages the catalog status separately.

Statuses are `IssueStatusSpec` values: `builtIn` for the statuses every workspace has, and `managed` for an `IssueStatus` resource. Declare a custom status once and reference it from any number of workflows. Renaming it keeps its ID, key, and issues.

```ts
export const NeedsMaintainerInput = Multica.IssueStatus("NeedsMaintainerInput", {
  name: "Needs maintainer input",
  category: "started",
  color: "#3478b9",
  icon: "half",
});

const status = {
  backlog: Multica.IssueStatusSpec.builtIn("backlog"),
  todo: Multica.IssueStatusSpec.builtIn("todo"),
  inProgress: Multica.IssueStatusSpec.builtIn("in_progress"),
  inReview: Multica.IssueStatusSpec.builtIn("in_review"),
  needsInput: Multica.IssueStatusSpec.managed(NeedsMaintainerInput),
  done: Multica.IssueStatusSpec.builtIn("done"),
};
const Step = Multica.IssueWorkflowStep;

export const DeliveryWorkflow = Multica.IssueWorkflow("DeliveryWorkflow", {
  name: "Delivery workflow",
  steps: [
    Step("Triage", {
      status: status.todo,
      assignTo: Multica.WorkflowAssignee.ProjectLead,
      instructions: "Confirm the scope and write acceptance criteria.",
      next: status.inProgress,
    }),
    Step("Build", { status: status.inProgress, assignTo: BuilderAgent, instructions: "Implement the change.", next: status.inReview, back: status.todo }),
    Step("Review", {
      status: status.inReview,
      assignTo: ReviewSquad,
      instructions: Multica.prompt`Ask ${ReviewAgent} to review the pull request.`,
      next: status.done,
      back: status.inProgress,
    }),
    Step("MaintainerDecision", { status: status.needsInput, assignTo: Maintainer, instructions: "Record the decision.", next: status.todo }),
    Step("Complete", { status: status.done }),
  ],
  onRemove: [{ from: status.backlog, to: status.todo }],
});
```

| Assignee | `assignTo` | Who picks up the issue |
| --- | --- | --- |
| Agent | `BuilderAgent` | The agent |
| Squad | `ReviewSquad` | The squad |
| Member | `Multica.WorkspaceMember.lookup({ email })` or a `ProjectMember` | The member |
| Project lead | `Multica.WorkflowAssignee.ProjectLead` | The lead of the issue's project |
| Issue creator | `Multica.WorkflowAssignee.IssueCreator` | Whoever created the issue. Current Multica servers reject it in workflow writes. |
| None | omitted | No automatic handoff. Multica keeps no instructions for the step. |

`onRemove` moves issues off a status when an update removes it from the workflow. An entry applies only on that update: creating the workflow without the status, or deploying again later, moves nothing. Its destination must stay in the workflow. Removing a column never deletes the workspace status.

An existing status with the same name, such as one created by an earlier `newStatus` step, is reported as unowned; deploy with `--adopt` to manage it with `IssueStatus`. Destroying an `IssueStatus` archives it, which Multica refuses while an issue or a workflow still uses it.

Steps can still be written inline. Each one references an existing `statusKey` or requests a shared workspace status by name. Multica reuses an active status with the same name. Category, color, and icon apply when creating the status. Use `statusMapping` when an edit removes a status that existing issues still use.

```ts
const workflow = yield* Multica.IssueWorkflow("ReleaseReview", {
  name: "Release review",
  steps: [{
    newStatus: { name: "Release QA", category: "started", color: "#3478b9", icon: "half" },
    handler: Reviewer,
    instructions: "Check the release notes and test results.",
    nextStatusKey: "done",
    backStatusKey: "todo",
  }],
  statusMapping: { old_review: "todo" },
});
return { steps: workflow.steps, owner: workflow.ownerId, projects: workflow.projectIds };
```

Use one `DefaultIssueWorkflow` declaration per workspace to edit its built-in workflow. Supplying `steps`, inline or as `IssueWorkflowStep` declarations, replaces the column configuration. Omit it to edit only the description. Removing the declaration leaves the workspace Default in place.

```ts
yield* Multica.DefaultIssueWorkflow("WorkspaceDefault", {
  description: "Used by projects without a named workflow.",
});
```

The operation client also supports edit previews (`UpdateIssueWorkflow` with `dry_run: true`), brief previews, and single-column updates (`SetIssueWorkflowHandoff`). That last operation accepts `copy_for_project_id` to copy a named workflow and switch one project to the copy in a single transaction.

## Workspace wakeup defaults

Multica’s `child_done` rule hands work back to the parent issue’s current assignee when the last sub-issue closes. For staged work, it also fires when the current stage finishes. For example, if a release has separate testing and documentation tasks, closing the first leaves the parent waiting. Closing the last prompts the assignee to review both results.

An assigned agent receives the follow-up work. A squad’s leader handles it for a squad. A human assignee receives an inbox notification. The `instruction` tells an agent what to do on the parent.

```ts
yield* Multica.SystemWakeup("ChildDone", {
  rule: "child_done",
  enabled: true,
  instruction: "Review the completed work and summarize the result on the parent.",
});
```

The rule is enabled by default. A workspace owner or admin can change the workspace default, and individual issues can override it. An empty workspace instruction selects Multica’s built-in prompt to check dependencies before advancing a stage and bring the results together when all children close. Removing the declaration releases management and preserves the current default.

## Projects

Pass an issue workflow to `Project` with `workflow`, or use `workflowId`. A project with existing issues may need `statusMapping` when it changes workflows. The keys are old status keys and the values are their destination status keys. Set `workflow: null` to select the workspace default.

```ts
const Roadmap = Multica.Project("Roadmap", {
  title: "Roadmap",
  workflow: ReleaseReview,
  visibility: "private",
  members: [ownerId, reviewerId],
});

yield* Multica.ProjectRepository("Source", {
  project: Roadmap,
  url: repositoryUrl,
  ref: "main",
  label: "Source code",
  position: 0,
});

yield* Multica.ProjectDirectory("Checkout", {
  project: Roadmap,
  daemonId,
  localPath: "/srv/checkouts/roadmap",
  executionMode: "worktree",
});
```

Repositories also accept `defaultBranchHint`. Directories default to `"in_place"` execution. Both accept a display `label` and numeric `position`. For an existing directory with a separate legacy `resourceRef.label`, use `refLabel` to preserve that value.

When converting an existing `ProjectResource`, keep its logical ID and project. Both constructors use the existing attachment provider and state. Use `ProjectResource.lookup({ projectId, id })` to look up either kind. The standalone client's `api(client).projects.create` also accepts `resources` for atomic creation.

Look up an existing workspace member by email, membership ID, or display name. Each selector matches the whole value, ignoring case and surrounding whitespace. Duplicate matches fail. The membership ID identifies the workspace membership, and the provider uses its user ID when passing the person to other resources.

```ts
const reviewer = Multica.WorkspaceMember.lookup({ email: "reviewer@example.com" });
// Alternatives: Multica.WorkspaceMember.lookup({ id: membershipId }) or Multica.WorkspaceMember.lookup({ name: "Sam Lee" })
yield* Multica.ProjectMember("ReviewerAccess", { project: Roadmap, member: reviewer });
yield* Multica.SquadMember("ReviewTeam", { squad: ReleaseTeam, member: reviewer });
const project = yield* Roadmap;
const existing = Multica.ProjectMember.lookup({ projectId: project.id, userId: reviewer.userId });
```

The declaration takes ownership of an existing membership for the same pair. Removing it revokes that membership. Multica requires a change of lead before the current human lead can be removed. Give each membership one owner in the stack when also using `Project.members`.

Archive or restore a project in the Multica UI; Alchemy leaves its archived state as it finds it. Destroying the project resource calls Multica's project deletion endpoint. Use `subscribed` for the deploying user's subscription. Removing a previously declared private-project member ID removes that person's membership unless they are the current human lead. Live progress, activity, search, membership lists, and the owner join action are available through the operation client.

### Project folders

`ProjectFolder` groups projects one level deep, and a project's `folder` prop files it there. Removing `folder`, or setting it to `null`, moves the project out. Folders are a Multica Business plan feature, served only by the commercial server build.

```ts
const Planning = Multica.ProjectFolder("Planning", { name: "Planning" });
const Roadmap = Multica.Project("Roadmap", { title: "Roadmap", folder: Planning });
// An existing folder: Multica.ProjectFolder.lookup({ name: "Archive" }) or ({ id: folderId })
```

Folder names are unique in a workspace, ignoring case, and have no field for an ownership marker. If Alchemy has no saved ID and the name already exists, it requires explicit adoption, and `alchemy nuke` skips folders. Renaming keeps the folder's ID. Destroying the folder moves its projects out of it and keeps the projects.

## Squad members and handoffs

Declare the leader on the squad. Multica adds that agent to the roster. Declare a separate membership for each additional agent or human whose membership the stack should manage.

```ts
const ReleaseTeam = Multica.Squad("ReleaseTeam", {
  name: "Release team",
  leader: Coordinator,
  instructions: "Review test results and the rollback plan before sign-off.",
  handoffMode: "direct",
});

yield* Multica.SquadMember("Reviewer", { squad: ReleaseTeam, agent: Reviewer, role: "Review test results" });
yield* Multica.SquadMember("ReleaseOwner", { squad: ReleaseTeam, member: workspaceMemberUuid });
```

Use an agent resource or agent UUID for `agent`, and a project member reference or human user UUID for `member`. A membership declaration adopts an existing matching membership and manages its role. Removing the declaration removes that membership. Multica retains the current leader. Use one declaration per squad and member pair.

The default handoff mode is `"leader"`, which routes member replies through the leader. Use `"direct"` to allow handoffs between members. The squad output includes `memberCount` and `memberPreview` when returned by the server. Query live status and briefings with `client.run(Multica.getSquadMemberStatus, { squadId })` and `client.run(Multica.getSquadBriefs, { squadId })`.

## Define skill content

Pass content to `Multica.Skill` using any of these forms.

```ts
const Checklist = Multica.Skill("Review", {
  name: "review",
  content: Multica.Skill.Folder("./skills/review"),
});

Multica.Skill.Inline("# Review\n\nCheck the test results.");
Multica.Skill.GitHub("https://github.com/owner/repo/tree/main/skills/review");
Multica.Skill.SkillSh("https://skills.sh/owner/repo/review");
Multica.Skill.ClawHub("https://clawhub.ai/owner/review");
```

Use the object form of `Inline` to generate YAML front matter and include supporting files. The workspace description defaults to the front matter description when you omit the resource's `description`.

```ts
Multica.Skill.Inline({
  frontmatter: {
    name: "review",
    description: "Review changes and check the test results.",
    metadata: { version: "1.0" },
  },
  body: "# Review\n\nFollow [the checklist](references/checklist.md).",
  files: {
    "references/checklist.md": "- Read the diff.\n- Check the test results.\n",
    "assets/report.md": "# Review report\n\n## Findings\n",
  },
});
```

File keys are paths relative to `SKILL.md`. Removing a file from the object removes it from the deployed skill.

`Folder` reads `SKILL.md` at the folder root and includes the other UTF-8 text files under their relative paths. It skips hidden entries and symlinks. Relative folder paths are resolved from the process working directory. Plain strings and the existing `files` prop still work for inline skills.

GitHub, skills.sh, and ClawHub use Multica's server-side refresh to download the bundle and record its source. The provider fetches when Alchemy reconciles the resource. An unchanged plan makes no upstream fetch. Multica's refresh requires the upstream skill name to be available in the workspace, and the provider applies the name and optional description from the stack after refresh. On the first deploy, the provider creates the skill before fetching its content so a retry can resume using the same skill ID.

## Assign workspace skills to agents

Declare one `AgentSkill` per assignment. Multica keeps other skills assigned to the agent. Set `enabled: false` to keep the assignment while disabling it. Omit `enabled` to enable it. Removing the declaration detaches the skill.

```ts
yield* Multica.AgentSkill("ReviewChecklist", {
  agent: Reviewer,
  skill: Checklist,
  enabled: true,
});
```

An existing agent or skill UUID works in place of its resource reference. `AgentSkill.lookup({ agentId, skillId })` reads an assignment and its enabled flag. Workspace skill lists expose `createdBy` and `labels` when returned by Multica. The standalone client accepts `baseRevision` for guarded skill updates.

```ts
const [summary] = yield* api(client).skills.listPage();
const skill = yield* api(client).skills.get(summary.id);
yield* api(client).skills.update(skill.id, { description: "Review changes", baseRevision: skill.revision });
```

## Custom issue properties

`Multica.Property` has one constructor per value type. Each declares a typed field that every issue in the workspace can carry, such as Severity or Environment, and the declaration's TypeScript type records the type and, for selects, the option names:

```ts
export const Severity = Multica.Property.Select("Severity", {
  name: "Severity",
  icon: "circle-alert",
  options: [
    { name: "Critical", color: "#d73a4a" },
    { name: "Minor", color: "#8b949e" },
  ],
});
export const Launch = Multica.Property.Date("Launch", { name: "Launch date" });
export const Estimate = Multica.Property.Number("Estimate", { name: "Estimate" });
```

| Constructor | Value | Multica type |
| --- | --- | --- |
| `Select`, `MultiSelect` | one or any of the declared `options` | `select`, `multi_select` |
| `Text`, `Url` | text, a URL | `text`, `url` |
| `Number` | a number | `number` |
| `Date` | a `YYYY-MM-DD` date | `date` |
| `Checkbox` | true or false | `checkbox` |
| `Member`, `Members` | one or any workspace members | `actor`, `multi_actor` |
| `TextList`, `UrlList` | lists of text or URLs | `multi_text`, `multi_url` |

`Select` and `MultiSelect` require 1 to 200 options; the other constructors take none. `Multica.Property.lookup({ id })` references an existing property.

Mentioning a property in `Multica.prompt` gives an agent what it needs to set the value: the property's ID, its type, and the values it takes, with each option's ID. `Multica.Property.option(Severity, "Critical")` names one option, and TypeScript rejects a name the property does not declare:

```ts
instructions: Multica.prompt`
  Set ${Severity} on every bug, and ${Multica.Property.option(Severity, "Critical")} only for outages.
  Fill in ${Launch} when the issue names a release.
`,
// Set the "Severity" property (ID 7c1e…; value: one of "Critical" (option ID 52aa…), "Minor" (option ID 0b9d…)) on every bug, and "Critical" (option ID 52aa…) only for outages.
// Fill in the "Launch date" property (ID 9e40…; value: a date, YYYY-MM-DD) when the issue names a release.
```

`Multica.Property.filter` builds an issue view filter whose values TypeScript checks against the property: option names for selects, booleans for checkboxes, numbers or `gt`/`gte`/`lt`/`lte` comparisons for numbers, dates or `before`/`after` for dates, members for member properties, and text or `contains` for the rest. `"__none__"` matches issues where the property is unset. The deploy turns option names into option IDs:

```ts
yield* Multica.IssueView("CriticalBugs", {
  name: "Critical bugs",
  query: {
    propertyFilters: [
      Multica.Property.filter(Severity, ["Critical"]),
      Multica.Property.filter(Estimate, [{ op: "gte", value: 3 }]),
    ],
    advancedFilter: { type: "group", match: "any", children: [
      { type: "condition", ...Multica.Property.filter(Launch, [{ op: "before", value: "2027-01-01" }]) },
    ] },
  },
});
```

Options are matched by name across deploys, so they keep their Multica IDs and the issues that use them. Renaming or removing an option that issues still use fails until those issues change. Switching a property to another constructor replaces it, and since an archived property keeps its name, the replacement needs a new `name` too.

Multica cannot delete properties. Destroying the resource archives the property, which keeps the values issues already carry. Names stay taken while archived, so declaring the same name again restores that property. Multica allows 20 active properties per workspace, and only a human workspace owner or admin can manage them, so an agent's token cannot deploy them.

## Saved issue views

```ts
const Urgent = Multica.IssueView("Urgent", {
  name: "Urgent release issues", scope: "project", project: Roadmap, visibility: "workspace",
  query: { priorityFilters: ["urgent"], labelFilters: [ReleaseIssues], assigneeFilters: [Reviewer, ReleaseTeam] }, display: { viewMode: "list" },
});
yield* Multica.IssueViewPreference("ProjectViewBar", {
  scope: "project", project: Roadmap, order: [Urgent],
});
```

`Multica.IssueViewQuery` types every saved filter. Project and label filters accept resource references or IDs. Assignee and creator filters accept agents, squads, project member references, or an explicit actor such as `{ type: "member", id: memberId }`. The same references work in `advancedFilter` conditions. Custom property filters take `Multica.Property.filter` results (see [Custom issue properties](#custom-issue-properties)) or a record of values by property ID. Status filters use workflow status keys.

A view defaults to workspace scope and private visibility. Project scope accepts a project reference or UUID. Workspace and project scopes accept the `all`, `members`, and `agents` variants. Personal views use `scope: "my"` with `assigned`, `created`, `involved`, or `any` and are always private. Changing the scope or project replaces the view. Other edits use Multica’s revision check.

The top-level `order` and `hidden` fields accept issue view references and Multica item keys such as `builtin:agents`. Each preference declaration manages the signed-in member’s whole preference document for its scope. The API also accepts `workspace`, `my`, `sidebar`, `sidebar_projects`, and `projects_page`. Destroying the declaration leaves the member’s current preferences in place.

## MCP servers

An MCP server spec is a `name` plus a `config` wrapped with `Multica.McpConfig.make`, which sends it as a secret. Local servers take a `command` with optional arguments and environment variables; the command runs on the agent's runtime. Remote servers take a `url` with optional string-valued headers.

The same spec works in two places. Deploy it with `Multica.McpServer` to put it in the workspace library, where any agent can bind it. Or list it directly in an agent's `mcpServers` to keep it on that agent alone.

```ts
const docs = { name: "docs", config: Multica.McpConfig.make({ type: "http", url: "https://docs.example/mcp" }) };
const Docs = Multica.McpServer("Docs", docs);

yield* Multica.Agent("Reviewer", {
  name: "Reviewer", runtime,
  mcpServers: [
    Docs,
    { name: "files", config: Multica.McpConfig.make({ command: "npx", args: ["-y", "mcp-server-filesystem", "/repo"] }) },
    { serverId: workspaceServerId, enabled: false },
  ],
});
```

An agent's `mcpServers` holds three kinds of entry:

- A spec is written to the agent's own MCP config. The specs in the list are all of the agent's own servers, so removing one removes it from the agent.
- An `McpServer` resource is bound to the agent. Use `{ server, enabled: false }` to bind it switched off, or `{ serverId }` for a server the stack doesn't manage. Bindings left out of a later list are detached; bindings made outside the stack are kept.
- A spec may not share a name with a server bound in the same list. Multica would run the spec and silently hide the shared server, so the deploy fails instead.

Managing workspace servers requires a human owner or admin. Renaming an `McpServer` keeps its ID and its bindings. Deleting it removes all its bindings. Use `McpServer.lookup({ id: serverId })` to reference an existing entry. If Alchemy has no saved ID and the name already exists, it requires explicit adoption.

## Configure an agent

```ts
const Reviewer = Multica.Agent("Reviewer", {
  name: "Release reviewer", runtime, template: "release-review",
  status: "idle", toolDetailsVisibility: "restricted",
  skills: [Checklist],
  customEnv: { RELEASE_TOKEN: yield* Config.Redacted("RELEASE_TOKEN") },
  mcpServers: [
    { name: "docs", config: Multica.McpConfig.make({ url: "https://docs.example/mcp" }) },
    { serverId: workspaceServerId, enabled: false },
  ],
  disabledRuntimeSkills: [{ root: "provider", key: "legacy-review" }],
  apps: [{ toolkitSlug: "github", accountScope: "personal", level: "read" }],
});
```

The stack owns the full lists supplied in `skills`, `apps`, and `customEnv`. Use `AgentSkill` when managing one workspace skill at a time. `disabledRuntimeSkills` manages individual entries and preserves other overrides. See [MCP servers](#mcp-servers) for how `mcpServers` treats each kind of entry. Runtime skill overrides apply to the assigned local Codex or Claude runner. Use `root: "plugin"` with a `plugin` name for a Claude plugin skill.

Multica also accepts the legacy `composioToolkitAllowlist: ["github"]` in place of `apps`. Set the allowlist to `null` to clear it. Multica records `template` on creation. Import `Config` from `effect` for the environment credential.

## Autopilot triggers and collaborators

```ts
import { Config, Cron } from "effect";

const Releases = Multica.Autopilot("ReleaseReview", {
  title: "Review releases", executionMode: "create_issue", assignee: ReleaseTeam, status: "paused",
  subscribers: [reviewer, ownerId],
});
yield* Multica.AutopilotScheduleTrigger("Weekdays", {
  autopilot: Releases, cron: Cron.parseUnsafe("0 9 * * 1-5", "America/Chicago"),
});
const webhook = yield* Multica.AutopilotWebhookTrigger("Published", {
  autopilot: Releases, provider: "github",
  signingSecret: yield* Config.Redacted("RELEASE_WEBHOOK_SECRET"),
  eventFilters: [{ event: "release", actions: ["published"] }],
});
yield* Multica.AutopilotCollaborator("Editor", { autopilot: Releases, member: reviewer });
return { endpoint: webhook.webhookUrl };
```

Schedules accept a five-field Effect Cron at minute precision. A separate `timezone` overrides the zone on the Cron value. The default is UTC. Multica handles daylight-saving transitions. Omit `provider` for a general webhook, or set `provider: "github"` for GitHub deliveries. Explicit `"general"` and the legacy spelling `"generic"` select the same provider. Both support HMAC signing. GitHub webhooks prefer the GitHub delivery ID for deduplication.

Change `status` to `"active"` to allow runs. Multica creates triggers enabled and accepts signing secrets in a second request. Creating the parent paused lets you finish configuring its triggers before activation. Webhook URLs and paths are redacted outputs. Set `eventFilters: []` to accept every event, or `signingSecret: null` to clear the secret. Each collaborator declaration manages one workspace member's write access. `subscribers` lists the members auto-subscribed to every issue the autopilot creates, as `WorkspaceMember` or `ProjectMember` references or user IDs; the stack owns the whole list, and removing it clears the list.

## Quick actions

`QuickAction` saves a prompt that members run on an issue from its sidebar or with `/`. Running it posts the prompt as a comment that mentions the `assignee`, which starts that agent or squad on the issue. Without an `assignee`, it posts a plain comment.

```ts
yield* Multica.QuickAction("Review", {
  name: "Review",
  description: "Review the linked pull request",
  prompt: "Review the pull request linked in this issue and list blocking problems first.",
  assignee: Reviewer,
});
```

Actions are `public` by default, which needs an owner or admin token and an assignee every member may invoke; `visibility: "private"` shows the action only to the token's user. Multica sends the prompt verbatim, and rejects `{{…}}` tokens and mentions of agents, squads, or people. Names are at most 32 characters, and a workspace has at most 30 active actions. `description` is at most 200 characters. Destroying the resource deletes the action; archiving is left to the Multica UI.

## Call agents from a Worker or Function

Two bindings reach Multica from code that runs on another platform. Provide their HTTP layers on the host's effect, as with any Alchemy binding:

```ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect } from "effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Multica from "alchemy-multica-provider";

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const deploys = yield* Multica.AutopilotWebhookTrigger("Deploys", { autopilot: Investigate });
    const review = yield* Multica.QuickAction("Review", { name: "Review", prompt: "Review this issue.", assignee: Reviewer });

    const startInvestigation = yield* Multica.TriggerAutopilot(deploys);
    const runReview = yield* Multica.RunQuickAction(review, {
      token: yield* Config.Redacted("MULTICA_WORKER_TOKEN"),
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const body = (yield* request.json) as { service: string; commit: string; issue?: string };
        const run = yield* startInvestigation({
          event: "deploy.failed", payload: body, idempotencyKey: body.commit,
        }).pipe(Effect.orDie);
        if (body.issue) yield* runReview({ issueId: body.issue }).pipe(Effect.orDie);
        return yield* HttpServerResponse.json(run);
      }),
    };
  }).pipe(Effect.provide([Multica.TriggerAutopilotHttp, Multica.RunQuickActionHttp])),
) {}
```

`TriggerAutopilot` posts to the trigger's webhook URL, which carries its own credential, so the host holds no Multica token. Pass `{ signingSecret }` when the trigger has one; the binding signs each body with `X-Hub-Signature-256`. The result's `status` is `accepted`, `duplicate` (a repeated `idempotencyKey`), `skipped`, or `ignored` (a disabled trigger, a paused autopilot, an event outside `eventFilters`, or an exhausted quota). A rejected signature or unknown URL fails with `MulticaError`.

`RunQuickAction` runs the action on an issue, given its UUID or identifier, and returns the comment Multica posted. It needs a personal access token. Multica tokens have no scopes and carry their member's full access, so mint one for the host alone, with an expiry. `serverUrl` defaults to `MULTICA_SERVER_URL`, then `https://api.multica.ai`. Multica refuses an action with an assignee on an issue still in triage, an assignee the token's member may not invoke, and an archived action.

## Demo the providers

The [release demo stack](examples/all-providers.run.ts) creates a checklist skill and issue label, a coordinator agent that leads both a squad and a project, a reviewer agent and its squad membership, a review workflow with a squad handoff, a project, and an autopilot assigned to the squad. The stack returns the resource IDs.

The demo looks up the existing Codex runtime in the workspace. If several match, select one from `multica runtime list --output json` and set `MULTICA_DEMO_RUNTIME_ID` to its UUID. Preview the stack from the repository root:

```sh
bun run alchemy deploy examples/all-providers.run.ts --stage release-demo --dry-run
```

To create the resources in that workspace, omit `--dry-run`. To clean up the deployment, run `bun run alchemy destroy examples/all-providers.run.ts --stage release-demo`. Multica archives the agent and squad during cleanup.

## Reference an existing runner

Multica calls a registered runner a runtime. Reference it directly in an agent declaration:

```ts
const runtime = Multica.Runtime.lookup({ name: "Build host", provider: "codex" });
yield* Multica.Agent("Reviewer", {
  name: "Reviewer",
  runtime: Multica.RuntimeModel.lookup({ runtime, id: "gpt-6.2-sol" }),
});
```

Choose the agent's `runtime` input according to how you want to select the model:

| Runtime input | Selection |
| --- | --- |
| A runtime UUID or `Runtime.lookup(...)` | Use the runner's default model. |
| `{ runtime, model: "custom-id" }` | Pin a model ID directly, including a manually configured model. |
| `RuntimeModel.lookup({ runtime, id, provider? })` | Check the selected runner's catalog during deploy and use the matched model. The optional provider filter matches the catalog entry's provider. |

A catalog lookup requires an online runner with model discovery support. A completed cached catalog can satisfy the lookup. A failed discovery or missing entry stops deployment. Existing declarations using a separate string `model` with a runtime UUID or runtime reference also work.

Select by UUID (`{ id }`), exact display name (`{ name }`), provider (`{ provider }`), or both name and provider. The lookup reads the configured workspace and requires one matching runtime. Offline runtimes are eligible, so connectivity changes do not redirect an agent to another machine. Alchemy manages the agent and leaves the runner under its existing owner throughout deploy and destroy.

## Runtime profiles and settings

The daemon discovers built-in CLIs such as Codex automatically. Use a custom profile when a registered machine needs a different command or fixed launch arguments. Each new profile belongs to one daemon. The daemon registers the runtime instance. Once it is registered, `Runtime.lookup` can select it by profile ID, daemon ID, provider, or a combination. The profile's compatibility type and an existing machine binding are immutable in Multica. Changing either replaces the profile. Multica blocks deletion if active agents still use its runtimes.

```ts
const profile = yield* Multica.RuntimeProfile("ReviewCLI", {
  daemonId, displayName: "Review CLI", runtimeType: "codex", commandName: "codex",
  description: "Code review runner", enabled: true,
});
const runtime = Multica.Runtime.lookup({ profileId: profile.id, daemonId });
```

Use `RuntimeSettings` for an existing runtime. Set `maxConcurrentTasks: null` to clear its cap, or `customName: ""` to clear its display name. Set `applyToMachine: true` to rename runtimes on the same machine. Select by stable ID when renaming. A settings declaration releases management on destroy and leaves the runner registered with its last settings.

```ts
yield* Multica.RuntimeSettings("ReviewLimits", {
  runtime, customName: "Review runner", maxConcurrentTasks: 4,
  visibility: "private", sharedWith: [reviewerUserId],
});
const model = Multica.RuntimeModel.lookup({ runtime, id: "gpt-6.2-sol" });
return { daemon: runtime.daemonId, runtimeStatus: runtime.status, tiers: model.serviceTiers, thinking: model.thinking };
```

The standalone client exposes the same profile operations under `api(client).runtimeProfiles(workspaceId)`.

## Use the HTTP client

```ts
import * as Multica from "@distilled.cloud/multica";
import { Effect, Stream } from "effect";
import { api, Client, clientLayer } from "alchemy-multica-provider";

const read = Effect.gen(function* () {
  const client = yield* Client;
  const labels = yield* api(client).labels.listPage({ resourceType: "agent" });
  const issues = yield* Stream.runCollect(api(client).issues.list({ priority: "high" }));
  const me = yield* client.run(Multica.getMe, {});
  return { labels, issues, me };
});

await Effect.runPromise(read.pipe(Effect.provide(clientLayer())));
```

`clientLayer()` takes the same options and resolves credentials like `providers()` does. Use `makeClient({ token, serverUrl, workspaceId })` when you already have the settings; `resolveWorkspace(client)` selects the only visible workspace for such a client. A client can call user-scoped endpoints such as `listWorkspaces` with a token alone. `client.workspace` resolves the selected workspace ID, and `client.withWorkspace(id)` selects another one.

- `api(client)` provides typed create, get, update, remove, listPage, and streaming list operations for the eight managed resource families. These decode the resource attributes used by the provider.
- `client.run(Multica.getIssue, { id })` runs any operation from [`@distilled.cloud/multica`](https://www.npmjs.com/package/@distilled.cloud/multica) with the client's token, server and workspace, and returns its typed response. `runAs(schema)` decodes the response with a schema of your own instead.
- `client.raw(method, path, options)` returns a `Response`, for what distilled has no operation for: binary downloads such as `/api/attachments/{id}/download`, and multipart uploads passed as `body`. `client.request(method, path, options)` returns the parsed JSON. Request options also accept `json`, headers, query parameters, workspace selection, and an abort signal.

Failures use the `MulticaError` tag. HTTP errors include the status, error body, and any Retry-After header. GET and HEAD requests retry 429, 502, 503, and 504 up to twice. Set `readRetries: 0` to disable retries. Writes surface failures immediately.

## Scope

The provider manages workspace configuration: agents, squads, skills, labels, custom issue properties, projects, issue workflows, issue views, autopilots and their triggers, MCP servers, runtime profiles and settings, and the memberships between them. These are out of scope:

- **Issues, comments, attachments, chat, and inbox items.** These are end-user data, not configuration. Use `client.run` with the matching `@distilled.cloud/multica` operation.
- **Workspaces, invitations, and personal access tokens.** These are account administration, and the stack itself runs inside one workspace with one token.
- **Cloud billing and subscriptions** (`/api/cloud-billing`, `/api/cloud-subscriptions`).
- **Daemon endpoints** (`/api/daemon/…`, model-list results, task claims). Multica's daemon calls these; user code doesn't.
- **Bindings and runtimes.** Multica runs agents on its own daemons rather than hosting user code that Alchemy deploys, so there is no host to bind to.

## Develop

Run `bun install`, `bun run typecheck`, and `bun test`. `bun run build` compiles `lib/` for Node; `npm publish` runs the checks and the build first and publishes under the `beta` tag. The unit tests use fixture credentials. Run `bun run vendor` to populate the ignored upstream checkouts. API operations come from `@distilled.cloud/multica`; update that dependency to pick up new Multica endpoints.

### Live tests

`bun run test:live` deploys, updates, replaces and destroys every resource in a real Multica workspace. Use a dedicated test workspace, never a production one. Put its settings in a gitignored `.env.live`:

```sh
MULTICA_TEST_TOKEN=mul_…
MULTICA_TEST_WORKSPACE_ID=<test workspace UUID>
MULTICA_TEST_SERVER_URL=https://api.multica.ai
MULTICA_TEST_RUNTIME_ID=<an online runtime in that workspace>   # agent, squad, and autopilot suites
MULTICA_TEST_MEMBER_ID=<a second member's user ID>              # project member and collaborator suites
```

The suites skip what their missing variables gate. Names are derived from the test stage (`test_$USER` by default), so reruns reuse the same objects. Archived agents and autopilots stay behind after a run because Multica cannot delete them.
