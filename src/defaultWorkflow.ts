import { Effect } from "effect";
import { api, records } from "./Api.ts";
import { MulticaError, type makeClient } from "./Client.ts";
import { workflowSteps, type DefaultIssueWorkflowProps } from "./relationships.ts";

export function defaultWorkflowLifecycle(client: ReturnType<typeof makeClient>) {
  const workflows = api(client).issueWorkflows;
  const find = () => workflows.listPage().pipe(Effect.map((rows) => rows.find((row) => row.isDefault)));
  return {
    read: ({ output }: { output?: typeof records.issueWorkflow.Type }) => output ? find() : Effect.undefined,
    reconcile: Effect.fn(function* ({ news, olds }: { news: DefaultIssueWorkflowProps; olds?: DefaultIssueWorkflowProps }) {
      const row = yield* find();
      if (!row) return yield* new MulticaError({ message: "Workspace Default workflow is missing." });
      return yield* workflows.update(row.id, {
        description: news.description ?? (olds?.description !== undefined ? "" : undefined),
        steps: workflowSteps(news.steps),
      });
    }),
    // Multica owns the workspace Default. Destroy only releases management.
    delete: () => Effect.void,
  };
}
