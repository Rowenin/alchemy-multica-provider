import * as Multica from "@distilled.cloud/multica";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Effect, Schema as S } from "effect";
import { propertyRecord } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import { lifecycle, sameText } from "./lifecycle.ts";

type Record_ = typeof propertyRecord.Type;

/** Property types whose values are picked from a fixed option list. */
export type OptionPropertyType = "select" | "multi_select";
/** Every Multica property type. */
export type PropertyType =
  | OptionPropertyType
  | "text" | "number" | "date" | "checkbox" | "url"
  | "actor" | "multi_actor" | "multi_text" | "multi_url";

/** Icon keys Multica accepts for a property. */
export type PropertyIcon =
  | "circle-dot" | "signal-high" | "user-round" | "folder-kanban" | "calendar-days" | "tag" | "milestone"
  | "flag" | "bookmark" | "star" | "target" | "shield" | "bug" | "zap" | "rocket" | "sparkles" | "lightbulb"
  | "globe-2" | "link" | "hash" | "list-checks" | "circle-check" | "clock-3" | "briefcase-business"
  | "layers-3" | "gauge" | "database" | "code-2" | "palette" | "megaphone" | "map-pin" | "package"
  | "wrench" | "heart" | "circle-alert" | "lock-keyhole";

export interface PropertyOptionProps<Name extends string = string> {
  /** Option name, unique in the property ignoring case. At most 32 characters. */
  name: Name;
  /** Hex color, for example `#d73a4a`. */
  color: string;
}

/** Props every property constructor takes. */
export interface PropertyBaseProps {
  /**
   * Name shown on issues, unique in the workspace ignoring case, including archived
   * properties. At most 32 characters. Built-in field names such as `status` or
   * `due date` are reserved.
   */
  name: string;
  /** Free-text description. At most 500 characters. Leaving it out clears it. */
  description?: string;
  /** Icon shown beside the name. Leaving it out clears it. */
  icon?: PropertyIcon;
}

/** Props of `Property.Select` and `Property.MultiSelect`. `Options` is the union of option names. */
export interface PropertyOptionsProps<Options extends string = string> extends PropertyBaseProps {
  /**
   * Options in display order, 1 to 200. Options keep their Multica IDs (and the
   * issues that use them) across deploys by name, so renaming an option removes
   * the old one, which Multica refuses while issues still use it.
   */
  options: PropertyOptionProps<Options>[];
}

/**
 * The stored props of a property. The constructor sets `type`, Multica's name for
 * the value type, and changing it replaces the property.
 */
export type PropertyProps<Type extends PropertyType = PropertyType, Options extends string = string> =
  PropertyBaseProps & { type: Type; options?: PropertyOptionProps<Options>[] };

type Wire = {
  name: string;
  type: PropertyType;
  description: string;
  icon: string;
  config?: { options: { id?: string; name: string; color: string }[] };
  archived?: boolean;
};

const normalColor = (color: string) => {
  const hex = color.trim().toLowerCase();
  return hex.startsWith("#") ? hex : "#" + hex;
};

/** The wire body for `props`. */
export const propertyInput = (props: PropertyProps): Wire => ({
  name: props.name.trim(),
  type: props.type,
  description: (props.description ?? "").trim(),
  icon: props.icon ?? "",
  ...(props.options && {
    config: { options: props.options.map((option) => ({ name: option.name.trim(), color: normalColor(option.color) })) },
  }),
});

/**
 * Gives each option the ID of the same-named option on `current`, so Multica
 * keeps it (and the issue values that point at it) instead of replacing it.
 */
const keepOptionIds = (wire: Wire, current?: Record_): Wire => {
  const existing = current?.config.options ?? [];
  if (!wire.config) return wire;
  return {
    ...wire,
    config: {
      options: wire.config.options.map(({ id: _, ...option }) => {
        const id = existing.find((row) => row.name.toLowerCase() === option.name.toLowerCase())?.id;
        return id ? { id, ...option } : option;
      }),
    },
  };
};

export function propertyLifecycle(client: MulticaClient) {
  const list = () =>
    client.runAs(S.Struct({ properties: S.Array(propertyRecord) }))(Multica.listProperties, { include_archived: true, include_usage: false }).pipe(Effect.map((body) => body.properties));
  const get = (id: string) => client.request("GET", "/api/properties/" + encodeURIComponent(id)).pipe(
    Effect.flatMap((data) => S.decodeUnknownEffect(propertyRecord)(data).pipe(
      Effect.mapError(() => new MulticaError({ message: "Unexpected Multica response", body: data })),
    )),
  );
  const patch = (id: string, { type: _, ...body }: Partial<Wire>) =>
    client.runAs(propertyRecord)(Multica.updateProperty, { id, ...body } as Multica.UpdatePropertyRequest);
  const service = lifecycle<Wire, Record_, { name: string }>({
    get,
    // Names stay taken after archiving, so a property destroyed earlier is restored.
    create: Effect.fn(function* (props) {
      const taken = (yield* list()).find((row) => sameText(row.name.toLowerCase(), props.name.toLowerCase()));
      const { archived: _, ...body } = props;
      if (!taken) return yield* client.runAs(propertyRecord)(Multica.createProperty, body as Multica.CreatePropertyRequest);
      const archived = taken.archived && taken;
      // A live match reaches here only when a type change replaces a property under the same name.
      if (!archived || archived.type !== props.type)
        return yield* new MulticaError({
          message: `Multica: ${archived ? "an archived" : "a"} ${taken.type} property is already named "${taken.name}", and Multica keeps property names taken after archiving. Give the ${props.type} property a different name, or rename the existing one in Multica.`,
        });
      return yield* patch(archived.id, { ...keepOptionIds(body, archived), archived: false });
    }),
    update: patch,
    remove: (id) => patch(id, { archived: true }).pipe(Effect.asVoid),
  }, list, {
    client, type: "Multica.Property", noun: "property", active: () => true, unique: true,
    matches: (props: { name: string }) => (row) => sameText(row.name.toLowerCase(), props.name.toLowerCase()),
  });
  return {
    ...service,
    reconcile: Effect.fn(function* (args: { instanceId: string; news: PropertyProps; output?: Record_ }) {
      const current = args.output ? yield* service.lookup(args.output) : undefined;
      return yield* service.reconcile({ ...args, news: { ...keepOptionIds(propertyInput(args.news), current), archived: false } });
    }),
    diff: ({ olds, news }: { olds: PropertyProps; news: Input<PropertyProps> }) =>
      Effect.sync(() => {
        if (isResolved(news) && olds.type !== news.type) return { action: "replace" as const };
      }),
  };
}

type Described = Pick<Record_, "id" | "name" | "type" | "config">;

const valueForms: Record<Exclude<PropertyType, OptionPropertyType>, string> = {
  text: "text",
  number: "a number",
  date: "a date, YYYY-MM-DD",
  checkbox: "true or false",
  url: "a URL",
  actor: "one workspace member",
  multi_actor: "workspace members",
  multi_text: "a list of text values",
  multi_url: "a list of URLs",
};

/** How a prompt names an option: `"Critical" (option ID …)`. */
export const describeOption = (option: { id: string; name: string }) => `"${option.name}" (option ID ${option.id})`;

/** How a prompt names a property: its name, ID, type, and the values it takes. */
export function describeProperty(property: Described) {
  const options = property.config.options ?? [];
  const values =
    property.type === "select"
      ? "one of " + options.map(describeOption).join(", ")
      : property.type === "multi_select"
        ? "any of " + options.map(describeOption).join(", ")
        : valueForms[property.type];
  return `the "${property.name}" property (ID ${property.id}; value: ${values})`;
}

/** The option of a resolved property with this name (ignoring case) or ID. */
export function findOption(property: Described, value: string) {
  const options = property.config.options ?? [];
  return options.find((option) => option.id === value) ??
    options.find((option) => option.name.toLowerCase() === value.trim().toLowerCase());
}

/** The option, or a defect naming the valid ones. */
export function requireOption(property: Described, value: string) {
  const option = findOption(property, value);
  if (option) return option;
  const names = (property.config.options ?? []).map((row) => `"${row.name}"`).join(", ");
  throw new MulticaError({ message: `Multica: the "${property.name}" property has no option "${value}". Its options are ${names}.` });
}
