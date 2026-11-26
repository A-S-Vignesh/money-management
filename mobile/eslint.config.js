// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    // Generated / native output — not our source.
    ignores: ["dist/*", "android/*", "ios/*", ".expo/*", "web-build/*", "scripts/*"],
  },
]);
