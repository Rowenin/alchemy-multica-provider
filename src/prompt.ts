import { isDeclaration } from "alchemy/Declared";
import * as Output from "alchemy/Output";
import { Effect } from "effect";
import type { Property, Providers } from "./Providers.ts";
import { describeOption, describeProperty, requireOption, type OptionPropertyType, type PropertyType } from "./property.ts";

/** Free text that also takes a {@link prompt}. Any string is one. */
export type Prose = string & { readonly "~prose"?: true };

const kinds = {
  "Multica.Agent": ["agent", "name"],
  "Multica.Squad": ["squad", "name"],
  "Multica.Project": ["project", "title"],
  "Multica.Autopilot": ["autopilot", "title"],
  "Multica.Label": ["label", "name"],
  "Multica.Skill": ["skill", "name"],
  "Multica.QuickAction": ["quick action", "name"],
  "Multica.ProjectFolder": ["project folder", "name"],
  "Multica.IssueView": ["issue view", "name"],
  "Multica.IssueWorkflow": ["issue workflow", "name"],
  "Multica.DefaultIssueWorkflow": ["issue workflow", "name"],
  "Multica.McpServer": ["MCP server", "name"],
  "Multica.RuntimeProfile": ["runtime profile", "displayName"],
  "Multica.Runtime": ["runtime", "name"],
  "Multica.WorkspaceMember": ["member", "name", "userId"],
  "Multica.ProjectMember": ["member", "name", "userId"],
} as const satisfies Record<string, readonly [noun: string, display: string, id?: string]>;

/** A Multica resource a prompt can name. */
export type Mentionable = { readonly Type: keyof typeof kinds | "Multica.Property" };

/**
 * What a prompt can mention: a resource, its unyielded declaration, a thunk
 * returning either (for a module that imports this one), an `Output`, or a
 * plain value.
 */
export type Mention =
  | Mentionable
  | Effect.Effect<Mentionable, never, Providers>
  | (() => Mentionable | Effect.Effect<Mentionable, never, Providers>)
  | Output.Output<any>
  | PropertyOption
  | string
  | number
  | boolean;

const PromptTypeId = "~alchemy-multica/Prompt";

/** Text that names other resources, rendered at deploy time. Yielding it yields what it mentions. */
export interface Prompt extends Effect.Effect<Output.Output<string>, never, Providers> {
  readonly [PromptTypeId]: typeof PromptTypeId;
}

export const isPrompt = (value: unknown): value is Prompt =>
  typeof value === "object" && value !== null && PromptTypeId in value;

const dedent = (strings: ReadonlyArray<string>): string[] => {
  const lines = strings.join("\u0000").split("\n");
  const margin = lines
    .slice(1)
    .filter((line) => line.trim().length > 0)
    .reduce((least, line) => Math.min(least, line.length - line.trimStart().length), Infinity);
  const cut = Number.isFinite(margin) ? margin : 0;
  return [lines[0]!, ...lines.slice(1).map((line) => line.slice(Math.min(cut, line.length - line.trimStart().length)))]
    .join("\n")
    .replace(/^[ \t]*\n/, "")
    .replace(/\n[ \t]*$/, "")
    .split("\u0000");
};

const PropertyOptionTypeId = "~alchemy-multica/PropertyOption";

/** A property, its unyielded declaration, or a thunk returning either. */
export type PropertyReference<Type extends PropertyType = PropertyType, Options extends string = string> =
  | Property<Type, Options>
  | Effect.Effect<Property<Type, Options>, never, Providers>
  | (() => Property<Type, Options> | Effect.Effect<Property<Type, Options>, never, Providers>);

/** One option of a `Select` or `MultiSelect` property, for a {@link prompt}. */
export interface PropertyOption {
  readonly [PropertyOptionTypeId]: { readonly property: PropertyReference; readonly option: string };
}

/**
 * Names one option of a `Select` or `MultiSelect` property in a {@link prompt}.
 * It renders as `"<option>" (option ID <id>)`. TypeScript accepts only the
 * option names the property declares.
 *
 * ### Naming an option
 * **Example:** Instructions that pick a value
 * ```typescript
 * instructions: Multica.prompt`Set ${Severity} to ${Multica.Property.option(Severity, "Critical")} for outages.`,
 * ```
 */
export const propertyOption = <const Options extends string>(
  property: PropertyReference<OptionPropertyType, Options>,
  option: NoInfer<Options>,
): PropertyOption => ({ [PropertyOptionTypeId]: { property: property as PropertyReference, option } });

const isPropertyOption = (value: unknown): value is PropertyOption =>
  typeof value === "object" && value !== null && PropertyOptionTypeId in value;

// Thunks and declarations give the resource they stand for.
const resolve = (value: unknown): Effect.Effect<unknown> => {
  if (typeof value === "function" && !Output.isOutput(value) && !Effect.isEffect(value))
    return resolve((value as () => unknown)());
  if (isDeclaration(value)) return Effect.flatMap(value, resolve);
  return Effect.succeed(value);
};

type PropertyAttributes = Parameters<typeof describeProperty>[0];
const propertyAttributes = (resource: Record<string, Output.Output<any>>) =>
  Output.map(
    Output.all(resource.id!, resource.name!, resource.type!, resource.config!),
    ([id, name, type, config]): PropertyAttributes => ({ id, name, type, config }),
  );

const render = (mention: unknown): Effect.Effect<unknown> => Effect.flatMap(resolve(mention), (value) => {
  if (isPropertyOption(value)) {
    const { property, option } = value[PropertyOptionTypeId];
    return Effect.map(resolve(property), (resource) =>
      Output.map(propertyAttributes(resource as Record<string, Output.Output<any>>), (attributes) =>
        describeOption(requireOption(attributes, option))));
  }
  const type = (value as { Type?: unknown } | null | undefined)?.Type;
  if (type === "Multica.Property")
    return Effect.succeed(Output.map(propertyAttributes(value as Record<string, Output.Output<any>>), describeProperty));
  if (typeof type !== "string") return Effect.succeed(value);
  const kind = (kinds as Record<string, readonly string[]>)[type];
  if (kind === undefined)
    return Effect.die(new Error(`Multica.prompt cannot mention a ${type}. Mention one of: ${[...Object.keys(kinds), "Multica.Property"].join(", ")}.`));
  const [noun, display, idField = "id"] = kind;
  const resource = value as Record<string, Output.Output<string>>;
  return Effect.succeed(Output.interpolate`the "${resource[display!]}" ${noun} (${idField === "id" ? "ID" : "user ID"} ${resource[idField]})`);
});

/**
 * Write agent instructions, squad instructions, autopilot task prompts,
 * workflow step instructions, or quick-action comments that name other
 * resources. Each mentioned resource renders as `the "<name>" <kind> (ID <id>)`,
 * members as `the "<name>" member (user ID <id>)`. A `Property` also lists the
 * values it takes: `the "<name>" property (ID <id>; value: one of "<option>"
 * (option ID <id>), …)` for a select, or the value format for other types, and
 * `Property.option` names one option. Mentioned resources become
 * dependencies, so they are created first and a rename updates the text on
 * the next deploy. Shared indentation and outer blank lines are removed.
 *
 * Two resources whose props mention each other, such as an agent whose
 * instructions mention the squad it leads, cannot be planned: the deploy
 * fails with a `DeclarationCycleError`.
 *
 * ### Mentioning resources
 * **Example:** Agent instructions that name a project, a squad, and a label
 * ```typescript
 * const Roadmap = Multica.Project("Roadmap", { title: "Roadmap" });
 * const Core = Multica.Squad("Core", { name: "Core", leader: Lead });
 * const Bug = Multica.Label("Bug", { name: "bug", color: "#d73a4a" });
 * export const Triage = Multica.Agent("Triage", {
 *   name: "Triage",
 *   runtime,
 *   instructions: Multica.prompt`
 *     File the issue in ${Roadmap}, assigned to ${Core}. Add ${Bug}.
 *   `,
 * });
 * // File the issue in the "Roadmap" project (ID 0f3c…), assigned to the "Core" squad (ID 8a21…). Add the "bug" label (ID 5d0e…).
 * ```
 *
 * ### Mentioning a module that imports this one
 * A mention may be a thunk, read when the prompt is yielded.
 *
 * **Example:** Thunk mention
 * ```typescript
 * instructions: Multica.prompt`Hand finished work to ${() => Reviewers}.`,
 * ```
 *
 * ### Inside a stack program
 * **Example:** Yield the prompt for its `Output<string>`
 * ```typescript
 * const lead = yield* Multica.Agent("Lead", { name: "Lead", runtime });
 * const text = yield* Multica.prompt`Report to ${lead}.`;
 * ```
 */
export const prompt = (strings: TemplateStringsArray, ...mentions: ReadonlyArray<Mention>): Prompt =>
  Object.setPrototypeOf(
    { [PromptTypeId]: PromptTypeId },
    Effect.suspend(() =>
      Effect.map(Effect.forEach(mentions, render), (parts) =>
        Output.interpolate(dedent(strings) as unknown as TemplateStringsArray, ...parts) as Output.Output<string>,
      ),
    ),
  );
