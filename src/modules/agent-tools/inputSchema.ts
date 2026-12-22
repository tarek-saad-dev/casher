/**
 * Declarative input validation for agent tools.
 *
 * The repo has no schema library on the server path, so this is a small, dependency-free
 * validator over the declared fields. It rejects unknown keys, normalises integers and dates to
 * canonical strings, and never coerces a value into something the wrapped route would not accept.
 */
import type { AgentToolDefinition, AgentToolInputField } from './types';

export type AgentToolInput = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

export type AgentToolValidation =
  | {
      readonly ok: true;
      readonly query: Record<string, string>;
      readonly pathParams: Record<string, string>;
      readonly body: Record<string, string>;
    }
  | { readonly ok: false; readonly errors: readonly string[] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INTEGER_RE = /^-?\d+$/;
const DEFAULT_MAX_LENGTH = 128;

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function isRealCalendarDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map((part) => Number(part));
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
  );
}

type FieldResult = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string };

function validateField(field: AgentToolInputField, raw: unknown): FieldResult {
  const label = field.name;
  if (field.type === 'boolean') {
    if (raw === true || raw === 'true') return { ok: true, value: 'true' };
    if (raw === false || raw === 'false') return { ok: true, value: 'false' };
    return { ok: false, error: `${label} must be true or false` };
  }

  if (field.type === 'integer') {
    const text = typeof raw === 'number' ? String(raw) : String(raw).trim();
    if (!INTEGER_RE.test(text)) return { ok: false, error: `${label} must be an integer` };
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed)) return { ok: false, error: `${label} is out of range` };
    if (field.minimum !== undefined && parsed < field.minimum) {
      return { ok: false, error: `${label} must be >= ${field.minimum}` };
    }
    if (field.maximum !== undefined && parsed > field.maximum) {
      return { ok: false, error: `${label} must be <= ${field.maximum}` };
    }
    return { ok: true, value: String(parsed) };
  }

  if (typeof raw === 'boolean') {
    return { ok: false, error: `${label} must be a string value` };
  }
  const text = String(raw).trim();
  const maxLength = field.maxLength ?? DEFAULT_MAX_LENGTH;
  if (text.length > maxLength) return { ok: false, error: `${label} is longer than ${maxLength}` };
  if (/[\u0000-\u001f\u007f]/.test(text)) return { ok: false, error: `${label} contains control characters` };

  if (field.type === 'date') {
    if (!isRealCalendarDate(text)) return { ok: false, error: `${label} must be a YYYY-MM-DD date` };
    return { ok: true, value: text };
  }

  if (field.type === 'enum') {
    const allowed = field.enumValues ?? [];
    const match = allowed.find((candidate) => candidate.toLowerCase() === text.toLowerCase());
    if (!match) {
      return { ok: false, error: `${label} must be one of: ${allowed.join(', ')}` };
    }
    return { ok: true, value: match };
  }

  return { ok: true, value: text };
}

function validateGroup(
  fields: readonly AgentToolInputField[],
  input: AgentToolInput,
  errors: string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    const raw = input[field.name];
    if (isBlank(raw)) {
      if (field.required) errors.push(`${field.name} is required`);
      continue;
    }
    const result = validateField(field, raw);
    if (!result.ok) {
      errors.push(result.error);
      continue;
    }
    out[field.name] = result.value;
  }
  return out;
}

export function validateAgentToolInput(
  definition: AgentToolDefinition,
  input: AgentToolInput,
): AgentToolValidation {
  const known = new Set<string>([
    ...definition.pathParams.map((field) => field.name),
    ...definition.query.map((field) => field.name),
    ...(definition.body ?? []).map((field) => field.name),
  ]);
  const unknown = Object.keys(input).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    return { ok: false, errors: [`unknown input: ${unknown.sort().join(', ')}`] };
  }

  const errors: string[] = [];
  const query = validateGroup(definition.query, input, errors);
  const pathParams = validateGroup(definition.pathParams, input, errors);
  const body = validateGroup(definition.body ?? [], input, errors);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, query, pathParams, body };
}

/** Fills the declared path parameters into the route path. */
export function resolveAgentToolPath(
  definition: AgentToolDefinition,
  pathParams: Readonly<Record<string, string>>,
): string {
  return definition.pathParams.reduce(
    (path, field) =>
      path.replace(`[${field.name}]`, encodeURIComponent(pathParams[field.name] ?? '')),
    definition.routePath,
  );
}

/**
 * The JSON body a write route expects, from the validated field strings. A tool with a `bodyMap`
 * builds its own shape (arrays, nested objects); everything else is the flat case, with integers
 * typed back to numbers the way the route's own client would send them.
 *
 * Throws when a `bodyMap` rejects the values it was given — a malformed JSON list, for instance —
 * and the caller turns that into an INVALID_INPUT refusal rather than an empty body.
 */
export function buildAgentToolBody(
  definition: AgentToolDefinition,
  values: Readonly<Record<string, string>>,
): Record<string, unknown> {
  if (definition.bodyMap) return definition.bodyMap(values);
  const body: Record<string, unknown> = {};
  for (const field of definition.body ?? []) {
    const value = values[field.name];
    if (value === undefined) continue;
    body[field.name] = field.type === 'integer' ? Number(value) : value;
  }
  return body;
}
