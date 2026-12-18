import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createFilesystemSkillSource, defaultSkillRoots, loadFilesystemSkills } from "./filesystem.js";
import { createSkills, formatSkillsForPrompt, type SkillSource } from "./index.js";

async function fixture(): Promise<{ root: string; env: NodeExecutionEnv; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "bort-skills-"));
  return {
    root,
    env: new NodeExecutionEnv({ cwd: root }),
    async cleanup() { await rm(root, { recursive: true, force: true }); },
  };
}

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

const skill = (name: string, description: string, body = "Follow these instructions.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

test("filesystem source follows Pi's progressive skill discovery", async (t) => {
  const { root, env, cleanup } = await fixture();
  t.after(cleanup);
  const global = join(root, "global");
  const project = join(root, "project");

  await put(join(global, "review", "SKILL.md"), skill("review", "Review a change."));
  await put(join(global, "review", "references", "checks.md"), "Check the tests.\n");
  await put(join(global, "manual", "SKILL.md"),
    "---\nname: manual\ndescription: Only when requested.\ndisable-model-invocation: true\n---\n");
  await put(join(global, "notes.md"), skill("notes", "Organize notes."));
  await put(join(global, "bad", "SKILL.md"), "---\nname: bad\n---\nNo description.\n");
  await put(join(global, ".hidden", "SKILL.md"), skill("hidden", "Must stay hidden."));
  await put(join(global, "node_modules", "dependency", "SKILL.md"), skill("dependency", "Must stay hidden."));
  await put(join(project, "duplicate", "SKILL.md"), skill("review", "Project duplicate loses."));
  await put(join(project, "nested", "deploy", "SKILL.md"), skill("deploy", "Deploy the service."));
  await symlink(join(global, "review"), join(project, "linked-review"));

  const skills = await loadFilesystemSkills(env, [global, project], BACKGROUND_CONTEXT);
  assert.deepEqual(skills.map(({ name, description, disableModelInvocation }) =>
    [name, description, disableModelInvocation ?? false]), [
    ["manual", "Only when requested.", true],
    ["notes", "Organize notes.", false],
    ["review", "Review a change.", false],
    ["deploy", "Deploy the service.", false],
  ]);
  assert.equal(skills.find(entry => entry.name === "review")?.path, join(global, "review", "SKILL.md"));

  const supporting = await env.readTextFile(join(global, "review", "references", "checks.md"), BACKGROUND_CONTEXT);
  assert.deepEqual(supporting, { ok: true, value: "Check the tests.\n" });
});

test("skill prompt uses Pi's list shape and hides manual-only skills", () => {
  const prompt = formatSkillsForPrompt([
    { name: "review&check", description: "Use <carefully>.", path: "/skills/review/SKILL.md" },
    { name: "manual", description: "Manual only.", path: "/skills/manual/SKILL.md", disableModelInvocation: true },
  ]);
  assert.match(prompt, /Use the read tool to load a skill's file/);
  assert.match(prompt, /<name>review&amp;check<\/name>/);
  assert.match(prompt, /<description>Use &lt;carefully&gt;\.<\/description>/);
  assert.match(prompt, /<location>\/skills\/review\/SKILL\.md<\/location>/);
  assert.doesNotMatch(prompt, /manual/);
});

test("skills are rediscovered for each prompt request", async (t) => {
  const { root, env, cleanup } = await fixture();
  t.after(cleanup);
  const skillsRoot = join(root, "skills");
  const source = createFilesystemSkillSource(async () => [skillsRoot]);
  const extension = createSkills(source);
  const render = extension.sections![0]!.render;
  const input = { env } as unknown as Parameters<typeof render>[0];

  assert.equal(await render(input, BACKGROUND_CONTEXT), undefined);
  await put(join(skillsRoot, "later", "SKILL.md"), skill("later", "Added after startup."));
  assert.match(await render(input, BACKGROUND_CONTEXT) ?? "", /<name>later<\/name>/);
});

test("skill extension asks only its source and emits nothing without an environment", async () => {
  let calls = 0;
  const source: SkillSource = {
    async list() {
      calls += 1;
      return [{ name: "one", description: "One skill.", path: "/one/SKILL.md" }];
    },
  };
  const render = createSkills(source).sections![0]!.render;
  assert.equal(await render({ env: undefined } as Parameters<typeof render>[0], BACKGROUND_CONTEXT), undefined);
  assert.equal(calls, 0);
});

test("default roots follow the execution environment's home and cwd", async (t) => {
  const { root, env, cleanup } = await fixture();
  t.after(cleanup);
  const roots = await defaultSkillRoots(env, BACKGROUND_CONTEXT);
  assert.equal(roots[1], join(root, ".pi", "skills"));
  assert.match(roots[0] ?? "", /[\\\/]\.pi[\\\/]agent[\\\/]skills$/);
});
