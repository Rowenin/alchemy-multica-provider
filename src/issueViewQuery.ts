import type { Priority, ProjectInput } from "./Api.ts";
import type { Agent, Label, Project, Squad } from "./Providers.ts";
import { actor, id } from "./relationships.ts";

type ActorId = { type: "member" | "agent" | "squad"; id: string };
type FilterActor = Agent | Squad | ActorId;
type ActorKey = `${ActorId["type"]}:${string}`;
type Status = "backlog" | "todo" | "in_progress" | "in_review" | "done" | "blocked" | "cancelled" | (string & {});
type Relation = "assigned" | "created" | "my_agents" | "subscribed" | "blocked";
type DueDate = "overdue" | "today" | "this_week" | "next_7_days" | "none";
type PropertyValue = string | {
  op: "contains" | "gt" | "gte" | "lt" | "lte" | "before" | "after";
  value: string;
};
type DateFilter = { field: "created_at" | "updated_at" } & (
  | { preset: "today" | "last_3_days" | "last_7_days"; from?: never; to?: never }
  | { from: string; to: string; preset?: never }
);

type DimensionValues = {
  status: Status;
  priority: Priority;
  assignee: FilterActor | ActorKey | "none";
  creator: FilterActor | ActorKey;
  project: Project | string;
  projectStatus: NonNullable<ProjectInput["status"]>;
  label: Label | string;
  relation: Relation;
  dueDate: DueDate;
};

type Condition = { type: "condition"; id?: string; negated?: boolean } & (
  | { [K in keyof DimensionValues]: { field: K; values: DimensionValues[K][] } }[keyof DimensionValues]
  | { field: `property:${string}`; values: PropertyValue[] }
);
type Group<T> = { type: "group"; id?: string; match: "all" | "any"; children: T[] };

export type IssueViewQuery = {
  statusFilters?: Status[];
  priorityFilters?: Priority[];
  assigneeFilters?: FilterActor[];
  includeNoAssignee?: boolean;
  creatorFilters?: FilterActor[];
  projectFilters?: (Project | string)[];
  includeNoProject?: boolean;
  projectStatusFilters?: DimensionValues["projectStatus"][];
  labelFilters?: (Label | string)[];
  relationFilters?: Relation[];
  dueDateFilters?: DueDate[];
  negatedFilters?: (keyof DimensionValues)[];
  propertyFilters?: Record<string, PropertyValue[]>;
  advancedFilter?: Group<Condition | Group<Condition>> | null;
  agentRunningFilter?: boolean;
  agentIdleFilter?: boolean;
  unreadFilter?: boolean;
  dateFilter?: DateFilter | null;
};

const filterActor = (value: FilterActor): ActorId => "type" in value ? value : actor(value);

function encodeCondition(condition: Condition) {
  switch (condition.field) {
    case "project":
    case "label":
      return { ...condition, values: condition.values.map(id) };
    case "assignee":
    case "creator":
      return { ...condition, values: condition.values.map((value) => {
        if (typeof value === "string") return value;
        const actor = filterActor(value);
        return `${actor.type}:${actor.id}`;
      }) };
    default:
      return condition;
  }
}

export function issueViewQuery({
  projectFilters, labelFilters, assigneeFilters, creatorFilters, advancedFilter, ...filters
}: IssueViewQuery = {}) {
  return {
    ...filters,
    ...(projectFilters && { projectFilters: projectFilters.map(id) }),
    ...(labelFilters && { labelFilters: labelFilters.map(id) }),
    ...(assigneeFilters && { assigneeFilters: assigneeFilters.map(filterActor) }),
    ...(creatorFilters && { creatorFilters: creatorFilters.map(filterActor) }),
    ...(advancedFilter !== undefined && { advancedFilter: advancedFilter && {
      ...advancedFilter,
      children: advancedFilter.children.map((node) => node.type === "condition" ? encodeCondition(node) : {
        ...node, children: node.children.map(encodeCondition),
      }),
    } }),
  };
}
