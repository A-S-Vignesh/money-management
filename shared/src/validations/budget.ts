import { z } from "zod";

// Client copy of the server's src/validations/budget.ts (the server is the
// source of truth and re-validates everything).

export const budgetPeriods = [
  "Weekly",
  "Monthly",
  "Quarterly",
  "Yearly",
] as const;

export const budgetCategoryNames = [
  "Food",
  "Housing",
  "Transport",
  "Lifestyle",
  "Shopping",
  "Learning",
  "Personal",
  "Salary",
  "Transfer",
  "Other",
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

const optionalDate = z
  .string()
  .refine(isValidDateString, "Please enter a valid date")
  .optional();

export const createBudgetSchema = z.object({
  name: z
    .string()
    .min(2, "Budget name must be at least 2 characters")
    .max(50, "Budget name must be at most 50 characters")
    .trim(),
  category: z.enum(budgetCategoryNames, {
    message: "Please select a valid category",
  }),
  allocated: z
    .number({ message: "Allocated amount must be a number" })
    .positive("Allocated amount must be greater than zero")
    .finite("Allocated amount must be a finite number")
    .max(1e12, "Allocated amount is too large")
    .refine(
      (v) => hasMaxDecimals(v, 2),
      "Allocated amount can have at most 2 decimal places",
    ),
  period: z.enum(budgetPeriods, {
    message: "Please select a valid period",
  }),
  // Optional and advisory: the server derives the window from `period`.
  startDate: optionalDate,
  endDate: optionalDate,
});

export const updateBudgetSchema = createBudgetSchema.partial();

export type BudgetPeriod = (typeof budgetPeriods)[number];
export type CreateBudgetInput = z.infer<typeof createBudgetSchema>;
export type UpdateBudgetInput = z.infer<typeof updateBudgetSchema>;
