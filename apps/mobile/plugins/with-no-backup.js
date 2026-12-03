const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Disable Android Auto Backup so local SQLite caches and AsyncStorage session
 * blobs are never exported to Google Drive or extracted via `adb backup`.
 */
module.exports = function withNoBackup(config) {
    return withAndroidManifest(config, (mod) => {
        const app = mod.modResults.manifest.application?.[0];
        if (app && app.$) {
            app.$['android:allowBackup'] = 'false';
        }
        return mod;
    });
};
