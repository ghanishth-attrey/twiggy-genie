import type { z } from 'zod';
import { clean } from './clean.ts';
import { DomainError } from './errors.ts';

/** Checks what a caller sent. The website, the REST API and assistants all hear about a mistake in the same words. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(clean(value));
  if (result.success) return result.data;
  const problems = result.error.issues.map(issue => `${issue.path.join('.') || 'Request'}: ${issue.message}`);
  throw new DomainError('INVALID_INPUT', problems.slice(0, 3).join('. '));
}
