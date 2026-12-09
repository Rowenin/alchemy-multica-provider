import { expect, test } from "bun:test";
import { Stack } from "alchemy";
import * as Output from "alchemy/Output";
import { Cron, Effect } from "effect";
import {
  Agent, AutopilotScheduleTrigger, Autopilot, IssueView, Label, LabelAssignment, McpConfig, McpServer, Project,
  ProjectDirectory, ProjectFolder, ProjectRepository, QuickAction, Skill, Squad, WorkspaceMember, providers,
} from "../src/index.ts";
import { runWithPlatform } from "./support.ts";

const inStack = <A>(effect: Effect.Effect<A, never, any>) => {
  const resources: Record<string, any> = {};
  return runWithPlatform(effect.pipe(
    Effect.map((value) => ({ value, resources })),
    Effect.provideService(Stack, { name: "declared", stage: "test", actions: {}, bindings: {}, resources }),
    Effect.provide(providers({ token: "fixture", workspaceId: "workspace" })),
  ) as Effect.Effect<{ value: A; resources: Record<string, any> }>);
};

const upstream = (resource: { Props: unknown }) => Object.keys(Output.upstreamAny(resource.Props)).sort();

const Roadmap = Project("Roadmap", { title: "Roadmap" });
const Reviewer = Agent("Reviewer", { name: "Reviewer", runtimeId: "runtime" });

test("an unyielded declaration resolves to the same resource as a yielded one and becomes a dependency", async () => {
  const { value: [project, repository, directory], resources } = await inStack(Effect.gen(function* () {
    const repository = yield* ProjectRepository("Source", { project: Roadmap, url: "https://github.com/acme/app" });
    const directory = yield* ProjectDirectory("Checkout", { project: Roadmap, daemonId: "d", localPath: "/src" });
    return [yield* Roadmap, repository, directory] as const;
  }));
  expect(Object.keys(resources).sort()).toEqual(["Checkout", "Roadmap", "Source"]);
  expect(repository.Props.project).toBe(project);
  expect(directory.Props.project).toBe(project);
  expect(upstream(repository)).toEqual(["Roadmap"]);
  expect(upstream(directory)).toEqual(["Roadmap"]);
});

test("relationship props across resources accept declarations", async () => {
  const Checklist = Skill("Checklist", { name: "checklist", content: "# Checklist" });
  const Release = Label("Release", { resourceType: "agent", name: "release", color: "#3478b9" });
  const { value } = await inStack(Effect.gen(function* () {
    const squad = yield* Squad("Team", { name: "Team", leader: Reviewer });
    const autopilot = yield* Autopilot("Triage", {
      title: "Triage", assignee: Reviewer, project: Roadmap, executionMode: "run_only",
    });
    const trigger = yield* AutopilotScheduleTrigger("Weekdays", {
      autopilot: Autopilot("Triage", { title: "Triage", assignee: Reviewer, project: Roadmap, executionMode: "run_only" }),
      cron: Cron.parseUnsafe("0 9 * * 1-5", "UTC"),
    });
    const assignment = yield* LabelAssignment("ReviewerRelease", { label: Release, resource: Reviewer });
    const skillAssignment = yield* LabelAssignment("ChecklistRelease", {
      label: Label("SkillRelease", { resourceType: "skill", name: "release", color: "#3478b9" }), resource: Checklist,
    });
    const quickAction = yield* QuickAction("ReviewAction", { name: "Review", prompt: "Review it.", assignee: Reviewer });
    return { squad, autopilot, trigger, assignment, skillAssignment, quickAction, agent: yield* Reviewer, skill: yield* Checklist };
  }));
  expect(upstream(value.squad)).toEqual(["Reviewer"]);
  expect(upstream(value.quickAction)).toEqual(["Reviewer"]);
  expect(upstream(value.autopilot)).toEqual(["Reviewer", "Roadmap"]);
  expect(upstream(value.trigger)).toEqual(["Triage"]);
  expect(value.assignment.Props.agent).toBe(value.agent);
  expect(upstream(value.assignment)).toEqual(["Release", "Reviewer"]);
  expect(value.skillAssignment.Props.skill).toBe(value.skill);
  expect(upstream(value.skillAssignment)).toEqual(["Checklist", "SkillRelease"]);
});

test("a project's folder accepts a declaration or a lookup", async () => {
  const Planning = ProjectFolder("Planning", { name: "Planning" });
  const { value } = await inStack(Effect.gen(function* () {
    const project = yield* Project("Filed", { title: "Filed", folder: Planning });
    return { project, folder: yield* Planning };
  }));
  expect(value.project.Props.folder).toBe(value.folder);
  expect(upstream(value.project)).toEqual(["Planning"]);
  const lookedUp = () => Project("Archived", { title: "Archived", folder: ProjectFolder.lookup({ name: "Archive" }) });
  expect(typeof lookedUp).toBe("function");
  const subscribed = () => Autopilot("Subscribed", {
    title: "Subscribed", assignee: Reviewer, executionMode: "create_issue",
    subscribers: [WorkspaceMember.lookup({ email: "reviewer@example.com" }), "user-id"],
  });
  expect(typeof subscribed).toBe("function");
});

test("declarations nested in arrays and objects are resolved", async () => {
  const Docs = McpServer("Docs", { name: "docs", config: McpConfig.make({ command: "docs", args: ["serve"] }) });
  const Checklist = Skill("Checklist", { name: "checklist", content: "# Checklist" });
  const { value } = await inStack(Effect.gen(function* () {
    const agent = yield* Agent("Writer", {
      name: "Writer", runtimeId: "runtime", mcpServers: [{ server: Docs, enabled: true }, Docs], skills: [Checklist, "existing"],
    });
    const view = yield* IssueView("Queue", {
      name: "Queue", query: { projectFilters: [Roadmap, "other"], assigneeFilters: [Reviewer] },
    });
    return { agent, view, docs: yield* Docs, checklist: yield* Checklist, project: yield* Roadmap };
  }));
  expect(value.agent.Props.mcpServers).toEqual([{ server: value.docs, enabled: true }, value.docs]);
  expect(value.agent.Props.skills).toEqual([value.checklist, "existing"]);
  expect(upstream(value.agent)).toEqual(["Checklist", "Docs"]);
  expect(value.view.Props.query!.projectFilters).toEqual([value.project, "other"]);
  expect(upstream(value.view)).toEqual(["Reviewer", "Roadmap"]);
});

test("a label assignment to an unsupported declared target fails", async () => {
  const exit = await runWithPlatform(Effect.exit(LabelAssignment("Invalid", {
    label: Label.lookup({ id: "label" }),
    // @ts-expect-error Multica has no project-label assignment endpoint.
    resource: Roadmap,
  }).pipe(
    Effect.provideService(Stack, { name: "declared", stage: "test", actions: {}, bindings: {}, resources: {} }),
    Effect.provide(providers({ token: "fixture", workspaceId: "workspace" })),
  )));
  expect(exit._tag).toBe("Failure");
});
