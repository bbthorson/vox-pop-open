const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

/**
 * Expo config plugin: hide the dev client's floating "Tools" button in E2E builds.
 *
 * The button floats over the top-right corner, where the reply detail's ⋮
 * actions button is, and a Maestro tap meant for ⋮ opened the dev menu instead.
 * Its default comes from the `EXDevMenuShowFloatingActionButton` manifest
 * metadata (expo-dev-menu's `DevMenuPreferences`); the flows' `clearState`
 * wipes any runtime preference, so it has to be set at build time.
 *
 * Gated on EXPO_PUBLIC_E2E, the flag `.github/workflows/mobile-e2e.yml` writes
 * to `.env` before prebuild (Expo loads `.env` for prebuild too). Every other
 * dev build keeps the button. expo-dev-launcher's own `toolsButton` option
 * would do the same thing for everyone, which is not this plugin's call.
 *
 * @type {import('expo/config-plugins').ConfigPlugin}
 */
module.exports = function withE2eDevMenu(config) {
    if (process.env.EXPO_PUBLIC_E2E !== 'true') return config;
    return withAndroidManifest(config, (cfg) => {
        const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
        AndroidConfig.Manifest.addMetaDataItemToMainApplication(
            app,
            'EXDevMenuShowFloatingActionButton',
            'false',
        );
        return cfg;
    });
};
