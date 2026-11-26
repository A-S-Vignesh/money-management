import { Stack } from "expo-router";

export default function AuthLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}

// Contain render errors to this route (friendly fallback + retry) instead
// of taking down the whole app. See components/ErrorBoundary.tsx.
export { RouteErrorBoundary as ErrorBoundary } from "@/components/ErrorBoundary";
