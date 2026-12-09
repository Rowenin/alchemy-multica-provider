import * as Multica from "@distilled.cloud/multica";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { stringify as stringifyYaml } from "yaml";
import { api, records, type SkillProps } from "./Api.ts";
import { MulticaError, type MulticaClient } from "./Client.ts";
import { lifecycle, sameText } from "./lifecycle.ts";

type RemoteSkill = {
  type: "github" | "skills_sh" | "clawhub";
  url: string;
};

type FolderSkill = {
  type: "folder";
  content: string;
  files: NonNullable<SkillProps["files"]>;
};

/** A `SKILL.md` built from frontmatter and a Markdown body. */
export interface InlineSkillProps {
  /** YAML frontmatter fields. */
  frontmatter: {
    name: string;
    description: string;
    license?: string;
    compatibility?: string;
    metadata?: Readonly<Record<string, string>>;
    "allowed-tools"?: string;
    [key: string]: unknown;
  };
  /** Markdown body after the frontmatter. */
  body: string;
  /** Supporting files by relative path. */
  files?: Readonly<Record<string, string>>;
}

type InlineSkill = InlineSkillProps & { type: "inline" };

export interface SkillResourceProps extends Omit<SkillProps, "content"> {
  /**
   * `SKILL.md` text, or a source from `Skill.Inline`, `Skill.Folder`, `Skill.GitHub`, `Skill.ClawHub`, or `Skill.SkillSh`.
   * Remote sources are imported and refreshed on each deploy.
   */
  content?: string | InlineSkill | RemoteSkill | FolderSkill;
}

const sourceUrl = (value: string, host: string) => {
  const trimmed = value.trim();
  const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    ![host, `www.${host}`].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new TypeError(`Expected a skill URL on ${host}`);
  }
  return url.href;
};

function inline(content: string): string;
function inline(content: InlineSkillProps): InlineSkill;
function inline(content: string | InlineSkillProps): string | InlineSkill {
  return typeof content === "string" ? content : { ...content, type: "inline" };
}

export const skillContent = {
  Inline: inline,
  GitHub: (url: string): RemoteSkill => ({ type: "github", url: sourceUrl(url, "github.com") }),
  ClawHub: (url: string): RemoteSkill => ({ type: "clawhub", url: sourceUrl(url, "clawhub.ai") }),
  SkillSh: (url: string): RemoteSkill => ({ type: "skills_sh", url: sourceUrl(url, "skills.sh") }),
  Folder: (directory: string): FolderSkill => {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const readText = (path: string) => {
      const content = decoder.decode(readFileSync(path));
      if (content.includes("\0")) throw new TypeError(`Expected a text skill file at ${path}`);
      return content;
    };

    let content: string | undefined;
    const files: FolderSkill["files"] = [];
    const visit = (prefix: string) => {
      const entries = readdirSync(join(directory, prefix), { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const path = prefix + entry.name;
        if (entry.isDirectory()) visit(path + "/");
        if (!entry.isFile()) continue;
        if (!prefix && entry.name.toUpperCase() === "SKILL.MD") {
          if (entry.name === "SKILL.md") content = readText(join(directory, path));
          continue;
        }
        files.push({ path, content: readText(join(directory, path)) });
      }
    };
    visit("");
    if (content === undefined) throw new TypeError(`Expected SKILL.md in ${directory}`);
    return { type: "folder", content, files };
  },
};

const configObject = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function skillLifecycle(client: MulticaClient) {
  const skills = api(client).skills;
  const service = lifecycle(skills, () => skills.listPage(), {
    client, type: "Multica.Skill", noun: "skill", creator: (row) => row.createdBy,
    matches: (props: { name: string }) => (row) => sameText(row.name, props.name),
    // Remote skills keep their ownership stamp in config, which Multica does not show.
    owner: (record) => {
      const owner = configObject(record.config).alchemy_instance_id;
      return typeof owner === "string" ? owner : undefined;
    },
  });
  const refresh = client.runAs(records.skill);

  return {
    ...service,
    reconcile: Effect.fn(function* (input: {
      news: SkillResourceProps;
      olds?: SkillResourceProps;
      output?: (typeof records.skill)["Type"];
      instanceId: string;
    }) {
      const { news, olds, instanceId } = input;
      const { content, files, config, description, name } = news;
      const source = typeof content === "object" ? content : undefined;
      if (source && files !== undefined) {
        return yield* new MulticaError({
          message: "The skill content source already supplies its files",
        });
      }

      const found = yield* service.read({ output: input.output, olds: news, instanceId });
      // Recovery can return a list summary, which omits the revision.
      const current = found && found.revision === undefined ? yield* skills.get(found.id) : found;
      // Leaving the description out clears it, which also drops the stamp earlier versions wrote.
      const tidied = description ?? (current?.description ? "" : undefined);
      const { alchemy_instance_id: owner, origin: _origin, ...otherConfig } =
        configObject(current?.config);

      if (source && "url" in source) {
        const sourceConfig = {
          ...(config ?? (olds?.config !== undefined ? {} : otherConfig)),
          // Refresh replaces the description but carries this ownership stamp forward.
          alchemy_instance_id: instanceId,
          origin: { type: source.type, source_url: source.url },
        };
        const target = current
          ? yield* skills.update(current.id, { config: sourceConfig, baseRevision: current.revision })
          : yield* skills.create({ name, description, config: sourceConfig });
        const imported = yield* refresh(Multica.refreshSkill, { id: target.id });
        if (imported.name === name && (description === undefined || imported.description === description)) return imported;
        return yield* skills.update(target.id, {
          name,
          description: description ?? imported.description ?? undefined,
          baseRevision: imported.revision,
        });
      }

      const wasRemote = owner === instanceId;
      const oldContent = olds?.content;
      const wasBundle = typeof oldContent === "object" &&
        (oldContent.type === "folder" || oldContent.type === "inline");
      const resetBundle = wasRemote || wasBundle;
      const desired: SkillProps = {
        name,
        description: tidied,
        config: config ?? (olds?.config !== undefined ? {} : wasRemote ? otherConfig : undefined),
        content: typeof content === "string" ? content : resetBundle || oldContent !== undefined ? "" : undefined,
        files: files ?? (resetBundle || olds?.files !== undefined ? [] : undefined),
      };
      if (source?.type === "folder") {
        desired.content = source.content;
        desired.files = source.files;
      }
      if (source?.type === "inline") {
        const supportingFiles = source.files ?? {};
        const paths = Object.keys(supportingFiles).sort();
        if (paths.some((path) => path.toUpperCase() === "SKILL.MD")) {
          return yield* new MulticaError({ message: "The Inline body defines SKILL.md" });
        }
        const yaml = stringifyYaml(source.frontmatter, { version: "1.1", lineWidth: 0 });
        desired.content = `---\n${yaml}---\n\n${source.body}`;
        desired.description = description ?? source.frontmatter.description;
        desired.files = paths.map((path) => ({ path, content: supportingFiles[path]! }));
      }
      return current
        ? yield* skills.update(current.id, { ...desired, baseRevision: current.revision })
        : yield* skills.create(desired);
    }),
  };
}
