// src/app/auth.tsx
//
// Deep-link landing route for the OAuth relay. After Google, the backend
// redirects the browser to `<returnTo>?code=<single-use code>`, and one of
// two things happens:
//
//   1. WebBrowser.openAuthSessionAsync intercepts the redirect and the login
//      screen redeems the code itself.
//   2. The in-app browser (Chrome Custom Tabs on Android) hands the link to
//      the OS instead, which opens the app on this route.
//
// Often BOTH happen. Both paths call completeSignIn(code), which
// de-duplicates by code (it's single-use) and only succeeds if this device
// holds the matching PKCE verifier — so a link this device didn't start
// (login-CSRF / an intercepted code) is rejected. Without this route, path
// (2) would show Expo Router's "Unmatched route" and never sign in.

import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { Redirect, useLocalSearchParams } from "expo-router";

import { useAuth } from "@/lib/auth";
import { claimSignInErrorReport, completeSignIn } from "@/lib/oauth";

export default function AuthCallback() {
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const code = typeof params.code === "string" ? params.code : undefined;
  const token = useAuth((s) => s.token);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!code || token) return;
    let cancelled = false;
    completeSignIn(code).catch((err: unknown) => {
      if (cancelled) return;
      setFailed(true);
      if (!claimSignInErrorReport(err)) return; // login screen already showed it
      Alert.alert(
        "Sign-in failed",
        err instanceof Error && err.message ? err.message : "Please try again.",
      );
    });
    return () => {
      cancelled = true;
    };
  }, [code, token]);

  // signIn sets the token synchronously in memory, so this re-renders into
  // the tabs as soon as the exchange succeeds.
  if (token) return <Redirect href="/(tabs)" />;
  // No code (visited /auth directly) or a rejected flow → back to login.
  if (!code || failed) return <Redirect href="/(auth)/login" />;

  return (
    <View
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "#ffffff",
      }}
    >
      <ActivityIndicator />
    </View>
  );
}
