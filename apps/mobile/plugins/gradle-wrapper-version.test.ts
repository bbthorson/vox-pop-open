import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GRADLE_VERSION, setGradleDistribution } = require('./gradle-wrapper-version');

/**
 * The regression this guards is silent: if the rewrite stops matching, prebuild
 * leaves the template's Gradle version in place and the build fails much later
 * with an opaque `JvmVendorSpec ... IBM_SEMERU` error that looks like a
 * toolchain problem rather than a version pin that quietly stopped applying.
 */

const TEMPLATE = `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-9.0.0-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`;

describe('setGradleDistribution', () => {
    it('rewrites the template version to the pinned one', () => {
        const out = setGradleDistribution(TEMPLATE, '8.14.3');

        expect(out).toContain('gradle-8.14.3-bin.zip');
        expect(out).not.toContain('gradle-9.0.0');
    });

    it('leaves every other line untouched', () => {
        const out = setGradleDistribution(TEMPLATE, '8.14.3');

        // Only the distributionUrl line may differ — a greedy pattern that ate
        // neighbouring properties would break the wrapper in a way that is
        // tedious to trace back here.
        const changed = TEMPLATE.split('\n').filter((line, i) => line !== out.split('\n')[i]);
        expect(changed).toHaveLength(1);
        expect(changed[0]).toContain('distributionUrl');
    });

    it('preserves the "all" distribution flavour', () => {
        // Switching an `all` user to `bin` would silently drop Gradle sources.
        const allTemplate = TEMPLATE.replace('9.0.0-bin', '9.0.0-all');

        expect(setGradleDistribution(allTemplate, '8.14.3')).toContain('gradle-8.14.3-all.zip');
    });

    it('handles a prerelease template version', () => {
        const rc = TEMPLATE.replace('gradle-9.0.0-bin', 'gradle-9.1.0-rc-2-bin');

        const out = setGradleDistribution(rc, '8.14.3');
        expect(out).toContain('gradle-8.14.3-bin.zip');
        expect(out).not.toContain('rc-2');
    });

    it('is idempotent', () => {
        // prebuild may run repeatedly against an existing android/ directory.
        const once = setGradleDistribution(TEMPLATE, GRADLE_VERSION);

        expect(setGradleDistribution(once, GRADLE_VERSION)).toBe(once);
    });

    it('pins a version compatible with AGP 8.12 and the foojay 0.5.0 resolver', () => {
        // Floor: AGP 8.12 requires Gradle 8.13+. Ceiling: Gradle 9 removed
        // JvmVendorSpec.IBM_SEMERU, which foojay-resolver 0.5.0 references.
        const [major, minor] = GRADLE_VERSION.split('.').map(Number);
        expect(major).toBe(8);
        expect(minor).toBeGreaterThanOrEqual(13);
    });
});
