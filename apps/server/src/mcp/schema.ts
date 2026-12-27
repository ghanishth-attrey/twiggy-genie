import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';

/**
 * Some clients only read one type per field, so "a string or nothing" is published as two choices and not as a list
 * of types.
 */
function oneTypeEach(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(oneTypeEach);
  if (!node || typeof node !== 'object') return node;
  const { type, ...rest } = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, oneTypeEach(value)]));
  if (Array.isArray(type)) return { ...rest, anyOf: type.map(one => ({ type: one })) };
  return type === undefined ? rest : { type, ...rest };
}

function published(
  schema: z.ZodType,
  io: 'input' | 'output',
  validate: StandardSchemaWithJSON['~standard']['validate'],
): StandardSchemaWithJSON {
  const json = oneTypeEach(z.toJSONSchema(schema, { io })) as Record<string, unknown>;
  return {
    '~standard': { version: 1, vendor: 'twiggy', validate, jsonSchema: { input: () => json, output: () => json } },
  };
}

/**
 * Published here but checked by the tool itself, so a mistake gets our own INVALID_INPUT and not the wording of the
 * library.
 */
export const inputSchema = (schema: z.ZodType) => published(schema, 'input', value => ({ value }));
/** The library checks every answer against this before sending it. */
export const outputSchema = (schema: z.ZodType) => published(schema, 'output', schema['~standard'].validate);
