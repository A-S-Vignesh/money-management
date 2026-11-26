// FieldError — inline validation message under a form input. Renders
// nothing when there's no message, so forms can drop it in unconditionally.

import { Text } from "react-native";
import { Tokens } from "@/lib/design";

export function FieldError({
  message,
  spacing = 14,
}: {
  message?: string;
  /** Bottom margin, to keep the form rhythm when the error shows. */
  spacing?: number;
}) {
  if (!message) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      style={{
        color: Tokens.rose,
        fontSize: 11.5,
        lineHeight: 16,
        fontWeight: "600",
        marginTop: -4,
        marginBottom: spacing,
      }}
    >
      {message}
    </Text>
  );
}
