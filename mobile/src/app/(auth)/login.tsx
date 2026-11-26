// app/(auth)/login.tsx
// Google sign-in via the backend OAuth relay, bound to this device with PKCE
// (see lib/oauth.ts for the threat model). Flow:
//   1. beginSignIn() makes a code_verifier/challenge pair (verifier kept in
//      SecureStore) and the /start URL with our exact returnTo deep link.
//   2. WebBrowser.openAuthSessionAsync opens it; the backend runs Google and
//      deep-links back to `${returnTo}?code=<single-use, 120 s>`.
//   3. completeSignIn(code) redeems code + verifier at /exchange and stores
//      the token and user from that response.
//
// Android Custom Tabs frequently returns "dismiss" and hands the deep link
// to the OS instead, which lands on the /auth route — that route calls the
// same completeSignIn(), which de-duplicates by code.
//
// Why a relay at all: Google only accepts https:// redirect URIs on Web
// OAuth clients, so the app can't receive Google's redirect directly.

import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { LinearGradient } from "expo-linear-gradient";
import {
  ShieldCheck,
  PieChart as PieChartIcon,
  DollarSign,
} from "lucide-react-native";

import { AUTH_BASE_URL, CONFIG_ERROR_MESSAGE } from "@/lib/config";
import {
  beginSignIn,
  claimSignInErrorReport,
  codeFromReturnUrl,
  completeSignIn,
} from "@/lib/oauth";

WebBrowser.maybeCompleteAuthSession();

export default function LoginScreen() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const handleGoogle = async () => {
    if (!AUTH_BASE_URL) {
      Alert.alert(
        "Setup required",
        __DEV__
          ? "Set EXPO_PUBLIC_AUTH_BASE_URL in mobile/.env (e.g. https://moneynestapp.vercel.app), then restart Metro with `pnpm start --clear`."
          : CONFIG_ERROR_MESSAGE,
      );
      return;
    }

    // Expo Web has no app deep link to bounce back to, so the mobile
    // OAuth relay (which requires one) rejects the returnTo. The Next.js
    // web app at the same backend already handles Google sign-in via
    // NextAuth cookies — hand the browser off to it.
    if (Platform.OS === "web") {
      window.location.href = `${AUTH_BASE_URL}/login`;
      return;
    }

    setBusy(true);
    try {
      const { startUrl, returnUrl } = await beginSignIn();
      const result = await WebBrowser.openAuthSessionAsync(startUrl, returnUrl);

      if (result.type === "cancel" || result.type === "dismiss") {
        // Either the user backed out, or (Android) Custom Tabs handed the
        // redirect to the OS and the /auth route is finishing sign-in.
        return;
      }
      if (result.type !== "success") {
        Alert.alert("Sign-in failed", "The browser closed unexpectedly.");
        return;
      }
      const code = codeFromReturnUrl(result.url);
      if (!code) {
        Alert.alert("Sign-in failed", "Sign-in didn't complete. Please try again.");
        return;
      }
      await completeSignIn(code);
      router.replace("/(tabs)");
    } catch (err) {
      // The /auth route may be awaiting the same redemption — alert once.
      if (!claimSignInErrorReport(err)) return;
      Alert.alert(
        "Sign-in failed",
        err instanceof Error && err.message ? err.message : "Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="flex-1 bg-white dark:bg-gray-950">
      <LinearGradient
        colors={["#4f46e5", "#312e81"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{
          height: "55%",
          paddingHorizontal: 24,
          paddingTop: 80,
          paddingBottom: 40,
          justifyContent: "flex-end",
        }}
      >
        <Text className="text-4xl font-bold text-white leading-tight">
          Take control of your{"\n"}financial future.
        </Text>
        <Text className="text-indigo-100 text-base mt-3">
          Track expenses, set budgets, hit goals — all on your phone.
        </Text>
      </LinearGradient>

      <View className="flex-1 -mt-8 px-6">
        <View className="bg-white dark:bg-gray-900 rounded-3xl p-6 shadow-xl border border-gray-100 dark:border-gray-800">
          <View className="flex-row justify-around mb-6">
            <Feature icon={<ShieldCheck size={18} color="#4f46e5" />} label="Secure" />
            <Feature icon={<PieChartIcon size={18} color="#22c55e" />} label="Smart" />
            <Feature icon={<DollarSign size={18} color="#f59e0b" />} label="Free" />
          </View>

          <Text className="text-xl font-bold text-gray-900 dark:text-gray-100 text-center mb-1">
            Welcome to Money Nest
          </Text>
          <Text className="text-sm text-gray-500 dark:text-gray-400 text-center mb-6">
            Sign in with Google to continue
          </Text>

          <Pressable
            onPress={handleGoogle}
            disabled={busy}
            className="w-full h-12 rounded-2xl bg-gray-900 dark:bg-gray-100 flex-row items-center justify-center active:opacity-80"
          >
            {busy ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <>
                <View className="w-5 h-5 bg-white rounded-full mr-2.5 items-center justify-center">
                  <Text className="text-gray-900 text-[11px] font-bold">G</Text>
                </View>
                <Text className="text-white dark:text-gray-900 font-semibold text-base">
                  Continue with Google
                </Text>
              </>
            )}
          </Pressable>

          <Text className="text-[11px] text-gray-400 dark:text-gray-500 text-center mt-4">
            By continuing you agree to our Terms & Privacy Policy.
          </Text>
        </View>
      </View>
    </View>
  );
}

function Feature({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <View className="items-center">
      <View className="w-10 h-10 rounded-full bg-gray-100 dark:bg-gray-800 items-center justify-center mb-1">
        {icon}
      </View>
      <Text className="text-[11px] font-medium text-gray-700 dark:text-gray-300">
        {label}
      </Text>
    </View>
  );
}
