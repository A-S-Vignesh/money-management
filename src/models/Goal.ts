import mongoose, { Schema, Document, Model } from "mongoose";
import { isDeadlineAcceptable } from "@/validations/goal";

export interface IGoal extends Document {
  userId: mongoose.Types.ObjectId;
  accountId: mongoose.Types.ObjectId;
  name: string;
  target: number;
  category: string;
  priority: "Low" | "Medium" | "High";
  deadline?: Date;
  color: string;
  isCompleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const GoalSchema: Schema<IGoal> = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    accountId: {
      type: Schema.Types.ObjectId,
      ref: "Account",
      required: true,
    },
    name: {
      type: String,
      required: true,
    },
    target: {
      type: Number,
      required: true,
    },
    category: {
      type: String,
      required: true,
    },
    priority: {
      type: String,
      enum: ["Low", "Medium", "High"],
      default: "Medium",
    },
    deadline: {
      type: Date,
      validate: {
        // Only a NEW or CHANGED deadline must not be in the past. The old
        // `value > new Date()` ran on every save(), so any goal past its
        // deadline could never be saved again — which broke goal-completion
        // sync for exactly the goals most likely to be touched.
        validator: function (this: unknown, value?: Date | null) {
          if (!value) return true;
          if (this instanceof mongoose.Document) {
            if (!this.isNew && !this.isModified("deadline")) return true;
            return isDeadlineAcceptable(value);
          }
          // Update validators (`this` is a Query, or undefined): the routes
          // already enforce isDeadlineAcceptable() — and only when the
          // deadline actually changes — so don't second-guess them here.
          return true;
        },
        message: "Deadline cannot be in the past",
      },
    },
    color: {
      type: String,
      default: "#3B82F6",
    },
    isCompleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// Indexes match the real query shapes:
//   • Goal.findOne({ accountId })  — goal-completion sync after EVERY
//     transaction that touches a goal account (lib/recomputeBalance.ts)
//   • { userId } + createdAt sort  — goals list / dashboard / export
//   • { userId, isCompleted, deadline range } — deadline-reminder cron
GoalSchema.index({ accountId: 1 });
GoalSchema.index({ userId: 1, createdAt: -1 });
GoalSchema.index({ userId: 1, isCompleted: 1, deadline: 1 });

// ✅ Strongly typed model
const Goal: Model<IGoal> =
  mongoose.models.Goal || mongoose.model<IGoal>("Goal", GoalSchema);

export default Goal;
