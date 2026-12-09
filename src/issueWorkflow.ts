import { Effect } from "effect";
import { api, records } from "./Api.ts";
import type { MulticaClient } from "./Client.ts";
import { lifecycle, mapInputs, sameText } from "./lifecycle.ts";
import { removalMapping, validateWorkflow } from "./issueWorkflowStep.ts";
import { workflowInput, workflowRemovals, workflowSteps, type IssueWorkflowProps } from "./relationships.ts";

export function issueWorkflowLifecycle(client: MulticaClient) {
  const issueWorkflows = api(client).issueWorkflows;
  const service = lifecycle(mapInputs(issueWorkflows, workflowInput), () =>
    issueWorkflows
      .listPage()
      .pipe(Effect.map((items) => items.filter((workflow) => !workflow.isDefault))),
    {
      client, type: "Multica.IssueWorkflow", noun: "issue workflow", creator: (row) => row.ownerId,
      matches: (props: { name: string }) => (row) => sameText(row.name, props.name),
    },
  );
  return {
    ...service,
    reconcile: Effect.fn(function* (args: {
      instanceId: string;
      news: IssueWorkflowProps;
      olds?: IssueWorkflowProps;
      output?: typeof records.issueWorkflow.Type;
    }) {
      const steps = args.news.steps ?? (args.olds?.steps ? [] : undefined);
      const wire = workflowSteps(steps);
      const removals = workflowRemovals(args.news.onRemove);
      yield* validateWorkflow(args.news.name, wire ?? [], removals);
      // The engine resolves every step before the workflow, so one update publishes them all.
      const current = args.output ? yield* service.lookup(args.output) : undefined;
      const moves = wire ? removalMapping(current?.steps, wire, removals) : {};
      const statusMapping = Object.keys(moves).length ? { ...moves, ...args.news.statusMapping } : args.news.statusMapping;
      const { onRemove: _, ...news } = args.news;
      return yield* service.reconcile({ ...args, news: { ...news, steps, statusMapping } });
    }),
  };
}
