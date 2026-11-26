import { z } from "zod";
import { dateString, moneyAmount } from "./common";

// Goal categories — match the chip set in the Mobile UI mock so the same
// labels round-trip between web and mobile. Order matters: the picker
// renders chips in this order.
export const goalCategories = [
  "Emergency",
  "Travel",
  "House",
  "Vehicle",
  "Gadget",
  "Gift",
  "Education",
  "Other",
] as const;

// Priority levels
export const goalPriorities = ["High", "Medium", "Low"] as const;

// Goal colors. Hex values shared with the mobile AccountSheet's CARD_COLORS
// so the same picker palette works across goals and accounts.
export const goalColors = [
  "#6366f1", // indigo
  "#10b981", // emerald
  "#f43f5e", // rose
  "#f59e0b", // amber
  "#14b8a6", // teal
  "#a855f7", // purple
  "#ec4899", // pink
  "#3b82f6", // blue
] as const;

// Accept any well-formed hex string. We don't restrict to the curated
// palette so older docs with custom colors keep validating.
const hexColor = z
  .string()
  .regex(/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Invalid color");

// Schema for creating a new goal
export const createGoalSchema = z.object({
  name: z
    .string()
    .min(2, "Goal name must be at least 2 characters")
    .max(80, "Goal name must be at most 80 characters")
    .trim(),
  target: moneyAmount("Target amount"),
  category: z.enum(goalCategories, {
    message: "Please select a valid category",
  }),
  priority: z
    .enum(goalPriorities, { message: "Please select a valid priority" })
    .default("Medium"),
  // Format only. "Not in the past" depends on the stored goal (an overdue
  // goal must stay editable), so the routes enforce it via
  // isDeadlineAcceptable() — on create, and on update only when it changes.
  deadline: dateString("Deadline is required"),
  color: hexColor,
});

// Schema for updating a goal (all fields optional)
export const updateGoalSchema = createGoalSchema.partial();

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A deadline is acceptable when it isn't before "today". Date-only strings
 * parse as UTC midnight, so "today" is taken as the start of the current UTC
 * day minus one day — otherwise a user west of UTC picking their own today
 * late in the evening would be told it's in the past.
 */
export function isDeadlineAcceptable(deadline: Date, now = new Date()): boolean {
  const startOfUtcDay = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return deadline.getTime() >= startOfUtcDay - DAY_MS;
}

// TypeScript types
export type CreateGoalInput = z.infer<typeof createGoalSchema>;
export type UpdateGoalInput = z.infer<typeof updateGoalSchema>;
