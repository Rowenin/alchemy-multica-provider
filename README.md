# Multica provider for Alchemy

Use a Multica personal access token to manage agents, autopilots, issue workflows, labels, projects, skills, and squads from an Alchemy stack. The package also includes a standalone Effect HTTP client for the Multica server API.

## Configure a stack

Set `MULTICA_TOKEN` in your environment or local `.env`. The default server is `https://api.multica.ai`. Set `MULTICA_SERVER_URL` for a self-hosted installation. HTTP, HTTPS, ports, and reverse-proxy path prefixes are supported.

The provider selects the workspace automatically when the token can see exactly one. Otherwise set `MULTICA_WORKSPACE_ID` to the workspace UUID. To configure a stack in code, pass `{ token, serverUrl, workspaceId }` to `providers()`. The token can be an Effect `Redacted<string>`.

```ts
import * as Alchemy from "alchemy";
import { Effect } from "effect";
import * as Multica from "alchemy-multica-provider";

export default Alchemy.Stack(
  "Engineering",
  { providers: Multica.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const project = yield* Multica.Project("Roadmap", { title: "Roadmap" });
    return { projectId: project.id };
  }),
);
```

Pass a yielded resource directly into another resource’s relationship input. For example, use `leader: agent` on a squad, `lead: agent` on a project, or `assignee: squad` on an autopilot. The provider translates those references into Multica IDs when it sends the request. Explicit IDs use camelCase fields such as `projectId`. When upgrading a stack, rename snake_case props and output accessors to camelCase. Enum strings keep their Multica spelling, for example `executionMode: "create_issue"`.

Top-level managed resources support lookup by UUID, for example `Multica.Project.lookup({ id: projectId })`. Resources with descriptions carry an instance marker at the end of their Multica description so a retried deployment can recover a successful create after a lost HTTP response. Destroying an agent or squad archives it. Changing a label's resource type replaces the label.

## Label assignments

Each assignment manages one label on one target. The label's `resourceType` must match the target. Pass an agent, skill, or issue reference as `resource`. Use `.lookup({ id })` when you have an existing target or label UUID.

```ts
const label = yield* Multica.Label("ReleaseAgents", {
  resourceType: "agent", name: "release", color: "#3478b9",
});
yield* Multica.LabelAssignment("CoordinatorLabel", { label, resource: coordinator });
yield* Multica.LabelAssignment("ChecklistLabel", { label: skillLabel, resource: checklist });
yield* Multica.LabelAssignment("IssueLabel", { label: issueLabel, resource: Multica.Issue.lookup({ id: issueId }) });
```

Declaring an existing assignment adopts it. Removing the declaration detaches that label from that target. The label and other assignments keep their own lifecycles.

The standalone client can attach issue labels in the issue-create transaction. The response exposes the labels returned by the server. For usage counts, query the workspace label list.

```ts
const issue = yield* api(client).issues.create({ title: "Review release", labelIds: [labelId] });
const attached = issue.labels;
const labels = yield* api(client).labels.listPage({ resourceType: "issue" });
const usageCount = labels.find((label) => label.id === labelId)?.usageCount;
```

## Projects

Pass an issue workflow to `Project` with `workflow`, or use `workflowId`. A project with existing issues may need `statusMapping` when it changes workflows. The keys are old status keys and the values are their destination status keys. Set `workflow: null` to select the workspace default.

```ts
const project = yield* Multica.Project("Roadmap", {
  title: "Roadmap",
  workflow,
  visibility: "private",
  memberIds: [ownerId, reviewerId],
});

yield* Multica.ProjectRepository("Source", {
  project,
  url: repositoryUrl,
  ref: "main",
  label: "Source code",
  position: 0,
});

yield* Multica.ProjectDirectory("Checkout", {
  project,
  daemonId,
  localPath: "/srv/checkouts/roadmap",
  executionMode: "worktree",
});
```

Repositories also accept `defaultBranchHint`. Directories default to `"in_place"` execution. Both accept a display `label` and numeric `position`. For an existing directory with a separate legacy `resourceRef.label`, use `refLabel` to preserve that value.

When converting an existing `ProjectResource`, keep its logical ID and project. Both constructors use the existing attachment provider and state. Use `ProjectResource.lookup({ projectId, id })` to look up either kind. The standalone client's `api(client).projects.create` also accepts `resources` for atomic creation.

Use `archived: true` to archive a project and `false` to restore it. Multica pauses affected autopilots on archive. Destroying the project resource calls Multica's project deletion endpoint. Use `subscribed` for the deploying user's subscription. Removing a previously declared private-project member ID removes that person's membership unless they are the current human lead. Live progress, activity, search, membership lists, and the owner join action are available through the operation client.

## Squad members and handoffs

Declare the leader on the squad. Multica adds that agent to the roster. Declare a separate membership for each additional agent or human whose membership the stack should manage.

```ts
const squad = yield* Multica.Squad("ReleaseTeam", {
  name: "Release team",
  leader: coordinator,
  instructions: "Review test results and the rollback plan before sign-off.",
  handoffMode: "direct",
});

yield* Multica.SquadMember("Reviewer", { squad, agent: reviewer, role: "Review test results" });
yield* Multica.SquadMember("ReleaseOwner", { squad, memberId: workspaceMemberUuid });
```

Use an agent resource or agent UUID for `agent`, and a human workspace member UUID for `memberId`. A membership declaration adopts an existing matching membership and manages its role. Removing the declaration removes that membership. Multica retains the current leader. Use one declaration per squad and member pair.

The default handoff mode is `"leader"`, which routes member replies through the leader. Use `"direct"` to allow handoffs between members. The squad output includes `memberCount` and `memberPreview` when returned by the server. Query live status and briefings with `client.call("ListSquadMemberStatus", { params: { id } })` and `client.call("ListSquadBriefs", { params: { id } })`.

## Define skill content

Pass content to `Multica.Skill` using any of these forms.

```ts
const skill = yield* Multica.Skill("Review", {
  name: "review",
  content: Multica.Skill.Folder("./skills/review"),
});

Multica.Skill.Inline("# Review\n\nCheck the test results.");
Multica.Skill.GitHub("https://github.com/owner/repo/tree/main/skills/review");
Multica.Skill.SkillSh("https://skills.sh/owner/repo/review");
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

GitHub and skills.sh use Multica's server-side refresh to download the bundle and record its source. The provider fetches when Alchemy reconciles the resource. An unchanged plan makes no upstream fetch. Multica's refresh requires the upstream skill name to be available in the workspace, and the provider applies the name and optional description from the stack after refresh. On the first deploy, the provider creates the skill before fetching its content so a retry can resume using the same skill ID.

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
const agent = yield* Multica.Agent("Reviewer", {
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

## Use the HTTP client

```ts
import { Effect, Schema, Stream } from "effect";
import { api, Client, clientLayer, resolveWorkspace } from "alchemy-multica-provider";

const read = Effect.gen(function* () {
  const client = yield* resolveWorkspace(yield* Client);
  const labels = yield* api(client).labels.listPage({ resourceType: "agent" });
  const issues = yield* Stream.runCollect(api(client).issues.list({ priority: "high" }));
  const me = yield* client.callAs(Schema.Struct({ id: Schema.String }))("GetMe");
  return { labels, issues, me };
});

await Effect.runPromise(read.pipe(Effect.provide(clientLayer())));
```

Use `makeClient({ token, serverUrl, workspaceId })` when you already have the settings. A client can call user-scoped endpoints such as `ListWorkspaces` with a token alone. Use `client.withWorkspace(id)` to select another workspace.

- `api(client)` provides typed create, get, update, remove, listPage, and streaming list operations for the eight managed resource families. These decode the resource attributes used by the provider.
- `client.call("GetIssue", { params: { id } })` returns the full JSON response as `unknown`. Operation names and path parameters come from Multica's Go router. `callAs(schema)` validates and types the response.
- `client.callRaw("DownloadAttachment", { params: { id } })` returns a `Response` for binary or streaming data. Use `body` for multipart uploads and `json` for JSON. Request options also accept headers, query parameters, workspace selection, and an abort signal.
- `client.request(method, path, options)` and `client.raw(method, path, options)` also work with custom routes and deployment-specific extensions.

Failures use the `MulticaError` tag. HTTP errors include the status, error body, and any Retry-After header. GET and HEAD requests retry 429, 502, 503, and 504 up to twice. Set `readRetries: 0` to disable retries. Writes surface failures immediately.

## Develop

Run `bun install`, `bun run typecheck`, and `bun test`. The tests use fixture credentials. Run `bun run vendor` to populate the ignored upstream checkouts and `go run scripts/generate-routes.go` to refresh the operation catalog after updating Multica.
