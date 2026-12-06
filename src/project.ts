import { Effect, Stream } from "effect";
import { api } from "./Api.ts";
import type { makeClient } from "./Client.ts";
import { lifecycle } from "./lifecycle.ts";
import { projectInput, type ProjectProps } from "./relationships.ts";

type Desired = ReturnType<typeof projectInput> & { removedMembers: string[] };

export function projectLifecycle(client: ReturnType<typeof makeClient>) {
  const projects = api(client).projects;
  const apply = Effect.fn(function* (id: string | undefined, desired: Desired) {
    const { workflowId, statusMapping, archived, subscribed, removedMembers, ...fields } = desired;
    if (id && archived === false && (yield* projects.get(id)).archivedAt)
      yield* client.call("RestoreProject", { params: { id } });
    let project = id
      ? yield* projects.update(id, fields)
      : yield* projects.create({ ...fields, workflowId });
    const params = { id: project.id };
    if (workflowId !== undefined && (project.workflowId ?? null) !== workflowId) {
      yield* client.call("SetProjectWorkflow", {
        params, json: { workflow_id: workflowId, status_mapping: statusMapping },
      });
      project = yield* projects.get(project.id);
    }
    if (project.visibility === "private") {
      for (const userId of removedMembers) {
        if (project.leadType === "member" && project.leadId === userId) continue;
        yield* client.call("RemoveProjectMember", { params: { ...params, userId } }).pipe(
          Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
        );
      }
    }
    if (subscribed !== undefined)
      yield* client.call(subscribed ? "SubscribeToProject" : "UnsubscribeFromProject", { params });
    if (archived && !project.archivedAt) {
      yield* client.call("ArchiveProject", { params });
      return yield* projects.get(project.id);
    }
    return project;
  });
  const service = lifecycle({
    ...projects, create: (desired: Desired) => apply(undefined, desired), update: apply,
  }, () => Stream.runCollect(projects.list({ includeArchived: true })), undefined, () => true);
  return {
    ...service,
    reconcile: (args: {
      instanceId: string; news: ProjectProps; olds?: ProjectProps;
      output?: Parameters<typeof service.reconcile>[0]["output"];
    }) => {
      const props = projectInput(args.news);
      const old = args.olds && projectInput(args.olds);
      const removedMembers = old?.memberIds?.filter((id) => !props.memberIds?.includes(id)) ?? [];
      return service.reconcile({ ...args, news: {
        ...props,
        workflowId: props.workflowId ?? (old?.workflowId !== undefined ? null : props.workflowId),
        archived: props.archived ?? (old?.archived !== undefined ? false : undefined),
        subscribed: props.subscribed ?? (old?.subscribed !== undefined ? false : undefined),
        icon: props.icon ?? (old?.icon != null ? null : props.icon),
        leadType: props.leadType ?? (old?.leadType != null ? null : props.leadType),
        leadId: props.leadId ?? (old?.leadId != null ? null : props.leadId),
        startDate: props.startDate ?? (old?.startDate != null ? null : props.startDate),
        dueDate: props.dueDate ?? (old?.dueDate != null ? null : props.dueDate),
        removedMembers,
      } });
    },
  };
}
