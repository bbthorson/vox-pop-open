/**
 * Ambient declaration for CSS side-effect imports (`import './globals.css'`).
 *
 * TypeScript 6 checks side-effect imports that earlier versions let through:
 * without this, `app/layout.tsx` fails with TS2882, "Cannot find module or type
 * declarations for side-effect import of './globals.css'". Next's own ambient
 * types (`next-env.d.ts`) do not cover the bare side-effect form, and that file
 * is generated — it carries a "should not be edited" banner — so the
 * declaration lives here instead.
 *
 * Deliberately untyped: nothing in this app imports a *binding* out of a
 * stylesheet (no CSS Modules `styles.foo`), so there is nothing to model. If
 * CSS Modules are ever adopted, give `*.module.css` its own declaration with a
 * `Record<string, string>` default export rather than widening this one.
 */
declare module '*.css';
