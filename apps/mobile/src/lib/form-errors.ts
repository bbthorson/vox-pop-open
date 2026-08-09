import type { ZodError } from 'zod';

/**
 * Zod issues → a flat, path-keyed error map.
 *
 * `apps/web` gets this for free from `react-hook-form`'s `zodResolver`, which
 * walks the issue list and hangs messages off `formState.errors`. There is no
 * react-hook-form here (it is a DOM-register-based library, and a form on this
 * screen is `useState` plus a `safeParse` on submit), so the walk is done
 * explicitly — but against the SAME schema, so the two apps reject the same
 * input with the same wording.
 *
 * Keys are dotted paths, matching how the field is addressed in the form
 * state: `handle`, `links.0.url`. A whole-array issue — the "up to five links"
 * ceiling — lands on the bare array key, `links`, so the message renders under
 * the group rather than under a field that isn't the problem.
 *
 * **First issue per path wins.** A field with two failures has one place to
 * render a message, and the first is the one Zod considers most specific.
 */
export type FieldErrors = Record<string, string>;

export function fieldErrorsFromZod(error: ZodError): FieldErrors {
    const errors: FieldErrors = {};
    for (const issue of error.issues) {
        const key = issue.path.join('.');
        if (!(key in errors)) errors[key] = issue.message;
    }
    return errors;
}

/**
 * The message for one field, if any.
 *
 * A helper rather than an index expression because call sites read better as
 * `errorFor(errors, 'links', index, 'url')` than as a template literal, and
 * because it keeps the dotted-path convention in one place instead of spread
 * across every `<Field>` in the form.
 */
export function errorFor(errors: FieldErrors, ...path: Array<string | number>): string | undefined {
    return errors[path.join('.')];
}
