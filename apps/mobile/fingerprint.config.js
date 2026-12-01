/** @type {import('expo/fingerprint').Config} */
// Build numbers must not change the runtime version: iOS and Android are bumped
// together, and OTA updates should keep reaching both store builds.
module.exports = {
  sourceSkips: ['ExpoConfigVersions', 'PackageJsonAndroidAndIosScriptsIfNotContainRun'],
};
