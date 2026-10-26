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

/**
 * A number column, whichever way the driver sends it.
 *
 * The two drivers disagree, and the tests only run one of them. Neon's returns
 * `int8` — so every `count(*)` and `sum()` of integers — as a **string**, and
 * PGlite returns it as a number; both return `numeric` (`avg()`, a `::numeric`
 * cast) as a string. `z.number()` would pass every PGlite test and reject every
 * production count. Coercing here is what lets a row schema state the column's
 * meaning rather than its driver encoding. Rejects anything that is not a
 * finite number after coercion, so `'abc'` or `null` still fail.
 */
export const sqlNumber = z
    .union([z.number(), z.bigint(), z.string().trim().min(1)])
    .transform(Number)
    .pipe(z.number().finite());

/**
 * A `timestamptz` column. Both drivers return a `Date` today; a string is
 * accepted (and must parse) so a driver or type-parser change surfaces as a
 * valid `Date` rather than a schema failure on every read.
 */
export const sqlDate = z
    .union([z.date(), z.string()])
    .transform((v) => (v instanceof Date ? v : new Date(v)))
    .pipe(z.date());
