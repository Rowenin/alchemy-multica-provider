import * as Multica from "@distilled.cloud/multica";
import { Effect, Stream } from "effect";
import { api } from "./Api.ts";
import type { MulticaClient } from "./Client.ts";
import { lifecycle, sameText } from "./lifecycle.ts";
import { fileProject } from "./projectFolder.ts";
import { projectInput, type ProjectProps } from "./relationships.ts";

type Desired = Omit<ReturnType<typeof projectInput>, "folderId"> & { removedMembers: string[] };

export function projectLifecycle(client: MulticaClient) {
  const projects = api(client).projects;
  const apply = Effect.fn(function* (id: string | undefined, desired: Desired) {
    const { workflowId, statusMapping, subscribed, removedMembers, ...fields } = desired;
    let project = id
      ? yield* projects.update(id, fields)
      : yield* projects.create({ ...fields, workflowId });
    const params = { id: project.id };
    if (workflowId !== undefined && (project.workflowId ?? null) !== workflowId) {
      yield* client.run(Multica.setProjectWorkflow, {
        projectId: project.id, workflow_id: workflowId, status_mapping: statusMapping, dry_run: false,
      });
      project = yield* projects.get(project.id);
    }
    if (project.visibility === "private") {
      for (const userId of removedMembers) {
        if (project.leadType === "member" && project.leadId === userId) continue;
        yield* client.run(Multica.removeProjectMember, { ...params, userId }).pipe(
          Effect.catchIf((error) => error.status === 404, () => Effect.undefined),
        );
      }
    }
    if (subscribed !== undefined)
      yield* client.run(subscribed ? Multica.subscribeToProject : Multica.unsubscribeFromProject, params);
    return project;
  });
  const service = lifecycle({
    ...projects, create: (desired: Desired) => apply(undefined, desired), update: apply,
  }, () => Stream.runCollect(projects.list({ includeArchived: true })), {
    client, type: "Multica.Project", noun: "project", active: () => true, creator: (row) => row.creatorId,
    matches: (props: { title: string }) => (row) => sameText(row.title, props.title),
  });
  return {
    ...service,
    reconcile: Effect.fn(function* (args: {
      instanceId: string; news: ProjectProps; olds?: ProjectProps;
      output?: Parameters<typeof service.reconcile>[0]["output"];
    }) {
      const { folderId, ...props } = projectInput(args.news);
      const old = args.olds && projectInput(args.olds);
      const removedMembers = old?.memberIds?.filter((id) => !props.memberIds?.includes(id)) ?? [];
      const folder = folderId ?? (old?.folderId != null ? null : folderId);
      const project = yield* service.reconcile({ ...args, news: {
        ...props,
        workflowId: props.workflowId ?? (old?.workflowId !== undefined ? null : props.workflowId),
        subscribed: props.subscribed ?? (old?.subscribed !== undefined ? false : undefined),
        icon: props.icon ?? (old?.icon != null ? null : props.icon),
        leadType: props.leadType ?? (old?.leadType != null ? null : props.leadType),
        leadId: props.leadId ?? (old?.leadId != null ? null : props.leadId),
        startDate: props.startDate ?? (old?.startDate != null ? null : props.startDate),
        dueDate: props.dueDate ?? (old?.dueDate != null ? null : props.dueDate),
        removedMembers,
      } });
      if (folder !== undefined) yield* fileProject(client, project.id, folder);
      return project;
    }),
  };
}
