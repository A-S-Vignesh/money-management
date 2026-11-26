// allpages/GoalsPage.tsx
"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { formatCurrency } from "@/utils/formatCurrency";
import Link from "next/link";
import {
  Flag,
  Plus,
  Target,
  Trophy,
  TrendingUp,
  Calendar as CalendarIcon,
  DollarSign,
  PieChart,
  Edit,
  Trash2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Loader2,
  AlertCircle,
} from "lucide-react";
import { useGoals } from "@/hooks/goals/useGoals";
import { useAddGoal } from "@/hooks/goals/useAddGoal";
import { useUpdateGoal } from "@/hooks/goals/useUpdateGoal";
import { useDeleteGoal } from "@/hooks/goals/useDeleteGoal";
import { useAccounts } from "@/hooks/accounts/useAccounts";
import IGoal from "@/types/goal";
import {
  createGoalSchema,
  goalCategories,
  goalPriorities,
  goalColors,
  type CreateGoalInput,
} from "@/validations/goal";

// ─── Form Errors ────────────────────────────────────────────────────────
interface FormErrors {
  name?: string[];
  target?: string[];
  category?: string[];
  priority?: string[];
  deadline?: string[];
  color?: string[];
}

// ─── Skeleton Loaders ───────────────────────────────────────────────────
function CardSkeleton() {
  return (
    <div className="bg-white dark:bg-gray-900 p-5 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 animate-pulse">
      <div className="flex items-center mb-4">
        <div className="w-12 h-12 bg-gray-200 dark:bg-gray-700 rounded-lg mr-4" />
        <div className="space-y-2 flex-1">
          <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-20" />
          <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-16" />
        </div>
      </div>
      <div className="h-3 bg-gray-100 dark:bg-gray-800 rounded w-32" />
    </div>
  );
}

function GoalCardSkeleton() {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 p-6 animate-pulse">
      <div className="flex items-center mb-4">
        <div className="w-10 h-10 bg-gray-200 dark:bg-gray-700 rounded-lg mr-3" />
        <div className="h-5 bg-gray-200 dark:bg-gray-700 rounded w-32" />
      </div>
      <div className="h-2.5 bg-gray-200 dark:bg-gray-700 rounded w-full mb-4" />
      <div className="grid grid-cols-2 gap-4">
        <div className="h-4 bg-gray-100 dark:bg-gray-800 rounded w-20" />
        <div className="h-4 bg-gray-100 dark:bg-gray-800 rounded w-24" />
      </div>
    </div>
  );
}

// ─── Helper Functions ───────────────────────────────────────────────────
function calculateProgress(current: number, target: number) {
  if (!target || target <= 0) return 0;
  return Math.min((current / target) * 100, 100);
}

function daysUntilDeadline(deadline: string | Date) {
  const today = new Date();
  const dateObj = new Date(deadline);
  const diffTime = dateObj.getTime() - today.getTime();
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
}

// ─── Main Component ─────────────────────────────────────────────────────
export default function GoalsPage() {
  // ── Pagination & filter state ─────────────────────
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("all");
  const [sortBy, setSortBy] = useState("priority");
  const limit = 10;

  // ── React Query data ──────────────────────────────
  const {
    data: goalsData,
    isLoading: goalsLoading,
    isError: goalsError,
    error: goalsErrorObj,
    refetch: refetchGoals,
  } = useGoals({ page, limit, priority: filter });

  const { data: accountsData } = useAccounts({
    page: 1,
    limit: 100,
    includeGoals: true,
  });

  const goals = goalsData?.data ?? [];
  const pagination = goalsData?.pagination;
  const accounts = accountsData?.data ?? [];

  // ── Mutations ─────────────────────────────────────
  const addMutation = useAddGoal();
  const updateMutation = useUpdateGoal();
  const deleteMutation = useDeleteGoal();

  // ── UI state ──────────────────────────────────────
  const [showForm, setShowForm] = useState(false);
  const [editGoal, setEditGoal] = useState<IGoal | null>(null);
  const [formErrors, setFormErrors] = useState<FormErrors>({});

  // ── Derived data ──────────────────────────────────
  const totalGoalsValue = goals.reduce((sum, g) => sum + g.target, 0);
  const totalSaved = goals.reduce((sum, g) => {
    const account = accounts.find((acc) => acc._id === g.accountId);
    return sum + (account?.balance || 0);
  }, 0);
  const overallProgress =
    totalGoalsValue > 0 ? (totalSaved / totalGoalsValue) * 100 : 0;

  // Sort goals client-side
  const sortedGoals = [...goals].sort((a, b) => {
    if (sortBy === "priority") {
      const order: Record<string, number> = { High: 1, Medium: 2, Low: 3 };
      return (order[a.priority] || 3) - (order[b.priority] || 3);
    } else if (sortBy === "deadline") {
      return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
    } else if (sortBy === "progress") {
      const accA = accounts.find((acc) => acc._id === a.accountId);
      const accB = accounts.find((acc) => acc._id === b.accountId);
      const aProg = calculateProgress(accA?.balance || 0, a.target);
      const bProg = calculateProgress(accB?.balance || 0, b.target);
      return bProg - aProg;
    }
    return 0;
  });

  // ── Handlers ──────────────────────────────────────
  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormErrors({});

    const formData = new FormData(e.currentTarget);
    const raw = {
      name: (formData.get("name")?.toString() || "").trim(),
      target: Number(formData.get("target")) || 0,
      category: formData.get("category")?.toString() || "",
      priority: formData.get("priority")?.toString() || "Medium",
      deadline: formData.get("deadline")?.toString() || "",
      color: formData.get("color")?.toString() || "bg-blue-500",
    };

    // Validate with Zod
    const result = createGoalSchema.safeParse(raw);
    if (!result.success) {
      setFormErrors(result.error.flatten().fieldErrors as FormErrors);
      return;
    }

    try {
      if (editGoal && editGoal._id) {
        await updateMutation.mutateAsync({
          id: editGoal._id,
          data: result.data,
        });
        setEditGoal(null);
      } else {
        await addMutation.mutateAsync(result.data as CreateGoalInput);
      }
      setShowForm(false);
      setFormErrors({});
    } catch {
      // Error handled by mutation's onError
    }
  };

  const handleDelete = async (id: string) => {
    if (confirm("Are you sure you want to delete this goal?")) {
      try {
        await deleteMutation.mutateAsync(id);
      } catch {
        // Error handled by mutation's onError
      }
    }
  };

  const isMutating = addMutation.isPending || updateMutation.isPending;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Financial Goals</h1>
          <p className="text-gray-600 dark:text-gray-400">
            Set, track, and achieve your financial targets
          </p>
        </div>

        <button
          onClick={() => {
            setShowForm(true);
            setEditGoal(null);
            setFormErrors({});
          }}
          className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors"
        >
          <Plus size={16} />
          <span>Create Goal</span>
        </button>
      </div>

      {/* Goals Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-6">
        {goalsLoading ? (
          <>
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </>
        ) : (
          <>
            <div className="bg-white dark:bg-gray-900 p-4 md:p-5 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 flex flex-col justify-between">
              <div className="flex items-center mb-2 md:mb-4">
                <div className="bg-indigo-100 dark:bg-indigo-900/40 p-2 md:p-3 rounded-lg mr-3 md:mr-4">
                  <Target className="text-indigo-600 dark:text-indigo-300" size={18} />
                </div>
                <div>
                  <h3 className="text-gray-500 dark:text-gray-400 text-[11px] md:text-sm font-medium">
                    Active Goals
                  </h3>
                  <p className="text-lg md:text-2xl font-bold leading-tight">
                    {pagination?.total ?? goals.length}
                  </p>
                </div>
              </div>
              <div className="text-[10px] md:text-sm text-gray-600 dark:text-gray-400 truncate">
                Working towards your dreams
              </div>
            </div>

            <div className="bg-white dark:bg-gray-900 p-4 md:p-5 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 flex flex-col justify-between">
              <div className="flex items-center mb-2 md:mb-4">
                <div className="bg-green-100 dark:bg-green-900/40 p-2 md:p-3 rounded-lg mr-3 md:mr-4">
                  <TrendingUp className="text-green-600 dark:text-green-300" size={18} />
                </div>
                <div>
                  <h3 className="text-gray-500 dark:text-gray-400 text-[11px] md:text-sm font-medium">
                    Total Target
                  </h3>
                  <p className="text-lg md:text-2xl font-bold leading-tight truncate max-w-[100px] md:max-w-none">
                    {formatCurrency(totalGoalsValue)}
                  </p>
                </div>
              </div>
              <div className="text-[10px] md:text-sm text-gray-600 dark:text-gray-400 truncate">Across all goals</div>
            </div>

            <div className="bg-white dark:bg-gray-900 p-4 md:p-5 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 flex flex-col justify-between">
              <div className="flex items-center mb-2 md:mb-4">
                <div className="bg-blue-100 dark:bg-blue-900/40 p-2 md:p-3 rounded-lg mr-3 md:mr-4">
                  <CircleDollarSign className="text-blue-600 dark:text-blue-300" size={18} />
                </div>
                <div>
                  <h3 className="text-gray-500 dark:text-gray-400 text-[11px] md:text-sm font-medium">
                    Amount Saved
                  </h3>
                  <p className="text-lg md:text-2xl font-bold text-green-600 dark:text-green-300 leading-tight truncate max-w-[100px] md:max-w-none">
                    {formatCurrency(totalSaved)}
                  </p>
                </div>
              </div>
              <div className="text-[10px] md:text-sm text-green-600 dark:text-green-300 truncate">Keep it up!</div>
            </div>

            <div className="bg-white dark:bg-gray-900 p-4 md:p-5 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 flex flex-col justify-between">
              <div className="flex items-center mb-2 md:mb-4">
                <div className="bg-amber-100 dark:bg-amber-900/40 p-2 md:p-3 rounded-lg mr-3 md:mr-4">
                  <PieChart className="text-amber-600 dark:text-amber-300" size={18} />
                </div>
                <div>
                  <h3 className="text-gray-500 dark:text-gray-400 text-[11px] md:text-sm font-medium">
                    Overall Progress
                  </h3>
                  <p className="text-lg md:text-2xl font-bold leading-tight">
                    {overallProgress.toFixed(1)}%
                  </p>
                </div>
              </div>
              <div className="text-[10px] md:text-sm text-gray-600 dark:text-gray-400 truncate">Towards all goals</div>
            </div>
          </>
        )}
      </div>

      {/* Goals Filters */}
      <div className="bg-white dark:bg-gray-900 p-4 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => {
                setFilter("all");
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-sm ${
                filter === "all"
                  ? "bg-indigo-600 text-white"
                  : "bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
              }`}
            >
              All Goals
            </button>
            <button
              onClick={() => {
                setFilter("High");
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-sm flex items-center ${
                filter === "High"
                  ? "bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200"
                  : "bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
              }`}
            >
              <span className="w-2 h-2 bg-red-500 rounded-full mr-2"></span>
              High Priority
            </button>
            <button
              onClick={() => {
                setFilter("Medium");
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-sm flex items-center ${
                filter === "Medium"
                  ? "bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200"
                  : "bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
              }`}
            >
              <span className="w-2 h-2 bg-amber-500 rounded-full mr-2"></span>
              Medium Priority
            </button>
            <button
              onClick={() => {
                setFilter("Low");
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-sm flex items-center ${
                filter === "Low"
                  ? "bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-200"
                  : "bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
              }`}
            >
              <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
              Low Priority
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-gray-600 dark:text-gray-400 text-sm">Sort by:</span>
            <div className="relative">
              <select
                className="appearance-none pl-3 pr-8 py-1.5 border border-gray-300 dark:border-gray-700 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
              >
                <option value="priority">Priority</option>
                <option value="deadline">Deadline</option>
                <option value="progress">Progress</option>
              </select>
              <ChevronDown
                className="absolute right-2 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 pointer-events-none"
                size={16}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Error State */}
      {goalsError && (
        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 px-6 py-12 text-center">
          <AlertCircle className="mx-auto text-red-400 mb-3" size={40} />
          <p className="text-gray-600 dark:text-gray-400 mb-2">
            {goalsErrorObj?.message || "Failed to load goals"}
          </p>
          <button
            onClick={() => refetchGoals()}
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors"
          >
            Try Again
          </button>
        </div>
      )}

      {/* Loading State */}
      {goalsLoading && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <GoalCardSkeleton />
          <GoalCardSkeleton />
          <GoalCardSkeleton />
          <GoalCardSkeleton />
        </div>
      )}

      {/* Goals List */}
      {!goalsLoading && !goalsError && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6">
          {sortedGoals.length > 0 ? (
            sortedGoals.map((goal) => {
              const daysLeft = daysUntilDeadline(goal.deadline);
              const account = accounts.find(
                (acc) => acc._id === goal.accountId,
              );
              const current = account?.balance || 0;
              const progress = calculateProgress(current, goal.target);
              const isCompleted = progress >= 100;
              const isUrgent = daysLeft < 30 && !isCompleted;

              return (
                <div
                  key={goal._id}
                  className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden"
                >
                  <div className="p-4 md:p-6">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <div className="flex items-center">
                          <div
                            className="w-10 h-10 rounded-lg flex items-center justify-center mr-3"
                            style={{ backgroundColor: goal.color }}
                          >
                            <Flag className="text-white" size={20} />
                          </div>
                          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
                            {goal.name}
                          </h2>
                        </div>
                        <div className="flex items-center mt-2">
                          <span
                            className={`text-xs px-2.5 py-1 rounded-full ${
                              goal.priority === "High"
                                ? "bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200"
                                : goal.priority === "Medium"
                                  ? "bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200"
                                  : "bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-200"
                            }`}
                          >
                            {goal.priority} Priority
                          </span>
                          <span className="ml-2 text-xs px-2.5 py-1 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200">
                            {goal.category}
                          </span>
                        </div>
                      </div>

                      <div className="flex gap-2">
                        <button
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-indigo-600 rounded hover:bg-gray-100 dark:hover:bg-gray-800"
                          onClick={() => {
                            setEditGoal(goal);
                            setShowForm(true);
                            setFormErrors({});
                          }}
                        >
                          <Edit size={18} />
                        </button>
                        <button
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-red-500 rounded hover:bg-gray-100 dark:hover:bg-gray-800"
                          onClick={() => goal._id && handleDelete(goal._id)}
                          disabled={deleteMutation.isPending}
                        >
                          {deleteMutation.isPending ? (
                            <Loader2 size={18} className="animate-spin" />
                          ) : (
                            <Trash2 size={18} />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="mb-4">
                      <div className="flex justify-between text-sm mb-1">
                        <span className="text-gray-600 dark:text-gray-400">
                          Progress: {progress.toFixed(1)}%
                        </span>
                        <span className="font-medium">
                          {formatCurrency(current)} of{" "}
                          {formatCurrency(goal.target)}
                        </span>
                      </div>
                      <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5">
                        <div
                          className={`h-2.5 rounded-full ${
                            progress >= 100
                              ? "bg-green-500"
                              : progress >= 75
                                ? "bg-blue-500"
                                : progress >= 50
                                  ? "bg-amber-500"
                                  : "bg-red-500"
                          }`}
                          style={{ width: `${progress}%` }}
                        ></div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <div className="text-sm text-gray-600 dark:text-gray-400 mb-1">
                          Deadline
                        </div>
                        <div className="flex items-center">
                          <CalendarIcon
                            className="text-gray-500 dark:text-gray-400 mr-2"
                            size={16}
                          />
                          <span
                            className={`${
                              isUrgent
                                ? "text-red-600 dark:text-red-300 font-medium"
                                : "text-gray-800 dark:text-gray-200"
                            }`}
                          >
                            {new Date(goal.deadline).toLocaleDateString(
                              "en-IN",
                              {
                                year: "numeric",
                                month: "short",
                                day: "numeric",
                              },
                            )}
                          </span>
                          {!isCompleted && (
                            <span
                              className={`ml-2 text-xs px-2 py-0.5 rounded-full ${
                                daysLeft < 0
                                  ? "bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200"
                                  : daysLeft < 30
                                    ? "bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200"
                                    : "bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200"
                              }`}
                            >
                              {daysLeft < 0
                                ? Math.abs(daysLeft) + " days overdue"
                                : daysLeft + " days left"}
                            </span>
                          )}
                        </div>
                      </div>

                      <div>
                        <div className="text-sm text-gray-600 dark:text-gray-400 mb-1">
                          Amount Needed
                        </div>
                        <div className="font-medium text-red-600 dark:text-red-300">
                          {formatCurrency(Math.max(goal.target - current, 0))}
                        </div>
                      </div>
                    </div>

                    {!isCompleted && (
                      <div className="mt-6">
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          To add funds, please go to the{" "}
                          <Link
                            href="/dashboard/transactions"
                            className="font-medium text-indigo-600 dark:text-indigo-300 underline"
                          >
                            Transactions
                          </Link>{" "}
                          section.
                        </p>
                      </div>
                    )}

                    {isCompleted && (
                      <div className="mt-6 p-3 bg-green-50 dark:bg-green-950/30 rounded-lg flex items-center">
                        <Trophy className="text-green-600 dark:text-green-300 mr-2" size={20} />
                        <span className="text-green-800 dark:text-green-200 font-medium">
                          Goal achieved! Congratulations!
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="lg:col-span-2 bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 p-8 md:p-12 text-center">
              <div className="flex flex-col items-center justify-center">
                <Target className="text-gray-400 dark:text-gray-500 mx-auto mb-4" size={48} />
                <h3 className="text-xl font-medium text-gray-900 dark:text-gray-100 mb-2">
                  No goals found
                </h3>
                <p className="text-gray-500 dark:text-gray-400 max-w-md mb-6">
                  {filter === "all"
                    ? "You haven't set any financial goals yet."
                    : `No goals found with ${filter} priority.`}
                </p>
                <button
                  onClick={() => {
                    setShowForm(true);
                    setEditGoal(null);
                    setFormErrors({});
                  }}
                  className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg"
                >
                  <Plus size={16} />
                  <span>Create Your First Goal</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Pagination */}
      {pagination && pagination.totalPages > 1 && (
        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 px-6 py-4 flex items-center justify-between">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Showing {(pagination.page - 1) * pagination.limit + 1} to{" "}
            {Math.min(pagination.page * pagination.limit, pagination.total)} of{" "}
            {pagination.total} goals
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={pagination.page <= 1}
              className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={14} />
              Previous
            </button>
            <span className="px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <button
              onClick={() =>
                setPage((p) => Math.min(pagination.totalPages, p + 1))
              }
              disabled={pagination.page >= pagination.totalPages}
              className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              Next
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Completed Goals */}
      <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
        <div className="border-b border-gray-200 dark:border-gray-700 px-4 md:px-6 py-4">
          <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
            Completed Goals
          </h2>
        </div>
        <div className="p-4 md:p-6">
          {goals.filter((g) => {
            const acc = accounts.find((a) => a._id === g.accountId);
            return calculateProgress(acc?.balance || 0, g.target) >= 100;
          }).length > 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6">
              {goals
                .filter((g) => {
                  const acc = accounts.find((a) => a._id === g.accountId);
                  return calculateProgress(acc?.balance || 0, g.target) >= 100;
                })
                .map((goal) => (
                  <div
                    key={goal._id}
                    className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 md:p-5 flex items-center"
                  >
                    <div
                      className="w-10 h-10 md:w-12 md:h-12 rounded-lg flex items-center justify-center mr-3 md:mr-4 shrink-0"
                      style={{ backgroundColor: goal.color }}
                    >
                      <Trophy className="text-white w-5 h-5 md:w-6 md:h-6" />
                    </div>
                    <div>
                      <h3 className="font-medium text-gray-900 dark:text-gray-100">{goal.name}</h3>
                      <p className="text-gray-600 dark:text-gray-400">
                        Completed on {new Date().toLocaleDateString("en-IN")}
                      </p>
                    </div>
                    <div className="ml-auto text-right">
                      <div className="font-bold text-green-600 dark:text-green-300">
                        {formatCurrency(goal.target)}
                      </div>
                      <div className="text-sm text-gray-500 dark:text-gray-400">Achieved!</div>
                    </div>
                  </div>
                ))}
            </div>
          ) : (
            <div className="text-center py-8">
              <div className="bg-gray-100 dark:bg-gray-800 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                <Trophy className="text-gray-400 dark:text-gray-500" size={24} />
              </div>
              <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-1">
                No completed goals yet
              </h3>
              <p className="text-gray-500 dark:text-gray-400">
                Start working on your goals to see them here when completed
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Tips Section */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
        <div className="bg-blue-50 dark:bg-blue-950/30 p-4 md:p-5 rounded-xl border border-blue-100 dark:border-blue-900/50">
          <div className="flex items-start mb-3">
            <div className="bg-blue-100 dark:bg-blue-900/40 p-2 rounded-lg mr-3">
              <Target className="text-blue-600 dark:text-blue-300" size={20} />
            </div>
            <h3 className="font-medium text-blue-800 dark:text-blue-200">Goal Setting Tip #1</h3>
          </div>
          <p className="text-blue-700 dark:text-blue-300">
            Make your goals SMART: Specific, Measurable, Achievable, Relevant,
            and Time-bound.
          </p>
        </div>

        <div className="bg-green-50 dark:bg-green-950/30 p-4 md:p-5 rounded-xl border border-green-100 dark:border-green-900/50">
          <div className="flex items-start mb-3">
            <div className="bg-green-100 dark:bg-green-900/40 p-2 rounded-lg mr-3">
              <TrendingUp className="text-green-600 dark:text-green-300" size={20} />
            </div>
            <h3 className="font-medium text-green-800 dark:text-green-200">Goal Setting Tip #2</h3>
          </div>
          <p className="text-green-700 dark:text-green-300">
            Prioritize your goals and focus on 1-3 at a time to avoid feeling
            overwhelmed.
          </p>
        </div>

        <div className="bg-purple-50 dark:bg-purple-950/30 p-4 md:p-5 rounded-xl border border-purple-100">
          <div className="flex items-start mb-3">
            <div className="bg-purple-100 dark:bg-purple-900/40 p-2 rounded-lg mr-3">
              <DollarSign className="text-purple-600 dark:text-purple-300" size={20} />
            </div>
            <h3 className="font-medium text-purple-800 dark:text-purple-200">Goal Setting Tip #3</h3>
          </div>
          <p className="text-purple-700 dark:text-purple-300">
            Automate your savings by setting up recurring transfers to your goal
            accounts.
          </p>
        </div>
      </div>

      {/* ─── Create/Edit Goal Modal ──────────────────────── */}
      {showForm && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end md:items-center justify-center z-[200] md:p-4">
          <div className="bg-white dark:bg-gray-900 rounded-t-[2rem] md:rounded-2xl w-full max-w-md shadow-2xl animate-slide-up md:animate-none flex flex-col max-h-[90vh]">
            <div className="w-12 h-1.5 bg-gray-300 dark:bg-gray-600 rounded-full mx-auto mt-4 mb-2 md:hidden"></div>
            
            <div className="flex justify-between items-center px-6 pt-2 md:pt-6 pb-4 border-b border-gray-100 dark:border-gray-800">
              <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
                {editGoal ? "Edit Goal" : "Create Goal"}
              </h2>
              <button
                onClick={() => {
                  setShowForm(false);
                  setEditGoal(null);
                  setFormErrors({});
                }}
                className="p-2 text-gray-400 dark:text-gray-500 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="overflow-y-auto pb-safe custom-scrollbar">
              <form onSubmit={handleSubmit} className="space-y-5 p-6">
                {/* Goal Name */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    Goal Name <span className="text-red-500 dark:text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    name="name"
                    defaultValue={editGoal?.name || ""}
                    className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-colors ${
                      formErrors.name
                        ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                        : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    }`}
                    placeholder="e.g. Emergency Fund, Vacation"
                  />
                  {formErrors.name && (
                    <p className="mt-1.5 text-xs text-red-600 dark:text-red-300">
                      {formErrors.name[0]}
                    </p>
                  )}
                </div>

                {/* Target Amount */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    Target Amount (₹) <span className="text-red-500 dark:text-red-400">*</span>
                  </label>
                  <input
                    type="number"
                    name="target"
                    defaultValue={editGoal?.target || ""}
                    className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-colors ${
                      formErrors.target
                        ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                        : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    }`}
                    placeholder="0"
                    min="0"
                  />
                  {formErrors.target && (
                    <p className="mt-1.5 text-xs text-red-600 dark:text-red-300">
                      {formErrors.target[0]}
                    </p>
                  )}
                </div>

                  <div className="grid grid-cols-2 gap-4">
                    {/* Category */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                        Category <span className="text-red-500 dark:text-red-400">*</span>
                      </label>
                      <select
                        name="category"
                        defaultValue={editGoal?.category || ""}
                        className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 transition-colors ${
                          formErrors.category
                            ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                            : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                        }`}
                      >
                        <option value="">Select category</option>
                        {goalCategories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                      {formErrors.category && (
                        <p className="mt-1.5 text-xs text-red-600 dark:text-red-300">
                          {formErrors.category[0]}
                        </p>
                      )}
                    </div>

                    {/* Priority */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                        Priority <span className="text-red-500 dark:text-red-400">*</span>
                      </label>
                      <select
                        name="priority"
                        defaultValue={editGoal?.priority || "Medium"}
                        className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 transition-colors ${
                          formErrors.priority
                            ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                            : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                        }`}
                      >
                        {goalPriorities.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                      {formErrors.priority && (
                        <p className="mt-1.5 text-xs text-red-600 dark:text-red-300">
                          {formErrors.priority[0]}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Deadline */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                      Deadline <span className="text-red-500 dark:text-red-400">*</span>
                    </label>
                    <input
                      type="date"
                      name="deadline"
                      defaultValue={
                        editGoal?.deadline
                          ? new Date(editGoal.deadline)
                              .toISOString()
                              .split("T")[0]
                          : ""
                      }
                      className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-colors ${
                        formErrors.deadline
                          ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                          : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                      }`}
                    />
                    {formErrors.deadline && (
                      <p className="mt-1.5 text-xs text-red-600 dark:text-red-300">
                        {formErrors.deadline[0]}
                      </p>
                    )}
                  </div>

                  {/* Color */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                      Color <span className="text-red-500 dark:text-red-400">*</span>
                    </label>
                    <select
                      name="color"
                      defaultValue={editGoal?.color || "bg-blue-500"}
                      className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-colors ${
                        formErrors.color
                          ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                          : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                      }`}
                    >
                      {goalColors.map((c) => (
                        <option key={c} value={c}>
                          {c
                            .replace("bg-", "")
                            .replace("-500", "")
                            .charAt(0)
                            .toUpperCase() +
                            c.replace("bg-", "").replace("-500", "").slice(1)}
                        </option>
                      ))}
                    </select>
                    {formErrors.color && (
                      <p className="mt-1.5 text-xs text-red-600 dark:text-red-300">
                        {formErrors.color[0]}
                      </p>
                    )}
                  </div>

                <div className="flex gap-3 pt-6 mt-6 border-t border-gray-100 dark:border-gray-800">
                  <button
                    type="button"
                    onClick={() => {
                      setShowForm(false);
                      setEditGoal(null);
                      setFormErrors({});
                    }}
                    className="flex-1 px-4 py-3 md:py-2.5 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800 font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isMutating}
                    className="flex-1 px-4 py-3 md:py-2.5 bg-indigo-600 text-white text-sm rounded-xl font-medium hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    {isMutating && (
                      <Loader2 size={16} className="animate-spin" />
                    )}
                    {editGoal ? "Update" : "Create"} Goal
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
