const path = require('path');
const { getDefaultConfig } = require('@react-native/metro-config');
const { withMetroConfig } = require('react-native-monorepo-config');

const root = path.resolve(__dirname, '..');

/**
 * Metro configuration
 * https://facebook.github.io/metro/docs/configuration
 *
 * @type {import('metro-config').MetroConfig}
 */
const config = withMetroConfig(getDefaultConfig(__dirname), {
  root,
  dirname: __dirname,
  conditions: ['cuarenta-source'],
});

// Native build output (Gradle/Xcode) is never JS Metro needs. Without
// watchman, Metro's fallback watcher crashes when those folders churn
// during a native build, so keep it out of them entirely.
config.resolver.blockList = [
  ...[config.resolver.blockList].flat().filter(Boolean),
  /[/\\](android|ios)[/\\]build[/\\].*/,
  /[/\\]\.cxx[/\\].*/,
];

module.exports = config;
