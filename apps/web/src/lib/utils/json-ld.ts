/**
 * Serialize an object for safe injection into a `<script type="application/ld+json">`
 * tag via dangerouslySetInnerHTML.
 *
 * JSON.stringify alone does not escape `</` — so if a user-controlled string
 * contains `</script>`, it closes the script tag and anything that follows
 * executes as HTML. Escape `<` to `\u003c` in the serialized JSON: valid JSON,
 * still valid JSON-LD, and safe to embed inline.
 *
 * See https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html#output-encoding-for-html-contexts
 */
export function jsonLd(data: unknown): string {
    return (JSON.stringify(data) ?? '').replace(/</g, '\\u003c');
}
