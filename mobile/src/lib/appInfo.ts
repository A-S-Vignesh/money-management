// lib/appInfo.ts
// App version for display, read from the build's config so every screen
// shows the same value. app.config.ts takes it from package.json — the one
// place to bump.

import Constants from "expo-constants";

export const APP_VERSION: string = Constants.expoConfig?.version ?? "0.0.0";
