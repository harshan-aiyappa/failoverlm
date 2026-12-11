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
 * - Rules name fields the schema has, so a typo can't silently never fire, and
 *   their values fit those fields (checkpoint 2): `equals` of the field's type,
 *   `oneOf` inside its enum, maxWords only on text.
 *
 * Checkpoint 2:
 * - Hashes are taken with line endings made LF, so a Windows checkout (CRLF)
 *   matches the lock. Files written with LF hash as before.
 * - A value with three double quotes in a row would close the """ a template
 *   puts round it: those quotes are escaped (\"), and the runner's suspicion
 *   flags note it (closes_delimiter).
 * - `retired` versions in the config are never served: naming one is a 410.
 * - A canary is chosen per caller (by key id) when there is one, so a caller
 *   sees one version; per request when keys are off.
 * - The lock only grows: lockShrinkage() lists entries removed or changed
 *   since a base, and CI runs it on every pull request.
 */
import { createHash } from "node:crypto";
import type { Scalar } from "../checks/types.ts";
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
/** A prompt file's text with CRLF (and lone CR) line endings made LF: what's hashed and parsed. */
export const normaliseLineEndings = (text: string): string => text.replace(/\r\n?/g, "\n");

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
      const text = normaliseLineEndings(await readFile(join(dir, file), "utf8"));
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
    const properties = (schema.properties as Record<string, FieldSchema> | undefined) ?? {};
    const fields = Object.keys(properties);
    for (const rule of data.rules) {
      const named = rule.kind === "requires" ? [rule.when.field, rule.then.field] : rule.field === undefined ? [] : [rule.field];
      if (rule.kind === "maxWords" && rule.field === undefined) problems.push(`${file}: a maxWords rule on JSON output needs a field`);
      for (const field of named) if (!fields.includes(field)) problems.push(`${file}: a rule names "${field}", which output.schema doesn't have`);
      problems.push(...ruleValueProblems(rule, properties).map((problem) => `${file}: ${problem}`));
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

/** The parts of a field's JSON Schema the rule checks read. */
interface FieldSchema {
  type?: unknown;
  enum?: unknown;
}

/**
 * Rule values that can never match their field (checkpoint 2, Stop 13): `equals: "true"` on a
 * boolean never fires, and a `oneOf` value outside the field's enum always fails, so every answer
 * that triggers the rule ends in a 502.
 */
function ruleValueProblems(rule: Rule, properties: Readonly<Record<string, FieldSchema>>): string[] {
  const problems: string[] = [];
  const fits = (value: Scalar, field: string, what: string) => {
    const schema = Object.hasOwn(properties, field) ? properties[field] : undefined;
    if (schema === undefined) return; // reported as a missing field already
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((type): type is string => typeof type === "string");
    if (types.length > 0 && !types.some((type) => matchesType(value, type))) {
      problems.push(`a rule's ${what} ${JSON.stringify(value)} is not a ${types.join(" or ")}, the type of "${field}", so it can never match`);
    } else if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
      problems.push(`a rule's ${what} ${JSON.stringify(value)} is not one of "${field}"'s values (${schema.enum.map((item) => JSON.stringify(item)).join(", ")})`);
    }
  };
  if (rule.kind === "requires") {
    fits(rule.when.equals, rule.when.field, "equals");
    for (const value of rule.then.oneOf) fits(value, rule.then.field, "oneOf value");
  } else if (rule.field !== undefined) {
    const schema = Object.hasOwn(properties, rule.field) ? properties[rule.field] : undefined;
    if (schema !== undefined && schema.type !== undefined && schema.type !== "string") problems.push(`maxWords counts the words of text, but "${rule.field}" is not a string`);
  }
  return problems;
}

function matchesType(value: Scalar, type: string): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    default:
      return false; // object, array, null: a scalar rule value can't match those
  }
}

/** Three or more double quotes in a row: in a value, they could close the """ a template puts round it. */
const QUOTE_RUN = /"{3,}/g;

/** A value with its runs of three or more double quotes escaped, so it can't end a """-quoted block. */
export function escapeDelimiter(value: string): string {
  return value.replace(QUOTE_RUN, (run) => run.replaceAll('"', '\\"'));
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
  // Quote runs are escaped so a value can't close the """ around it and write outside it.
  const user = prompt.user.replace(PLACEHOLDER, (_, name: string) => escapeDelimiter(variables[name] ?? ""));
  return {
    ok: true,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: user },
    ],
  };
}

export type Selected =
  | { ok: true; prompt: Prompt; selectedBy: "request" | "pin" | "canary" | "latest" }
  | { ok: false; message: string; code: "prompt_not_found" | "prompt_retired" };

export interface SelectOptions {
  drafts?: boolean;
  /** Picks canary requests when there's no caller. Default Math.random. */
  random?: () => number;
  /** Who is asking (a tenant key's id): the canary is chosen per caller, so a caller sees one version. */
  caller?: string;
  /** "id@version" never to be served again (config retiredPrompts). */
  retired?: readonly string[];
}

/** A caller's fixed place in [0, 1) for one prompt's canary: the same caller lands in the same place every time. */
export function callerShare(caller: string, id: string): number {
  return createHash("sha256").update(`${id}\n${caller}`).digest().readUInt32BE(0) / 2 ** 32;
}

/**
 * Which version serves a request: the one it names; else the config's pin
 * (or, for a share of callers, the pin's canary); else the latest released
 * version. Drafts are served only when `drafts` is on; retired versions never.
 */
export function selectPrompt(
  registry: PromptRegistry,
  pins: PromptPins,
  id: string,
  version: number | undefined,
  { drafts = false, random = Math.random, caller, retired = [] }: SelectOptions = {},
): Selected {
  const isRetired = (prompt: Prompt) => retired.includes(promptKey(prompt));
  const usable = (prompt: Prompt | undefined) => prompt !== undefined && (prompt.released || drafts) && !isRetired(prompt);
  if (version !== undefined) {
    const prompt = registry.get(id, version);
    if (prompt !== undefined && isRetired(prompt)) {
      return { ok: false, message: `${id}@${version} is retired; ask for ${id} without a version to get the current one`, code: "prompt_retired" };
    }
    if (prompt === undefined || !usable(prompt)) {
      const why = prompt === undefined ? "doesn't exist" : "is a draft (not in prompts.lock.json)";
      return { ok: false, message: `${id}@${version} ${why}`, code: "prompt_not_found" };
    }
    return { ok: true, prompt, selectedBy: "request" };
  }
  const pin = Object.hasOwn(pins, id) ? pins[id] : undefined;
  if (pin !== undefined) {
    const place = caller === undefined ? random() : callerShare(caller, id);
    const canary = pin.canary !== undefined && place < pin.canary.share;
    const chosen = registry.get(id, canary && pin.canary !== undefined ? pin.canary.version : pin.version);
    // Startup checks every pin, so this only fails if the registry and config disagree.
    if (chosen !== undefined && usable(chosen)) return { ok: true, prompt: chosen, selectedBy: canary ? "canary" : "pin" };
    return { ok: false, message: `${id}: its pinned version isn't available`, code: "prompt_not_found" };
  }
  const latest = registry.versions(id).filter(usable).at(-1);
  if (latest === undefined) {
    return { ok: false, message: `no prompt "${id}"; prompts: ${[...new Set(registry.all().map((prompt) => prompt.id))].join(", ")}`, code: "prompt_not_found" };
  }
  return { ok: true, prompt: latest, selectedBy: "latest" };
}

/** Problems with the config's pins and retired list against this registry: checked at startup. */
export function pinProblems(registry: PromptRegistry, pins: PromptPins, drafts = false, retired: readonly string[] = []): string[] {
  const problems: string[] = [];
  for (const [id, pin] of Object.entries(pins)) {
    for (const version of [pin.version, ...(pin.canary !== undefined ? [pin.canary.version] : [])]) {
      const prompt = registry.get(id, version);
      if (prompt === undefined) problems.push(`prompts.${id}: ${id}@${version} doesn't exist`);
      else if (retired.includes(promptKey(prompt))) problems.push(`prompts.${id}: ${id}@${version} is pinned, but retiredPrompts lists it`);
      else if (!prompt.released && !drafts) problems.push(`prompts.${id}: ${id}@${version} is a draft; release it (npm run prompts:lock) or start with --drafts`);
    }
  }
  for (const key of retired) {
    const [id, version] = key.split("@");
    if (registry.get(id ?? "", Number(version)) === undefined) problems.push(`retiredPrompts: ${key} doesn't exist`);
  }
  return problems;
}

/**
 * What a new lock loses against a base lock (the one on main): entries removed or given another
 * hash. Released prompts never change, so CI fails on any of these; adding entries is fine.
 */
export function lockShrinkage(base: Readonly<Record<string, string>>, next: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  for (const [key, digest] of Object.entries(base)) {
    if (!Object.hasOwn(next, key)) problems.push(`${key} was released and is no longer in ${LOCK_FILE}`);
    else if (next[key] !== digest) problems.push(`${key} was released with sha-256 ${digest.slice(0, 12)}…, and ${LOCK_FILE} now says ${next[key]?.slice(0, 12)}…`);
  }
  return problems;
}

