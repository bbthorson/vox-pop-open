const path = require('path');

module.exports = function (api) {
    api.cache(true);

    // Ensure babel-preset-expo can find expo-router in this workspace.
    // In monorepos, expo-router lives in apps/mobile/node_modules while
    // babel-preset-expo is hoisted to root node_modules, so hasModule()
    // fails. Adding the local node_modules to NODE_PATH fixes resolution.
    const localModules = path.resolve(__dirname, 'node_modules');
    if (!process.env.NODE_PATH?.includes(localModules)) {
        process.env.NODE_PATH = process.env.NODE_PATH
            ? `${process.env.NODE_PATH}:${localModules}`
            : localModules;
        require('module').Module._initPaths();
    }

    return {
        presets: ['babel-preset-expo'],
    };
};
