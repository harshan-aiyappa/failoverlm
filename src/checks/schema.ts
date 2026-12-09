/**
 * JSON Schema validation for model output, with errors written so that a model
 * can act on them in a repair ("/wants_refund must be boolean, got the string
 * \"true\""), and a person can read them in a log.
 */
import { Ajv } from "ajv";
import type { ErrorObject } from "ajv";

const ajv = new Ajv({ allErrors: true, strict: true });

export type SchemaCheck = (value: unknown) => string[];

/** Compiles a schema once; throws if the schema itself is invalid. */
export function compileSchema(schema: object): SchemaCheck {
  const validate = ajv.compile(schema);
  return (value) => (validate(value) ? [] : (validate.errors ?? []).map((error) => describe(error, value)));
}

function describe(error: ErrorObject, root: unknown): string {
  const where = error.instancePath === "" ? "the reply" : error.instancePath;
  const params = error.params as Record<string, unknown>;
  switch (error.keyword) {
    case "required":
      return `${where} is missing "${String(params.missingProperty)}"`;
    case "additionalProperties":
      return `${where} has a key that isn't allowed: "${String(params.additionalProperty)}"`;
    case "enum":
      return `${where} must be one of ${(params.allowedValues as unknown[]).map((value) => JSON.stringify(value)).join(", ")}, got ${shown(at(root, error.instancePath))}`;
    case "type":
      return `${where} must be ${String(params.type)}, got ${shown(at(root, error.instancePath))}`;
    default:
      return `${where} ${error.message ?? "is invalid"}`;
  }
}

/** The value at a JSON pointer like /items/0/name. */
function at(root: unknown, pointer: string): unknown {
  let value = root;
  for (const part of pointer.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    value = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  }
  return value;
}

function shown(value: unknown): string {
  if (typeof value === "string") return `the string ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`;
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "an object";
  return JSON.stringify(value) ?? String(value);
}
