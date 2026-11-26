module.exports = function (api) {
  api.cache(true);
  return {
    presets: [
      ["babel-preset-expo", { jsxImportSource: "nativewind" }],
      "nativewind/babel",
    ],
    // NOTE: Expo SDK 55 uses react-native-worklets (newer Reanimated 4 stack);
    // no manual plugin entry is required — Reanimated's transform is wired up
    // by babel-preset-expo. Keep this block empty unless you need to add one.
    plugins: [],
    env: {
      // Release bundles (NODE_ENV/BABEL_ENV=production — `expo export`, EAS
      // builds, `eas update`) drop console.* so nothing user-related ends up
      // in device logs (`adb logcat` is readable by anyone with the phone on
      // a cable). console.error stays for genuine crashes; it never carries
      // tokens, URLs or amounts.
      production: {
        plugins: [["transform-remove-console", { exclude: ["error"] }]],
      },
    },
  };
};
