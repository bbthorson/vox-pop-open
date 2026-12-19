import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * Lets Vitest read the bytes of a jsdom `Blob` under jsdom 31.3+.
 *
 * Loaded into every Vitest worker with `--import` (`execArgv` in `react.ts`),
 * not as a setup file: see "Why a preload" below.
 *
 * ## The failure
 *
 * When a jsdom `Blob` crosses into Node — `URL.createObjectURL(blob)`, or a
 * `FormData` with a file handed to `fetch` — Vitest copies its bytes into a
 * Node `Blob` (`makeCompatBlob`). jsdom exposes no public synchronous way to
 * read them, so Vitest requires jsdom's generated webidl2js helper module and
 * calls its `implForWrapper`. It looks for that module at two hardcoded paths:
 *
 *   jsdom/lib/generated/idl/utils.js          (jsdom 28.1 – 31.2)
 *   jsdom/lib/jsdom/living/generated/utils.js (older)
 *
 * jsdom 31.3.0 renamed the module to `lib/generated/idl/webidl2js-api.js`
 * (with the internals in `webidl2js-internals.js`), so neither path resolves.
 * Vitest then falls back to an own-Symbol lookup that only worked before jsdom
 * 30.1, finds nothing, and throws "Vitest cannot read the bytes of a jsdom
 * Blob". Vitest 5.1.2 and the 5.2.0 betas through beta.3 still know only the
 * two old paths.
 *
 * ## The fix
 *
 * Vitest resolves the path with `createRequire`, i.e. through Node's module
 * resolver, so a synchronous resolve hook (`module.registerHooks`, which also
 * covers `require`) remaps it. This hook remaps exactly one request, the
 * jsdom 28.1–31.2 path, to the module that replaced it, and only when the old
 * path does not resolve and the new one does. On an older jsdom it does
 * nothing; on a jsdom that renames the module again it does nothing either, and
 * the original error comes back rather than something stranger.
 *
 * ## Why a preload
 *
 * Two things that look simpler do not work. A setup file cannot call
 * `registerHooks`: Vitest stubs it out in test code ("not available when
 * running in Vitest"). And patching `Module._resolveFilename` from a setup
 * file has no effect on `createRequire(...).resolve`, which Vitest uses. A
 * preload runs in the worker thread itself, before Vitest's sandbox exists, so
 * it registers once per worker and reaches Vitest's own code.
 *
 * ## When to delete this
 *
 * When Vitest learns the new path (its `createBlobImplGetter`). Check with:
 *
 *   grep -rho '"jsdom/lib[^"]*"' node_modules/vitest/dist | sort -u
 *
 * If `webidl2js-api.js` is in that list, delete this file and the `execArgv`
 * entry in `react.ts`. `CreatePromptForm.test.tsx` in apps/web is the suite
 * that fails without it.
 */

const OLD_PATH = 'jsdom/lib/generated/idl/utils.js';
const NEW_PATH = 'jsdom/lib/generated/idl/webidl2js-api.js';

function resolves(id) {
    try {
        return createRequire(import.meta.url).resolve(id);
    } catch {
        return null;
    }
}

const replacement = resolves(OLD_PATH) === null ? resolves(NEW_PATH) : null;

if (replacement) {
    const url = pathToFileURL(replacement).href;
    registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === OLD_PATH) return { url, shortCircuit: true };
            return nextResolve(specifier, context);
        },
    });
}
