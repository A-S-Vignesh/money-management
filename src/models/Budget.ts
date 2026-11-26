// models/Budget.ts
import mongoose, { Document, Schema, Model } from "mongoose";

export interface IBudget extends Document {
  userId: mongoose.Types.ObjectId;
  name: string;
  category: string;
  allocated: number;
  period: "Weekly" | "Monthly" | "Quarterly" | "Yearly";
  startDate: Date;
  endDate: Date;
  createdAt: Date;
  updatedAt: Date;
}

const BudgetSchema: Schema<IBudget> = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    name: {
      type: String,
      required: true,
    },
    category: {
      type: String,
      required: true,
    },
    allocated: {
      type: Number,
      required: true,
    },
    period: {
      type: String,
      enum: ["Weekly", "Monthly", "Quarterly", "Yearly"],
      default: "Monthly",
    },
    startDate: {
      type: Date,
      required: true, // calculated from period
    },
    endDate: {
      type: Date,
      required: true, // calculated from period
    },
  },
  {
    timestamps: true,
  }
);

// Indexes match the real query shapes:
//   • { userId, startDate ≤ now, endDate ≥ now } — active budgets in the
//     notifications cron
//   • { userId, category, startDate/endDate } — budget-threshold check after
//     every expense (POST /api/transactions)
//   • { userId } + createdAt sort (+ optional period) — budgets list
BudgetSchema.index({ userId: 1, startDate: 1, endDate: 1 });
BudgetSchema.index({ userId: 1, category: 1, startDate: 1, endDate: 1 });
BudgetSchema.index({ userId: 1, createdAt: -1 });

const Budget: Model<IBudget> =
  mongoose.models.Budget || mongoose.model<IBudget>("Budget", BudgetSchema);

export default Budget;
