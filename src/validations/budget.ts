import { z } from "zod";
import { dateString, moneyAmount } from "./common";

// Budget periods
export const budgetPeriods = [
  "Weekly",
  "Monthly",
  "Quarterly",
  "Yearly",
] as const;

// Category names (matching the app's category list)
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

// Schema for creating a new budget
export const createBudgetSchema = z.object({
  name: z
    .string()
    .min(2, "Budget name must be at least 2 characters")
    .max(50, "Budget name must be at most 50 characters")
    .trim(),
  category: z.enum(budgetCategoryNames, {
    message: "Please select a valid category",
  }),
  allocated: moneyAmount("Allocated amount"),
  period: z.enum(budgetPeriods, {
    message: "Please select a valid period",
  }),
  // Accepted (clients send their local window) but NOT trusted: the API
  // derives startDate/endDate from `period` on create and update. Still
  // validated so junk can't reach the server as a "date".
  startDate: dateString().optional(),
  endDate: dateString().optional(),
});

// Schema for updating a budget (all fields optional)
export const updateBudgetSchema = createBudgetSchema.partial();

// TypeScript types
export type CreateBudgetInput = z.infer<typeof createBudgetSchema>;
export type UpdateBudgetInput = z.infer<typeof updateBudgetSchema>;
