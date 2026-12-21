import type { Context } from "@earendil-works/chord/context";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";

/** A progressively disclosed Agent Skill at a location its execution environment can read. */
export type SkillReference = {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly disableModelInvocation?: boolean;
};

/** Source-specific discovery. Skill contents remain behind the environment's ordinary file tools. */
export interface SkillSource {
  list(env: ExecutionEnv, context: Context): Promise<readonly SkillReference[]>;
}

/** Present discovered skills using Pi's progressive-disclosure prompt convention. */
export function createSkills(source: SkillSource): Extension {
  return defineExtension({
    name: "bort.skills",
    sections: [
      section("skills", async (input, context) => {
        if (!input.env) return undefined;
        return formatSkillsForPrompt(await source.list(input.env, context)) || undefined;
      }, { tag: false }),
    ],
  });
}

/** Pi's Agent Skills prompt shape; full instructions are read only when a task matches. */
export function formatSkillsForPrompt(skills: readonly SkillReference[]): string {
  const visible = skills.filter(skill => !skill.disableModelInvocation);
  if (visible.length === 0) return "";

  const lines = [
    "The following skills provide specialized instructions for specific tasks.",
    "Use the read tool to load a skill's file when the task matches its description.",
    "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
    "",
    "<available_skills>",
  ];
  for (const skill of visible) {
    lines.push("  <skill>");
    lines.push(`    <name>${escapeXml(skill.name)}</name>`);
    lines.push(`    <description>${escapeXml(skill.description)}</description>`);
    lines.push(`    <location>${escapeXml(skill.path)}</location>`);
    lines.push("  </skill>");
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
