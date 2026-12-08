import * as Alchemy from "alchemy";
import * as Multica from "alchemy-multica-provider";
import { Config, Cron, Effect, Option } from "effect";

export default Alchemy.Stack(
  "MulticaReleaseDemo",
  { providers: Multica.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const runtimeId = yield* Config.option(Config.String("MULTICA_DEMO_RUNTIME_ID"));
    const runtime = Multica.Runtime.lookup(
      Option.isSome(runtimeId) ? { id: runtimeId.value } : { provider: "codex" },
    );
    const skill = yield* Multica.Skill("Checklist", {
      name: "alchemy-release-checklist",
      content: Multica.Skill.Inline({
        frontmatter: {
          name: "alchemy-release-checklist",
          description: "Review the release notes, test results, and rollback instructions.",
        },
        body: "# Release checklist\n\n- Read the changelog.\n- Check the test run.\n- Record the rollback steps.",
      }),
    });
    const label = yield* Multica.Label("ReleaseLabel", {
      name: "alchemy-release",
      color: "#3478b9",
      resourceType: "issue",
    });
    const risk = yield* Multica.Property.Select("ReleaseRisk", {
      name: "Release risk",
      icon: "shield",
      options: [
        { name: "Blocker", color: "#d73a4a" },
        { name: "Watch", color: "#f59e0b" },
      ],
    });
    const agent = yield* Multica.Agent("Coordinator", {
      name: "Alchemy release coordinator",
      runtime: Multica.RuntimeModel.lookup({ runtime, id: "gpt-6.2-sol" }),
      skills: [skill],
      toolDetailsVisibility: "restricted",
      instructions: Multica.prompt`
        Review release readiness and summarize any blockers for the release owner.
        Set ${risk} on each issue, using ${Multica.Property.option(risk, "Blocker")} only for release blockers.
      `,
    });
    const squad = yield* Multica.Squad("ReleaseTeam", {
      name: "Alchemy release team",
      leader: agent,
      instructions: "Have the reviewer check the release notes before sign-off.",
      handoffMode: "direct",
    });
    const reviewer = yield* Multica.Agent("Reviewer", {
      name: "Alchemy release reviewer",
      runtime: Multica.RuntimeModel.lookup({ runtime, id: "gpt-6.2-sol" }),
    });
    yield* Multica.AgentSkill("ReviewChecklist", { agent: reviewer, skill });
    const membership = yield* Multica.SquadMember("ReleaseReviewer", {
      squad,
      agent: reviewer,
      role: "Verify test results and rollback steps.",
    });
    const workflow = yield* Multica.IssueWorkflow("ReleaseReview", {
      name: "Alchemy release review",
      steps: [
        Multica.IssueWorkflowStep("Review", {
          status: Multica.IssueStatusSpec.builtIn("todo"),
          assignTo: squad,
          instructions: Multica.prompt`Follow ${skill} before marking the release ready. Add ${label} to blockers.`,
          next: Multica.IssueStatusSpec.builtIn("done"),
        }),
        Multica.IssueWorkflowStep("Released", { status: Multica.IssueStatusSpec.builtIn("done") }),
      ],
    });
    const project = yield* Multica.Project("Release", {
      title: "Alchemy release demo",
      status: "planned",
      lead: agent,
      workflow,
    });
    const reviewerUserId = yield* Config.option(Config.String("MULTICA_DEMO_PROJECT_REVIEWER_ID"));
    const projectReviewer = Option.isSome(reviewerUserId)
      ? yield* Multica.ProjectMember("ReviewerAccess", { project, member: reviewerUserId.value })
      : undefined;
    const urgentView = yield* Multica.IssueView("UrgentReleaseIssues", {
      name: "Urgent release issues", scope: "project", project, visibility: "workspace",
      query: { priorityFilters: ["urgent"], labelFilters: [label], propertyFilters: [Multica.Property.filter(risk, ["Blocker"])], assigneeFilters: projectReviewer ? [agent, squad, projectReviewer] : [agent, squad] }, display: { viewMode: "list" },
    });
    yield* Multica.IssueViewPreference("ReleaseViewBar", {
      scope: "project", project, order: [urgentView],
    });
    const autopilot = yield* Multica.Autopilot("ReadinessCheck", {
      title: "Alchemy release readiness check",
      executionMode: "create_issue",
      project,
      assignee: squad,
      issueTitleTemplate: "Check release readiness",
      status: "paused",
    });
    yield* Multica.AutopilotScheduleTrigger("WeekdayCheck", {
      autopilot, cron: Cron.parseUnsafe("0 9 * * 1-5", "America/Chicago"),
    });
    const secret = yield* Config.option(Config.Redacted("MULTICA_DEMO_WEBHOOK_SECRET"));
    if (Option.isSome(secret)) yield* Multica.AutopilotWebhookTrigger("ReleasePublished", {
      autopilot, provider: "github",
      signingSecret: secret.value,
      eventFilters: [{ event: "release", actions: ["published"] }],
    });
    const editor = yield* Config.option(Config.String("MULTICA_DEMO_EDITOR_ID"));
    if (Option.isSome(editor)) yield* Multica.AutopilotCollaborator("ReleaseEditor", {
      autopilot, member: editor.value,
    });
    return {
      skillId: skill.id,
      labelId: label.id,
      agentId: agent.id,
      squadId: squad.id,
      membershipId: membership.id,
      reviewerId: reviewer.id,
      workflowId: workflow.id,
      projectId: project.id,
      autopilotId: autopilot.id,
      urgentViewId: urgentView.id,
    };
  }),
);
