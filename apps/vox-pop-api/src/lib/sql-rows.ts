import { z } from 'zod';

/**
 * Parse the rows a SQL query returned.
 *
 * The Neon driver types its result as `any`/`Record[]`, so a bare `as Row[]` is
 * an unchecked claim about what the database sent back. Every adapter that reads
 * a row declares a Zod schema for it and goes through here, so a column that
 * changes type or disappears fails at the read with a readable error instead of
 * surfacing three layers up as `undefined`.
 */
export function parseRows<S extends z.ZodType>(schema: S, rows: unknown): z.infer<S>[] {
    return z.array(schema).parse(rows);
}

/** `RETURNING uid` / `SELECT uid`. */
export const UidRowSchema = z.object({ uid: z.string() });
