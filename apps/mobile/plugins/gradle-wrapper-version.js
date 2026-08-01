/**
 * Gradle wrapper version pinning — the pure half.
 *
 * Kept separate from the config plugin so it can be unit-tested: vitest here
 * runs a node environment with no React Native transform, so a module that
 * imports `expo/config-plugins` is testable but a module that touches the
 * Expo mod pipeline is not worth the mocking.
 *
 * ## Why this exists
 *
 * Expo SDK 55's prebuild template emits a **Gradle 9.0.0** wrapper, but
 * `@react-native/gradle-plugin@0.83.x` applies
 * `org.gradle.toolchains.foojay-resolver-convention` **0.5.0**, which
 * references `JvmVendorSpec.IBM_SEMERU` — a field Gradle removed in 9.0. The
 * build dies during settings evaluation with:
 *
 *     Class org.gradle.jvm.toolchain.JvmVendorSpec does not have member field
 *     'org.gradle.jvm.toolchain.JvmVendorSpec IBM_SEMERU'
 *
 * Nothing in this project actually needs Gradle 9: AGP is 8.12.0, whose floor
 * is 8.13. So the fix is to pin the wrapper back rather than patch a
 * transitive plugin — `android/` is gitignored and regenerated, so a manual
 * edit there is lost on the next `prebuild --clean`.
 *
 * Revisit when React Native ships a `@react-native/gradle-plugin` using
 * foojay-resolver 0.8.0+ (the first release that supports Gradle 9); then this
 * plugin can be deleted and the template's version allowed through.
 */

/** The Gradle version the wrapper is pinned to. */
const GRADLE_VERSION = '8.14.3';

/**
 * Rewrite the `distributionUrl` line to the given Gradle version.
 *
 * Preserves the `bin`/`all` distribution flavour rather than assuming `bin` —
 * the template has used both across SDK versions, and silently switching to
 * `bin` would drop the sources an `all` user deliberately asked for.
 *
 * @param {string} contents raw gradle-wrapper.properties
 * @param {string} version  e.g. "8.14.3"
 * @returns {string} the rewritten contents
 */
function setGradleDistribution(contents, version) {
    return contents.replace(
        /gradle-[\d.]+(?:-(?:rc|milestone)-\d+)?-(bin|all)\.zip/,
        `gradle-${version}-$1.zip`,
    );
}

module.exports = { GRADLE_VERSION, setGradleDistribution };
