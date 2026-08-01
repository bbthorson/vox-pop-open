const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');
const { GRADLE_VERSION, setGradleDistribution } = require('./gradle-wrapper-version');

/**
 * Expo config plugin: pin the Gradle wrapper version during prebuild.
 *
 * See `gradle-wrapper-version.js` for why — in short, the SDK 55 template's
 * Gradle 9 wrapper is incompatible with the foojay resolver that
 * `@react-native/gradle-plugin` applies, and nothing here needs Gradle 9.
 *
 * `withDangerousMod` is the right tool despite the name: there is no typed mod
 * for the wrapper properties file, and the alternative — editing
 * `android/` by hand — does not survive `prebuild --clean`, which is exactly
 * the failure this is meant to prevent.
 *
 * @type {import('expo/config-plugins').ConfigPlugin}
 */
module.exports = function withGradleWrapperVersion(config) {
    return withDangerousMod(config, [
        'android',
        (cfg) => {
            const file = path.join(
                cfg.modRequest.platformProjectRoot,
                'gradle',
                'wrapper',
                'gradle-wrapper.properties',
            );

            // Prebuild has already written the template's version by this
            // point; if the file is missing something is wrong upstream and a
            // silent skip would hand us the original confusing Gradle error.
            if (!fs.existsSync(file)) {
                throw new Error(
                    `[with-gradle-wrapper-version] expected ${file} to exist after prebuild`,
                );
            }

            const contents = fs.readFileSync(file, 'utf8');
            fs.writeFileSync(file, setGradleDistribution(contents, GRADLE_VERSION));
            return cfg;
        },
    ]);
};
