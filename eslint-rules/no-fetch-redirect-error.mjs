/**
 * ESLint rule: vox-pop/no-fetch-redirect-error
 *
 * Forbids `redirect: 'error'` in a fetch / Request init.
 *
 * Every deployable in this repo runs on workerd (Cloudflare Workers), and
 * workerd does not implement it: `fetch(url, { redirect: 'error' })` throws
 *
 *   TypeError: Invalid redirect value, must be one of "follow" or "manual"
 *   ("error" won't be implemented since it does not make sense at the edge;
 *   use "manual" and check the response status code)
 *
 * before any request is made. Node and undici accept it, so every test passes
 * while production fails on every call. That shipped three times: Antiphony's
 * DID-document fetch (every BFF→Antiphony call answered 401), browser web
 * push (every send failed), and the BFF's audio redirect follow-up.
 *
 * Use `redirect: 'manual'`, then refuse a 3xx (or `res.type ===
 * 'opaqueredirect'`) yourself. Code that genuinely runs only in a browser may
 * disable the rule on that line, with a comment saying so.
 */

/** Strip TS wrappers (`'error' as const`, `satisfies`) to the underlying value. */
function unwrap(node) {
    let current = node;
    while (
        current &&
        (current.type === "TSAsExpression" ||
            current.type === "TSSatisfiesExpression" ||
            current.type === "TSNonNullExpression")
    ) {
        current = current.expression;
    }
    return current;
}

function isStringValue(node, value) {
    const n = unwrap(node);
    if (!n) return false;
    if (n.type === "Literal") return n.value === value;
    if (n.type === "TemplateLiteral") {
        return n.expressions.length === 0 && n.quasis[0]?.value.cooked === value;
    }
    return false;
}

function isRedirectKey(property) {
    if (property.computed) return isStringValue(property.key, "redirect");
    const key = property.key;
    if (key.type === "Identifier") return key.name === "redirect";
    return isStringValue(key, "redirect");
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "Forbid `redirect: 'error'` in fetch options: workerd throws on it. Use `redirect: 'manual'` and refuse a 3xx yourself.",
        },
        messages: {
            redirectError:
                "`redirect: 'error'` throws a TypeError on Cloudflare Workers (workerd implements only 'follow' and 'manual'), though Node accepts it and tests pass. Use `redirect: 'manual'` and refuse a 3xx / `opaqueredirect` response yourself.",
        },
        schema: [],
    },
    create(context) {
        return {
            Property(node) {
                if (node.parent?.type !== "ObjectExpression") return;
                if (!isRedirectKey(node)) return;
                if (!isStringValue(node.value, "error")) return;
                context.report({ node, messageId: "redirectError" });
            },
        };
    },
};

export default rule;
