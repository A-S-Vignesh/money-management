import { z } from "zod";

// Client copy of the server's src/validations/goal.ts (the server is the
// source of truth and re-validates everything). Categories, colours and the
// priority default now match the server — this copy previously listed
// categories ("Emergency Fund", "Vacation"…) and Tailwind colour classes the
// API rejects, so validating a form against it could only pass bad input or
// block good input.

// Order matters: the picker renders chips in this order.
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

export const goalPriorities = ["High", "Medium", "Low"] as const;

// Curated picker palette (hex, shared with the mobile AccountSheet). The
// schema accepts any well-formed hex so older goals with custom colours keep
// validating.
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

// ── Money / date rules (mirror src/lib/money.ts + src/validations/common.ts)
// Money: finite, > 0, ≤ 1e12, at most 2 decimal places.

function shiftDecimal(n: number, places: number): number {
  const [mantissa, exp = "0"] = String(n).split("e");
  return Number(`${mantissa}e${Number(exp) + places}`);
}

// ≤ `decimals` places, tolerating binary noise (0.1 + 0.2) but not a real
// extra digit (12.345 fails at 2dp).
function hasMaxDecimals(n: number, decimals: number): boolean {
  if (!Number.isFinite(n)) return false;
  const scaled = shiftDecimal(Math.abs(n), decimals);
  const tolerance = Math.min(1e-3, Math.max(1, scaled) * Number.EPSILON * 8);
  return Math.abs(scaled - Math.round(scaled)) <= tolerance;
}

function isValidDateString(s: string): boolean {
  const t = Date.parse(s);
  if (Number.isNaN(t)) return false;
  const year = new Date(t).getUTCFullYear();
  return year >= 1900 && year <= 2100;
}

const hexColor = z
  .string()
  .regex(/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Please select a color");

export const createGoalSchema = z.object({
  name: z
    .string()
    .min(2, "Goal name must be at least 2 characters")
    .max(80, "Goal name must be at most 80 characters")
    .trim(),
  target: z
    .number({ message: "Target amount must be a number" })
    .positive("Target amount must be greater than zero")
    .finite("Target amount must be a finite number")
    .max(1e12, "Target amount is too large")
    .refine(
      (v) => hasMaxDecimals(v, 2),
      "Target amount can have at most 2 decimal places",
    ),
  category: z.enum(goalCategories, {
    message: "Please select a valid category",
  }),
  priority: z
    .enum(goalPriorities, { message: "Please select a valid priority" })
    .default("Medium"),
  // Format only — the server rejects a NEW/changed deadline in the past.
  deadline: z
    .string()
    .min(1, "Deadline is required")
    .refine(isValidDateString, "Please enter a valid date"),
  color: hexColor,
});

export const updateGoalSchema = createGoalSchema.partial();

export type GoalCategory = (typeof goalCategories)[number];
export type GoalPriority = (typeof goalPriorities)[number];
export type CreateGoalInput = z.infer<typeof createGoalSchema>;
export type UpdateGoalInput = z.infer<typeof updateGoalSchema>;
