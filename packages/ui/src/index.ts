// Root barrel. apps/web and apps/public mostly import via subpaths
// (`@vox-pop/ui/components/ui/button`, `@vox-pop/ui/lib/utils`,
// `@vox-pop/ui/config/brand`), but the bare entry re-exports the curated
// component barrel for convenience / external consumers.
export * from './components/ui';
