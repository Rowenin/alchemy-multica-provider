import * as Alchemy from "alchemy";
import * as Multica from "alchemy-multica-provider";
import { Config, Effect, Option } from "effect";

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
    const agent = yield* Multica.Agent("Coordinator", {
      name: "Alchemy release coordinator",
      runtime: Multica.RuntimeModel.lookup({ runtime, id: "gpt-6.2-sol" }),
      instructions: "Review release readiness and summarize any blockers for the release owner.",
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
    const membership = yield* Multica.SquadMember("ReleaseReviewer", {
      squad,
      agent: reviewer,
      role: "Verify test results and rollback steps.",
    });
    const workflow = yield* Multica.IssueWorkflow("ReleaseReview", {
      name: "Alchemy release review",
      steps: [
        {
          statusKey: "todo",
          handler: squad,
          instructions: "Review the checklist before marking the release ready.",
        },
      ],
    });
    const project = yield* Multica.Project("Release", {
      title: "Alchemy release demo",
      status: "planned",
      lead: agent,
      workflow,
    });
    const autopilot = yield* Multica.Autopilot("ReadinessCheck", {
      title: "Alchemy release readiness check",
      executionMode: "create_issue",
      project,
      assignee: squad,
      issueTitleTemplate: "Check release readiness",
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
    };
  }),
);
