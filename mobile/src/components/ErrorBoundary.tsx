// components/ErrorBoundary.tsx
// Render-error safety nets:
//
//   - <ErrorBoundary>: class boundary around the whole app (root layout).
//   - RouteErrorBoundary: for expo-router's per-route `ErrorBoundary`
//     export, so one broken screen shows a fallback in place while the tab
//     bar, drawer and other screens keep working.
//
// Users see a friendly message with "Try again"; the raw error + stack are
// only rendered in __DEV__ (a stack can include ids or values from the
// screen). Errors go to Sentry (scrubbed — see lib/sentry.ts).

import React from "react";
import {
  Pressable,
  ScrollView,
  Text,
  useColorScheme,
  View,
} from "react-native";

import { reportError } from "@/lib/sentry";

interface FallbackProps {
  error: Error;
  onRetry: () => void;
  /** Full-screen (root) vs in-place (route) presentation. */
  fullScreen?: boolean;
}

export function ErrorFallback({ error, onRetry, fullScreen }: FallbackProps) {
  const dark = useColorScheme() === "dark";
  const fg = dark ? "#f3f4f6" : "#111827";
  const muted = dark ? "#9ca3af" : "#6b7280";
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: dark ? "#0a0b0e" : "#f5f6fa",
        alignItems: "center",
        justifyContent: "center",
        padding: 28,
        paddingTop: fullScreen ? 60 : 28,
      }}
    >
      <Text style={{ color: fg, fontSize: 19, fontWeight: "800", textAlign: "center" }}>
        Something went wrong
      </Text>
      <Text
        style={{
          color: muted,
          fontSize: 13.5,
          lineHeight: 20,
          textAlign: "center",
          marginTop: 8,
          maxWidth: 320,
        }}
      >
        This screen hit an unexpected error. Your data is safe — try again, and
        if it keeps happening, restart the app.
      </Text>
      {/* Flat style object only — NativeWind breaks function-style Pressable styles. */}
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        android_ripple={{ color: "rgba(255,255,255,0.18)" }}
        style={{
          marginTop: 22,
          backgroundColor: "#4f46e5",
          paddingHorizontal: 26,
          paddingVertical: 13,
          borderRadius: 14,
          overflow: "hidden",
        }}
      >
        <Text style={{ color: "#fff", fontWeight: "700", fontSize: 14.5 }}>Try again</Text>
      </Pressable>
      {__DEV__ ? (
        <ScrollView style={{ marginTop: 24, maxHeight: 260, alignSelf: "stretch" }}>
          <Text selectable style={{ color: "#ef4444", fontSize: 12, fontWeight: "700" }}>
            {error.name}: {error.message}
          </Text>
          <Text
            selectable
            style={{ color: muted, fontFamily: "monospace", fontSize: 10.5, marginTop: 6 }}
          >
            {error.stack ?? "(no stack)"}
          </Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    reportError(error, { componentStack: info.componentStack, boundary: "root" });
    if (__DEV__) console.error("[ErrorBoundary]", error);
  }

  private reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <ErrorFallback error={error} onRetry={this.reset} fullScreen />;
  }
}

/** Shape of the props expo-router passes to a route's `ErrorBoundary`. */
interface RouteErrorBoundaryProps {
  error: Error;
  retry: () => Promise<void>;
}

/**
 * Re-export from a route file as `export { RouteErrorBoundary as
 * ErrorBoundary } from "@/components/ErrorBoundary";` — expo-router wraps
 * that route (and children without their own boundary) with it.
 */
export function RouteErrorBoundary({ error, retry }: RouteErrorBoundaryProps) {
  React.useEffect(() => {
    reportError(error, { boundary: "route" });
    if (__DEV__) console.error("[RouteErrorBoundary]", error);
  }, [error]);
  return <ErrorFallback error={error} onRetry={() => void retry()} />;
}
