// lib/validation.ts
// Tiny glue between the shared zod schemas and the bottom-sheet forms: run a
// schema (plus optional per-field extra rules), get back the first message
// per field to render under the inputs. Forms keep their submit button
// enabled and show these instead of silently greying it out.

import type { z } from "zod";

export type FieldErrors = Record<string, string | undefined>;

type Issue = { path: readonly PropertyKey[]; message: string };

function collect(issues: readonly Issue[], into: FieldErrors, prefix?: string) {
  for (const issue of issues) {
    const key = prefix ?? (issue.path.length ? String(issue.path[0]) : "_form");
    if (!into[key]) into[key] = issue.message;
  }
}

/**
 * Validate `data` with `schema`; `extra` adds stricter per-field rules (e.g.
 * the money decimal-place rule on top of a shared schema's amount field).
 */
export function validateForm<T>(
  schema: z.ZodType<T>,
  data: unknown,
  extra: Record<string, { schema: z.ZodType; value: unknown }> = {},
): { ok: true; data: T } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const res = schema.safeParse(data);
  if (!res.success) collect(res.error.issues, errors);
  for (const [field, rule] of Object.entries(extra)) {
    const r = rule.schema.safeParse(rule.value);
    if (!r.success) collect(r.error.issues, errors, field);
  }
  if (res.success && Object.keys(errors).length === 0) {
    return { ok: true, data: res.data };
  }
  return { ok: false, errors };
}

/** Map the API's `{ errors: { field: [msg] } }` onto FieldErrors. */
export function serverFieldErrors(fields?: Record<string, string[]>): FieldErrors {
  const out: FieldErrors = {};
  for (const [k, v] of Object.entries(fields ?? {})) if (v?.[0]) out[k] = v[0];
  return out;
}

/** Parse a numeric text input. Empty → NaN so the schema reports
 *  "must be a number" rather than accepting 0. */
export function parseNumberInput(raw: string): number {
  const s = raw.trim();
  return s === "" ? Number.NaN : Number(s);
}
