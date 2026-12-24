import { z } from 'zod';
import { RUN_IDS, type RunId } from '@/agent/recording';
import { kindOfId } from '@/evidence/ids';
import { CitationSchema, LABELS } from '@/rca/model';
import { clip } from './http';

/** At most this many evidence ids may be dropped in one replay. */
export const MAX_DROP_IDS = 10;
/** The tester takes at most this many citations. */
export const MAX_CHECK_CITATIONS = 4;

const SAFE_ID_CHARS = /^[A-Za-z0-9_.-]{1,80}$/;

/** A well-formed evidence id: a known prefix and shape, plain characters only. The id may or may not exist in the data. */
export function isEvidenceIdShape(id: string): boolean {
  return SAFE_ID_CHARS.test(id) && kindOfId(id) !== null;
}

/** Narrows to a run id from the committed list. Own-property check, so `constructor` and friends never pass. */
export function isRunId(value: unknown): value is RunId {
  return typeof value === 'string' && (RUN_IDS as readonly string[]).includes(value);
}

/** `/api/replay` POST body. Strict: an unknown key is an error. */
export const ReplayBodySchema = z
  .object({
    run: z.string({ error: 'run must be a string' }).max(16, 'run is too long'),
    drop: z
      .array(
        z
          .string({ error: 'drop ids must be strings' })
          .refine(isEvidenceIdShape, { error: 'drop ids must look like evidence ids' }),
        { error: 'drop must be a list of ids' },
      )
      .max(MAX_DROP_IDS, `drop takes at most ${MAX_DROP_IDS} ids`)
      .optional(),
  })
  .strict();

/** `/api/check` body (`CheckRequest`). Strict: there is no way to send a ledger. */
export const CheckBodySchema = z
  .object({
    label: z.enum(LABELS, { error: 'label must be confirmed, likely or unverified' }),
    citations: z
      .array(CitationSchema, { error: 'citations must be a list' })
      .max(MAX_CHECK_CITATIONS, `at most ${MAX_CHECK_CITATIONS} citations`),
    ignore_seen: z.boolean({ error: 'ignore_seen must be true or false' }).optional(),
  })
  .strict();

/** One short line for the first problem of a failed parse: the field path and a message written here or by Zod, never the caller's value. */
export function describeIssues(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Invalid request';
  const path = issue.path.map((p) => (typeof p === 'number' ? `[${p}]` : String(p))).join('.').replace(/\.\[/g, '[');
  // Zod quotes the offending key for unknown keys; that is the only caller text it can carry.
  const message = issue.code === 'unrecognized_keys' ? 'unknown property' : issue.message;
  return clip(path ? `${path}: ${message}` : message);
}
