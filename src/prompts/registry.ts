/**
 * The prompt registry: prompts are files in the repo, reviewed and versioned
 * like code (docs/learn/06).
 *
 *   prompts/<id>/v<N>.yaml        one version of one prompt
 *   prompts/prompts.lock.json     the released versions and their sha-256
 *
 * - A released version never changes: a change is a new file. A released file
 *   whose hash no longer matches the lock stops the gateway from starting.
 *   `npm run prompts:lock` releases new versions; it never rewrites an entry.
 * - A file not in the lock is a draft: evals can run it, the gateway serves it
 *   only when started with --drafts.
 * - Static text first, variables last: `system` has no variables, so every
 *   request with the same prompt shares a prefix a provider can cache.
 * - Every variable is declared and used; a missing or unknown one is an error,
 *   never an empty string.
 * - Rules name fields the schema has, so a typo can't silently never fire.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { ChatMessage } from "../api/chat-request.ts";
import type { PromptPins } from "../config.ts";
import type { OutputSpec, Rule } from "../checks/types.ts";
import { compileSchema } from "../checks/schema.ts";

export const TASKS = ["summarise", "extract", "classify"] as const;
export type Task = (typeof TASKS)[number];

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const VARIABLE = /^[a-z][a-z0-9_]{0,40}$/;
const PLACEHOLDER = /\{\{\s*([^}]*?)\s*\}\}/g;

const ScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
const RuleSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("requires"),
    when: z.strictObject({ field: z.string().min(1), equals: ScalarSchema }),
    then: z.strictObject({ field: z.string().min(1), oneOf: z.array(ScalarSchema).min(1) }),
    message: z.string().min(1).max(300),
  }),
  z.strictObject({
    kind: z.literal("maxWords"),
    field: z.string().min(1).optional(),
    max: z.number().int().min(1).max(10_000),
    message: z.string().min(1).max(300),
  }),
]);

const PromptFileSchema = z.strictObject({
  id: z.string().regex(ID, "prompt ids: lower-case letters, digits and -"),
  version: z.number().int().min(1),
  owner: z.string().min(1),
  task: z.enum(TASKS),
  params: z
    .strictObject({
      temperature: z.number().min(0).max(2).optional(),
      max_tokens: z.number().int().min(1).max(100_000).optional(),
    })
    .default({}),
  output: z.discriminatedUnion("format", [
    z.strictObject({ format: z.literal("text") }),
    z.strictObject({ format: z.literal("json"), schema: z.record(z.string(), z.unknown()) }),
  ]),
  rules: z.array(RuleSchema).default([]),
  system: z.string().min(1),
  user: z.string().min(1),
  variables: z.array(z.string().regex(VARIABLE, "variable names: lower-case letters, digits and _")).min(1),
  changelog: z.string().min(1),
});

export interface Prompt {
  id: string;
  version: number;
  owner: string;
  task: Task;
  params: { temperature?: number; max_tokens?: number };
  format: "text" | "json";
  /** The JSON Schema of the output (json prompts), as written in the file. */
  schema?: Record<string, unknown>;
  rules: Rule[];
  system: string;
  user: string;
  variables: string[];
  changelog: string;
  /** What the output checks need: the format, the compiled schema and the rules. */
  spec: OutputSpec;
  /** In the lock with a matching hash. */
  released: boolean;
  sha256: string;
  file: string;
}

export interface PromptRegistry {
  /** One version, or undefined. */
  get(id: string, version: number): Prompt | undefined;
  /** All versions of a prompt, oldest first. */
  versions(id: string): Prompt[];
  all(): Prompt[];
}

export class PromptError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`prompts are not usable:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.name = "PromptError";
    this.problems = problems;
  }
}

export const LOCK_FILE = "prompts.lock.json";
const VERSION_FILE = /^v([1-9][0-9]*)\.yaml$/;

export const promptKey = (prompt: Pick<Prompt, "id" | "version">): string => `${prompt.id}@${prompt.version}`;
export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Loads and checks every prompt under `dir`. Lists every problem at once. */
export async function loadPrompts(dir: string): Promise<PromptRegistry> {
  const problems: string[] = [];
  const lock = await readLock(dir, problems);
  const prompts: Prompt[] = [];

  const entries = await readdir(dir, { withFileTypes: true });
  for (const folder of entries.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const files = (await readdir(join(dir, folder.name))).filter((name) => name.endsWith(".yaml")).sort();
    for (const name of files) {
      const file = join(folder.name, name);
      const text = await readFile(join(dir, file), "utf8");
      const prompt = parsePrompt(file, text, lock, problems);
      if (prompt !== undefined) prompts.push(prompt);
    }
  }
  for (const key of Object.keys(lock)) {
    if (!prompts.some((prompt) => promptKey(prompt) === key)) problems.push(`${LOCK_FILE}: ${key} is released but its file is missing`);
  }
  if (problems.length > 0) throw new PromptError(problems);

  prompts.sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version);
  return {
    get: (id, version) => prompts.find((prompt) => prompt.id === id && prompt.version === version),
    versions: (id) => prompts.filter((prompt) => prompt.id === id),
    all: () => [...prompts],
  };
}

async function readLock(dir: string, problems: string[]): Promise<Record<string, string>> {
  let text: string;
  try {
    text = await readFile(join(dir, LOCK_FILE), "utf8");
  } catch {
    return {};
  }
  const parsed = z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).safeParse(JSON.parse(text));
  if (!parsed.success) {
    problems.push(`${LOCK_FILE}: must map "id@version" to a sha-256 hex digest`);
    return {};
  }
  return parsed.data;
}

function parsePrompt(file: string, text: string, lock: Record<string, string>, problems: string[]): Prompt | undefined {
  const [folder, name] = file.split("/");
  const fileVersion = VERSION_FILE.exec(name ?? "");
  if (fileVersion === null) {
    problems.push(`${file}: prompt files are named v<N>.yaml`);
    return undefined;
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    problems.push(`${file}: not valid YAML (${error instanceof Error ? error.message.split("\n")[0] : "unknown error"})`);
    return undefined;
  }
  const parsed = PromptFileSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problems.push(`${file}: ${issue.path.join(".") || "(file)"}: ${issue.message}`);
    return undefined;
  }
  const data = parsed.data;
  const before = problems.length;
  if (data.id !== folder) problems.push(`${file}: id "${data.id}" must match its folder "${folder}"`);
  if (data.version !== Number(fileVersion[1])) problems.push(`${file}: version ${data.version} must match its file name`);

  const inSystem = placeholders(data.system);
  if (inSystem.length > 0) problems.push(`${file}: system must not have variables (static text first, so providers can cache it): ${inSystem.join(", ")}`);
  const inUser = placeholders(data.user);
  for (const name of inUser) if (!data.variables.includes(name)) problems.push(`${file}: user uses {{${name}}}, which isn't declared in variables`);
  for (const name of data.variables) if (!inUser.includes(name)) problems.push(`${file}: variable "${name}" is declared but user never uses it`);

  let spec: OutputSpec | undefined;
  if (data.output.format === "json") {
    const schema = data.output.schema;
    if (schema.type !== "object" || schema.additionalProperties !== false) {
      problems.push(`${file}: output.schema must be an object with additionalProperties: false (no keys the caller didn't ask for)`);
    }
    const fields = Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {});
    for (const rule of data.rules) {
      const named = rule.kind === "requires" ? [rule.when.field, rule.then.field] : rule.field === undefined ? [] : [rule.field];
      if (rule.kind === "maxWords" && rule.field === undefined) problems.push(`${file}: a maxWords rule on JSON output needs a field`);
      for (const field of named) if (!fields.includes(field)) problems.push(`${file}: a rule names "${field}", which output.schema doesn't have`);
    }
    try {
      spec = { format: "json", validate: compileSchema(schema), rules: data.rules };
    } catch (error) {
      problems.push(`${file}: output.schema is not a valid JSON Schema (${error instanceof Error ? error.message : "unknown error"})`);
    }
  } else {
    for (const rule of data.rules) {
      if (rule.kind !== "maxWords" || rule.field !== undefined) problems.push(`${file}: text output takes only maxWords rules without a field`);
    }
    spec = { format: "text", rules: data.rules };
  }

  const key = `${data.id}@${data.version}`;
  const digest = sha256(text);
  const locked = lock[key];
  if (locked !== undefined && locked !== digest) {
    problems.push(`${file}: ${key} is released and its file has changed. Released prompts never change: put the change in a new version`);
  }
  if (problems.length > before || spec === undefined) return undefined;

  return {
    id: data.id,
    version: data.version,
    owner: data.owner,
    task: data.task,
    params: data.params,
    format: data.output.format,
    ...(data.output.format === "json" ? { schema: data.output.schema } : {}),
    rules: data.rules,
    system: data.system,
    user: data.user,
    variables: data.variables,
    changelog: data.changelog,
    spec,
    released: locked === digest,
    sha256: digest,
    file,
  };
}

function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""))];
}

export type Rendered = { ok: true; messages: ChatMessage[] } | { ok: false; message: string };

/** The messages for one run: the system text as written, the user template with its variables filled in. */
export function renderPrompt(prompt: Prompt, variables: Readonly<Record<string, string>>): Rendered {
  const missing = prompt.variables.filter((name) => !Object.hasOwn(variables, name));
  if (missing.length > 0) return { ok: false, message: `${promptKey(prompt)} needs ${missing.map((name) => `"${name}"`).join(", ")}` };
  const unknown = Object.keys(variables).filter((name) => !prompt.variables.includes(name));
  if (unknown.length > 0) {
    return { ok: false, message: `${promptKey(prompt)} has no variable ${unknown.map((name) => `"${name}"`).join(", ")}; it takes ${prompt.variables.join(", ")}` };
  }
  // One pass over the template: a value that itself contains {{…}} is left as written, never filled in.
  const user = prompt.user.replace(PLACEHOLDER, (_, name: string) => variables[name] ?? "");
  return {
    ok: true,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: user },
    ],
  };
}

export type Selected = { ok: true; prompt: Prompt; selectedBy: "request" | "pin" | "canary" | "latest" } | { ok: false; message: string };

/**
 * Which version serves a request: the one it names; else the config's pin
 * (or, for a share of requests, the pin's canary); else the latest released
 * version. Drafts are served only when `drafts` is on.
 */
export function selectPrompt(
  registry: PromptRegistry,
  pins: PromptPins,
  id: string,
  version: number | undefined,
  { drafts = false, random = Math.random }: { drafts?: boolean; random?: () => number } = {},
): Selected {
  const usable = (prompt: Prompt | undefined) => prompt !== undefined && (prompt.released || drafts);
  if (version !== undefined) {
    const prompt = registry.get(id, version);
    if (prompt === undefined || !usable(prompt)) {
      const why = prompt === undefined ? "doesn't exist" : "is a draft (not in prompts.lock.json)";
      return { ok: false, message: `${id}@${version} ${why}` };
    }
    return { ok: true, prompt, selectedBy: "request" };
  }
  const pin = Object.hasOwn(pins, id) ? pins[id] : undefined;
  if (pin !== undefined) {
    const canary = pin.canary !== undefined && random() < pin.canary.share;
    const chosen = registry.get(id, canary && pin.canary !== undefined ? pin.canary.version : pin.version);
    // Startup checks every pin, so this only fails if the registry and config disagree.
    if (chosen !== undefined && usable(chosen)) return { ok: true, prompt: chosen, selectedBy: canary ? "canary" : "pin" };
    return { ok: false, message: `${id}: its pinned version isn't available` };
  }
  const latest = registry.versions(id).filter(usable).at(-1);
  if (latest === undefined) return { ok: false, message: `no prompt "${id}"; prompts: ${[...new Set(registry.all().map((prompt) => prompt.id))].join(", ")}` };
  return { ok: true, prompt: latest, selectedBy: "latest" };
}

/** Problems with the config's pins against this registry: checked at startup. */
export function pinProblems(registry: PromptRegistry, pins: PromptPins, drafts = false): string[] {
  const problems: string[] = [];
  for (const [id, pin] of Object.entries(pins)) {
    for (const version of [pin.version, ...(pin.canary !== undefined ? [pin.canary.version] : [])]) {
      const prompt = registry.get(id, version);
      if (prompt === undefined) problems.push(`prompts.${id}: ${id}@${version} doesn't exist`);
      else if (!prompt.released && !drafts) problems.push(`prompts.${id}: ${id}@${version} is a draft; release it (npm run prompts:lock) or start with --drafts`);
    }
  }
  return problems;
}

