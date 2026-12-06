import {
  agentInput,
  autopilotInput,
  issueInput,
  workflowInput,
  projectInput,
  squadInput,
  type AgentProps,
  type AutopilotProps,
  type IssueProps,
  type IssueWorkflowProps,
  type ProjectProps,
  type SquadProps,
} from "./relationships.ts";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Effect, Layer, Schema as S, Stream } from "effect";
import { api, records, type LabelProps } from "./Api.ts";
import {
  Client,
  MulticaError,
  clientLayer,
  resolveWorkspace,
  type ClientOptions,
} from "./Client.ts";
import { lifecycle, mapInputs } from "./lifecycle.ts";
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

export type Issue = Managed<"Issue", IssueProps, "issue">;
export const Issue = Resource<Issue>("Multica.Issue");
export const IssueProvider = () =>
  Provider.effect(
    Issue,
    Effect.gen(function* () {
      const issues = api(yield* Client).issues;
      return lifecycle(mapInputs(issues, issueInput), () => Stream.runCollect(issues.list()));
    }),
  );

export type Project = Managed<"Project", ProjectProps, "project">;
export const Project = Resource<Project>("Multica.Project");
export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Effect.gen(function* () {
      const projects = api(yield* Client).projects;
      return lifecycle(mapInputs(projects, projectInput), () =>
        projects.listPage({ includeArchived: true }),
      );
    }),
  );

export type Skill = Managed<"Skill", SkillResourceProps, "skill">;
export const Skill = Resource<Skill>("Multica.Skill")(skillContent);
export const SkillProvider = () =>
  Provider.effect(
    Skill,
    Client.use((client) => Effect.succeed(skillLifecycle(client))),
  );

export type Agent = Managed<"Agent", AgentProps, "agent">;
export const Agent = Resource<Agent>("Multica.Agent");
export const AgentProvider = () =>
  Provider.effect(
    Agent,
    Effect.gen(function* () {
      const agents = api(yield* Client).agents;
      return lifecycle(mapInputs(agents, agentInput), () =>
        agents.listPage().pipe(Effect.map((items) => items.filter((agent) => !agent.systemKey))),
      );
    }),
  );

export type Squad = Managed<"Squad", SquadProps, "squad">;
export const Squad = Resource<Squad>("Multica.Squad");
export const SquadProvider = () =>
  Provider.effect(
    Squad,
    Effect.gen(function* () {
      const squads = api(yield* Client).squads;
      return lifecycle(mapInputs(squads, squadInput), () => squads.listPage());
    }),
  );

export type Autopilot = Managed<"Autopilot", AutopilotProps, "autopilot">;
export const Autopilot = Resource<Autopilot>("Multica.Autopilot");
export const AutopilotProvider = () =>
  Provider.effect(
    Autopilot,
    Effect.gen(function* () {
      const autopilots = api(yield* Client).autopilots;
      return lifecycle(mapInputs(autopilots, autopilotInput), () => autopilots.listPage());
    }),
  );

export type IssueWorkflow = Managed<"IssueWorkflow", IssueWorkflowProps, "issueWorkflow">;
export const IssueWorkflow = Resource<IssueWorkflow>("Multica.IssueWorkflow");
export const IssueWorkflowProvider = () =>
  Provider.effect(
    IssueWorkflow,
    Effect.gen(function* () {
      const issueWorkflows = api(yield* Client).issueWorkflows;
      return lifecycle(mapInputs(issueWorkflows, workflowInput), () =>
        issueWorkflows
          .listPage()
          .pipe(Effect.map((items) => items.filter((workflow) => !workflow.isDefault))),
      );
    }),
  );

export type RuntimeLookup =
  | { id: string; name?: never; provider?: never }
  | { name: string; provider?: string; id?: never }
  | { provider: string; name?: never; id?: never };

const runtimeRecord = S.Struct({
  id: S.NonEmptyString,
  name: S.String,
  provider: S.String,
  customName: S.optional(S.NullOr(S.String)),
}).pipe(S.encodeKeys({ customName: "custom_name" }));

export type Runtime = Resource<
  "Multica.Runtime",
  never,
  typeof runtimeRecord.Type,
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
          const runtimes = yield* client.callAs(S.Array(runtimeRecord))("ListAgentRuntimes");
          const matches = runtimes.filter((runtime) => {
            if (selector.id !== undefined) return runtime.id === selector.id;
            return (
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

export const providers = (options?: ClientOptions) =>
  Layer.effect(
    Providers,
    Provider.collection([
      Agent,
      Autopilot,
      Issue,
      IssueWorkflow,
      Label,
      Project,
      Skill,
      Squad,
      runtimeResource,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AgentProvider(),
        AutopilotProvider(),
        IssueProvider(),
        IssueWorkflowProvider(),
        LabelProvider(),
        ProjectProvider(),
        SkillProvider(),
        SquadProvider(),
        RuntimeProvider(),
      ),
    ),
    Layer.provideMerge(
      Layer.effect(Client, Client.use(resolveWorkspace)).pipe(Layer.provide(clientLayer(options))),
    ),
    Layer.orDie,
  );
