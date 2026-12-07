import type { Priority, ProjectInput } from "./Api.ts";
import type { Effect } from "effect";
import type { Agent, Label, Project, Property, Providers, Squad } from "./Providers.ts";
import { requireOption, type OptionPropertyType, type PropertyType } from "./property.ts";
import { actor, id, userId, type MemberInput, type MemberRef } from "./relationships.ts";

type ActorId = { type: "member" | "agent" | "squad"; id: string };
type FilterActor = Agent | Squad | MemberRef | ActorId;
type ActorKey = `${ActorId["type"]}:${string}`;
type Status = "backlog" | "todo" | "in_progress" | "in_review" | "done" | "blocked" | "cancelled" | (string & {});
type Relation = "assigned" | "created" | "my_agents" | "subscribed" | "blocked";
type DueDate = "overdue" | "today" | "this_week" | "next_7_days" | "none";
type PropertyFilterOp = "contains" | "gt" | "gte" | "lt" | "lte" | "before" | "after";
/** A property filter value as Multica stores it. */
type PropertyValue = string | { op: PropertyFilterOp; value: string };
type None = "__none__";

/**
 * The values `Property.filter` takes for a property, by its type. `"__none__"`
 * matches issues where the property is unset.
 */
export type PropertyFilterValue<Type extends PropertyType, Options extends string = string> =
  | None
  | (Type extends OptionPropertyType ? Options
    : Type extends "checkbox" ? boolean
    : Type extends "number" ? number | { op: "gt" | "gte" | "lt" | "lte"; value: number }
    : Type extends "date" ? string | { op: "before" | "after"; value: string }
    : Type extends "actor" | "multi_actor" ? MemberInput
    : string | { op: "contains"; value: string });

/** One property's filter, made by `Property.filter`. Values within it match any; filters on different properties all apply. */
export interface PropertyFilter {
  readonly property: Property | string;
  readonly values: readonly PropertyFilterValue<PropertyType>[];
}

/**
 * Filters a saved view by one property. Values are checked against the property's
 * type: option names for `Select` and `MultiSelect`, booleans for `Checkbox`,
 * numbers or comparisons for `Number`, `YYYY-MM-DD` dates or `before`/`after` for
 * `Date`, members for `Member` and `Members`, and text or `contains` otherwise.
 *
 * ### Filtering a view
 * **Example:** Critical issues estimated at 3 or more
 * ```typescript
 * query: { propertyFilters: [
 *   Multica.Property.filter(Severity, ["Critical"]),
 *   Multica.Property.filter(Estimate, [{ op: "gte", value: 3 }]),
 * ] },
 * ```
 */
export const propertyFilter = <const Type extends PropertyType, const Options extends string>(
  property: Property<Type, Options> | Effect.Effect<Property<Type, Options>, never, Providers>,
  values: NoInfer<PropertyFilterValue<Type, Options>>[],
): PropertyFilter => ({ property: property as Property, values });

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
  | (PropertyFilter & { field?: never })
);
type Group<T> = { type: "group"; id?: string; match: "all" | "any"; children: T[] };

/** A saved issue filter. Resource references are translated to Multica IDs. */
export type IssueViewQuery = {
  /** Issue status keys to include. */
  statusFilters?: Status[];
  /** Priorities to include. */
  priorityFilters?: Priority[];
  /** Assignees to include: agents, squads, members, or actor IDs. */
  assigneeFilters?: FilterActor[];
  /** Also include unassigned issues. */
  includeNoAssignee?: boolean;
  /** Creators to include. */
  creatorFilters?: FilterActor[];
  /** Projects to include: `Project` resources or IDs. */
  projectFilters?: (Project | string)[];
  /** Also include issues without a project. */
  includeNoProject?: boolean;
  /** Project statuses to include. */
  projectStatusFilters?: DimensionValues["projectStatus"][];
  /** Labels to include: `Label` resources or IDs. */
  labelFilters?: (Label | string)[];
  /** Your relation to the issue. */
  relationFilters?: Relation[];
  /** Due-date buckets to include. */
  dueDateFilters?: DueDate[];
  /** Dimensions whose filter is inverted (exclude instead of include). */
  negatedFilters?: (keyof DimensionValues)[];
  /**
   * Custom property filters: a list of `Property.filter` results, or Multica's
   * record of values by property ID.
   */
  propertyFilters?: PropertyFilter[] | Record<string, PropertyValue[]>;
  /** A nested all/any condition tree. `null` clears it. */
  advancedFilter?: Group<Condition | Group<Condition>> | null;
  /** Only issues an agent is working on. */
  agentRunningFilter?: boolean;
  /** Only issues assigned to an idle agent. */
  agentIdleFilter?: boolean;
  /** Only unread issues. */
  unreadFilter?: boolean;
  /** Created or updated date range. `null` clears it. */
  dateFilter?: DateFilter | null;
};

const filterActor = (value: FilterActor): ActorId => {
  if ("type" in value) return value;
  if ("userId" in value) return { type: "member", id: userId(value) };
  return actor(value);
};

// Alchemy resolves a Property reference to its attributes before reconcile.
type ResolvedProperty = Parameters<typeof requireOption>[0];

const propertyId = (property: Property | string) => typeof property === "string" ? property : id(property);

const wireValue = (value: PropertyFilterValue<PropertyType>): PropertyValue => {
  if (typeof value === "string") return value;
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if ("op" in value) return { op: value.op, value: String(value.value) };
  return "member:" + userId(value);
};

function propertyValues({ property, values }: PropertyFilter): PropertyValue[] {
  const resolved = typeof property === "string" ? undefined : property as unknown as ResolvedProperty;
  return values.map((value) => {
    if (value === "__none__" || !resolved) return wireValue(value);
    switch (resolved.type) {
      case "select":
      case "multi_select":
        return requireOption(resolved, value as string).id;
      case "actor":
      case "multi_actor":
        return "member:" + userId(value as MemberInput);
      default:
        return wireValue(value);
    }
  });
}

function encodeCondition(condition: Condition) {
  if (condition.field === undefined) {
    const { property, values, ...rest } = condition;
    return { ...rest, field: `property:${propertyId(property)}`, values: propertyValues({ property, values }) };
  }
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
  projectFilters, labelFilters, assigneeFilters, creatorFilters, advancedFilter, propertyFilters, ...filters
}: IssueViewQuery = {}) {
  return {
    ...filters,
    ...(propertyFilters && { propertyFilters: Array.isArray(propertyFilters)
      ? Object.fromEntries(propertyFilters.map((filter) => [propertyId(filter.property), propertyValues(filter)]))
      : propertyFilters }),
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
