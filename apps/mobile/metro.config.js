const { getDefaultConfig } = require('expo/metro-config');
const { withNativewind } = require('nativewind/metro');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Explicitly set projectRoot for monorepo EAS builds
config.projectRoot = projectRoot;

// 1. Watch all files within the monorepo (merge with defaults)
config.watchFolders = [...(config.watchFolders || []), workspaceRoot];

// 2. Let Metro know where to resolve packages and in what order
config.resolver.nodeModulesPaths = [
    path.resolve(projectRoot, 'node_modules'),
    path.resolve(workspaceRoot, 'node_modules'),
];

// 3. Force a single React / React Native instance in the monorepo.
// apps/web pulls its own React copy; without pinning, Metro can resolve a
// second instance through a transitive dep and blow up hooks at runtime.
// extraNodeModules is appended last and doesn't override transitive
// resolution, so we use resolveRequest which intercepts ALL resolution
// including transitive deps.
const forcedModules = {
    'react': require.resolve('react', { paths: [projectRoot] }),
    'react/jsx-runtime': require.resolve('react/jsx-runtime', { paths: [projectRoot] }),
    'react/jsx-dev-runtime': require.resolve('react/jsx-dev-runtime', { paths: [projectRoot] }),
    'react-native': require.resolve('react-native', { paths: [projectRoot] }),
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
    if (forcedModules[moduleName]) {
        return {
            type: 'sourceFile',
            filePath: forcedModules[moduleName],
        };
    }
    return context.resolveRequest(context, moduleName, platform);
};

// 4. NativeWind / react-native-css must wrap LAST, so it sees the fully
// configured object. It reads `config.resolver.resolveRequest` and calls it as
// the parent resolver (react-native-css/dist/commonjs/metro/index.js), so the
// React-pinning hook above survives the wrap rather than being overwritten.
// Wrapping before step 3 would let our assignment clobber NativeWind's.
module.exports = withNativewind(config, {
    // Inlining breaks PlatformColor inside CSS variables.
    inlineVariables: false,
    // We wrap components explicitly in src/tw instead of patching every
    // react-native export with a className prop.
    globalClassNamePolyfill: false,
});
