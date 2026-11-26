"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import Image from "next/image";
import { useState, useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { signOutSecurely } from "@/hooks/signOutSecurely";
import { useToastStore } from "@/store/useToastStore";
import { useProfileStore } from "@/store/useProfileStore";
import { useAccountStore } from "@/store/useAccountStore";
import { useBudgetStore } from "@/store/useBudgetStore";
import { useGoalStore } from "@/store/useGoalStore";
import Toast from "@/components/Toast";
import { useAddTransaction } from "@/hooks/transactions/useAddTransaction";
import { useNotifications } from "@/hooks/notifications/useNotifications";
import { useMarkAsRead } from "@/hooks/notifications/useMarkAsRead";
import { useMarkAllAsRead } from "@/hooks/notifications/useMarkAllAsRead";
import { useAccounts } from "@/hooks/accounts/useAccounts";
import {
  createTransactionSchema,
  categoryNames,
  type CreateTransactionInput,
} from "@/validations/transaction";
import {
  Home,
  CreditCard,
  List,
  PieChart,
  Bell,
  User,
  BarChart2,
  DollarSign,
  TrendingUp,
  Plus,
  LogOut,
  Menu,
  Settings,
  X,
  ChevronsLeft,
  ChevronsRight,
  Mail,
  MessageSquare,
  Loader2,
  ArrowDownCircle,
  ArrowUpCircle,
  ArrowLeftRight,
} from "lucide-react";
import MobileBottomNav from "@/components/Mobilebottomnav";
import MobileSelect from "@/components/MobileSelect";

const menuItems = [
  { href: "/dashboard", label: "Dashboard", icon: <Home size={18} /> },
  {
    href: "/dashboard/balance",
    label: "Balance",
    icon: <CreditCard size={18} />,
  },
  {
    href: "/dashboard/transactions",
    label: "Transactions",
    icon: <List size={18} />,
  },
  {
    href: "/dashboard/budgets",
    label: "Budgets",
    icon: <PieChart size={18} />,
  },
  {
    href: "/dashboard/investments",
    label: "Investments",
    icon: <TrendingUp size={18} />,
  },
  {
    href: "/dashboard/reports",
    label: "Reports",
    icon: <BarChart2 size={18} />,
  },
  { href: "/dashboard/goals", label: "Goals", icon: <DollarSign size={18} /> },
];

const secondaryItems = [
  { href: "/dashboard/profile", label: "Profile", icon: <User size={18} /> },
  {
    href: "/dashboard/settings",
    label: "Settings",
    icon: <Settings size={18} />,
  },
];

// ─── Form Errors type ────────────────────────────────────────────────────
interface QuickAddErrors {
  type?: string[];
  description?: string[];
  amount?: string[];
  date?: string[];
  category?: string[];
  fromAccountId?: string[];
  toAccountId?: string[];
}

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { data: session } = useSession();

  const { toasts, removeToast } = useToastStore();
  // const { fetchAccounts } = useAccountStore();
  // const { fetchProfile } = useProfileStore();
  // const { fetchBudgets } = useBudgetStore();
  // const { fetchGoals } = useGoalStore();

  // React Query hooks for quick-add modal
  const addTransaction = useAddTransaction();
  const { data: accountsData } = useAccounts({
    page: 1,
    limit: 100,
    includeGoals: true,
  });

  // Notification hooks for bell dropdown
  const { data: notifData } = useNotifications({ page: 1, limit: 5 });
  const unreadCount = notifData?.unreadCount ?? 0;
  
  const markAsRead = useMarkAsRead();
  const markAllAsRead = useMarkAllAsRead();
  const recentNotifications = notifData?.data ?? [];
  const accounts = accountsData?.data ?? [];

  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickType, setQuickType] = useState<"income" | "expense" | "transfer">(
    "expense",
  );
  const [quickErrors, setQuickErrors] = useState<QuickAddErrors>({});
  // Controlled state for the 3 selects so we can use <MobileSelect> (which
  // doesn't participate in <form> FormData like a native <select> does)
  const [quickCategory, setQuickCategory] = useState("");
  const [quickFromAccountId, setQuickFromAccountId] = useState("");
  const [quickToAccountId, setQuickToAccountId] = useState("");
  const notifRef = useRef<HTMLDivElement | null>(null);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  const userName = session?.user?.name || "Unknown User";
  const userEmail = session?.user?.email || "No email";
  const userImage = session?.user?.image || "/images/avathar/default.png";

  // Handle click outside to close dropdowns
  useEffect(() => {
    const checkIfMobile = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (!mobile) setSidebarOpen(false);
    };

    const handleClickOutside = (event: MouseEvent) => {
      if (
        notifRef.current &&
        !notifRef.current.contains(event.target as Node)
      ) {
        setIsNotifOpen(false);
      }
      if (
        userMenuRef.current &&
        !userMenuRef.current.contains(event.target as Node)
      ) {
        setIsUserMenuOpen(false);
      }
    };

    checkIfMobile();
    window.addEventListener("resize", checkIfMobile);
    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      window.removeEventListener("resize", checkIfMobile);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  // useEffect(() => {
  //   fetchAccounts();
  //   fetchProfile();
  //   fetchBudgets();
  //   fetchGoals();
  // }, []);

  // ── Quick-add handler ──────────────────────────────────────────────────
  const handleQuickAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setQuickErrors({});

    const fd = new FormData(e.currentTarget);
    const raw = {
      type: quickType,
      description: (fd.get("description")?.toString() || "").trim(),
      amount: Number(fd.get("amount")) || 0,
      date: fd.get("date")?.toString() || "",
      category: quickType === "transfer" ? "Transfer" : quickCategory,
      fromAccountId: quickFromAccountId || undefined,
      toAccountId: quickToAccountId || undefined,
    };

    const result = createTransactionSchema.safeParse(raw);
    if (!result.success) {
      setQuickErrors(result.error.flatten().fieldErrors as QuickAddErrors);
      return;
    }

    try {
      await addTransaction.mutateAsync(result.data as CreateTransactionInput);
      setShowQuickAdd(false);
      setQuickErrors({});
      setQuickCategory("");
      setQuickFromAccountId("");
      setQuickToAccountId("");
      (e.target as HTMLFormElement).reset();
    } catch {
      // handled by mutation onError
    }
  };

  const toggleSidebar = () => setSidebarOpen(!sidebarOpen);
  const closeSidebar = () => setSidebarOpen(false);
  const toggleCollapse = () => setCollapsed(!collapsed);
  const toggleNotif = () => setIsNotifOpen(!isNotifOpen);
  const toggleUserMenu = () => setIsUserMenuOpen(!isUserMenuOpen);

  return (
    <div className="flex bg-gray-50 dark:bg-gray-950 h-[100dvh] w-full overflow-hidden">
      {/* Mobile Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black bg-opacity-50 md:hidden"
          onClick={closeSidebar}
        ></div>
      )}

      {/* Sidebar (Hidden on mobile) */}
      <aside
        className={`hidden md:flex z-50 top-0 h-full left-0 overflow-y-auto bg-gradient-to-b from-gray-900 to-gray-800 text-white flex-col transition-all duration-300 ease-in-out ${
          collapsed ? "w-20" : "w-64"
        }`}
      >
        {/* Sidebar Header */}
        <div className="p-4 border-b border-gray-700 flex items-center justify-between">
          <div className="flex items-center">
            {collapsed ? (
              <div className=" w-10 h-10 rounded-lg flex items-center justify-center">
                <Image
                  src={"/images/logo/mainlogo2.png"}
                  alt="Money Nest Logo"
                  width={669}
                  height={669}
                  className="w-12 h-12"
                />
              </div>
            ) : (
              <Image
                src={"/images/logo/mainlogo.png"}
                alt="Money Nest Logo"
                width={1500}
                height={500}
                className="w-40 h-12"
              />
            )}
          </div>
          <div className="flex gap-2 items-center">
            <button
              className="text-gray-300 hover:text-white"
              onClick={toggleCollapse}
            >
              {collapsed ? (
                <ChevronsRight size={20} />
              ) : (
                <ChevronsLeft size={20} />
              )}
            </button>
          </div>
        </div>

        {/* Add Transaction Button */}
        <div className="my-4 px-4">
          <button
            onClick={() => {
              setShowQuickAdd(true);
              setQuickErrors({});
              setQuickType("expense");
            }}
            className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-lg transition-all ${
              collapsed
                ? "bg-indigo-600 hover:bg-indigo-700 justify-center px-0"
                : "bg-indigo-600 hover:bg-indigo-700 px-4"
            }`}
          >
            <Plus size={16} />
            {!collapsed && <span>Add Transaction</span>}
          </button>
        </div>

        {/* Main Menu */}
        <nav className="flex-1 py-4 px-2 overflow-y-auto">
          <ul className="space-y-1">
            {menuItems.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={closeSidebar}
                  className={`flex items-center py-3 px-4 text-sm rounded-lg mx-2 transition-colors ${
                    pathname === item.href
                      ? "bg-indigo-600 text-white shadow-md"
                      : "text-gray-300 hover:bg-gray-750"
                  }`}
                >
                  <span className="mr-3">{item.icon}</span>
                  {!collapsed && item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {/* Secondary Navigation */}
        <div className="py-4 px-2 border-t border-gray-700">
          <ul className="space-y-1">
            {secondaryItems.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={closeSidebar}
                  className={`flex items-center py-3 px-4 text-sm rounded-lg mx-2 transition-colors ${
                    pathname === item.href
                      ? "bg-indigo-600 text-white"
                      : "text-gray-300 hover:bg-gray-750"
                  }`}
                >
                  <span className="mr-3">{item.icon}</span>
                  {!collapsed && item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        {/* User Info */}
        {!collapsed && (
          <div className="p-4 border-t border-gray-700">
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <div className="relative">
                  <Image
                    src={userImage}
                    alt={userName}
                    width={40}
                    height={40}
                    className="w-10 h-10 bg-gray-200 dark:bg-gray-700 border-2 border-dashed rounded-xl"
                  />
                  <div className="absolute bottom-0 right-0 w-3 h-3 bg-green-500 rounded-full border-2 border-gray-800"></div>
                </div>
                <div className="ml-3">
                  <p className="text-sm font-medium">{userName}</p>
                  <p className="text-xs text-gray-400 dark:text-gray-500">{userEmail}</p>
                </div>
              </div>
              <div className="flex gap-2">
                {/* <button className="text-gray-400 dark:text-gray-500 hover:text-white p-1 rounded hover:bg-gray-700">
                  <HelpCircle size={18} />
                </button> */}
                <button
                  onClick={() => signOutSecurely()}
                  className="text-gray-400 dark:text-gray-500 cursor-pointer hover:text-white p-1 rounded hover:bg-gray-700"
                >
                  <LogOut size={18} />
                </button>
              </div>
            </div>
          </div>
        )}
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col overflow-hidden">
        {/* Top Bar — Desktop: full bar | Mobile: compact app-style header */}
        <header
          className="relative bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between safe-area-top pt-[max(env(safe-area-inset-top),12px)] pb-3 px-4 md:pt-[max(env(safe-area-inset-top),16px)] md:pb-4 md:px-6"
        >
          {/* Mobile: Logo left */}
          <div className="flex items-center gap-3">
            <div className="md:hidden">
              <Image
                src="/images/logo/mainlogo2.png"
                alt="Money Nest"
                width={40}
                height={40}
                className="w-8 h-8"
              />
            </div>
            {/* Desktop: page title + subtitle */}
            <div className="hidden md:block">
              <h1 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                {menuItems.find((item) => item.href === pathname)?.label ||
                  secondaryItems.find((item) => item.href === pathname)
                    ?.label ||
                  "Dashboard"}
              </h1>
              <p className="text-sm text-gray-600 dark:text-gray-400">Your financial overview</p>
            </div>
          </div>

          {/* Mobile: Centered page title */}
          <div className="absolute left-1/2 -translate-x-1/2 md:hidden">
            <h1 className="text-base font-semibold text-gray-900 dark:text-gray-100 tracking-tight">
              {menuItems.find((item) => item.href === pathname)?.label ||
                secondaryItems.find((item) => item.href === pathname)?.label ||
                "Dashboard"}
            </h1>
          </div>

          <div className="flex items-center gap-2 md:gap-4">
            {/* Notification Dropdown — 44px touch target */}
            <div className="relative" ref={notifRef}>
              <button
                className="relative flex items-center justify-center w-11 h-11 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 active:bg-gray-200 active:scale-95 rounded-full transition-all"
                onClick={toggleNotif}
              >
                <Bell size={20} />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-[10px] font-bold min-w-[18px] h-[18px] flex items-center justify-center rounded-full px-1">
                    {unreadCount > 99 ? "99+" : unreadCount}
                  </span>
                )}
              </button>

              {/* Notification Dropdown Menu */}
              {isNotifOpen && (
                <div className="fixed inset-x-4 top-20 sm:absolute sm:inset-auto sm:right-0 sm:top-10 sm:mt-2 w-auto sm:w-96 bg-white dark:bg-gray-900 rounded-xl sm:rounded-2xl shadow-xl overflow-hidden z-[100] border border-gray-200 dark:border-gray-700">
                  <div className="p-4 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                    <div>
                      <h3 className="font-semibold text-gray-900 dark:text-gray-100">
                        Notifications
                      </h3>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                        {unreadCount > 0
                          ? `${unreadCount} unread`
                          : "All caught up!"}
                      </p>
                    </div>
                    {unreadCount > 0 && (
                      <button
                        className="text-xs text-indigo-600 dark:text-indigo-300 hover:text-indigo-800 font-medium"
                        onClick={() => markAllAsRead.mutate()}
                      >
                        Mark all as read
                      </button>
                    )}
                  </div>

                  <div className="max-h-80 overflow-y-auto">
                    {recentNotifications.length === 0 ? (
                      <div className="py-10 text-center">
                        <div className="w-12 h-12 mx-auto bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center mb-3">
                          <Bell size={20} className="text-gray-400 dark:text-gray-500" />
                        </div>
                        <p className="text-sm text-gray-500 dark:text-gray-400">
                          No notifications yet
                        </p>
                      </div>
                    ) : (
                      recentNotifications.map(
                        (n: {
                          _id: string;
                          type: string;
                          title: string;
                          message: string;
                          isRead: boolean;
                          createdAt: string;
                        }) => (
                          <div
                            key={n._id}
                            className={`px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer border-b border-gray-50 dark:border-gray-800 last:border-0 transition-colors ${
                              !n.isRead ? "bg-indigo-50/50 dark:bg-indigo-950/30" : ""
                            }`}
                            onClick={() => {
                              if (!n.isRead) markAsRead.mutate(n._id);
                            }}
                          >
                            <div className="flex gap-3">
                              <div
                                className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${
                                  n.type === "budget"
                                    ? "bg-orange-100 dark:bg-orange-900/40"
                                    : n.type === "goal"
                                      ? "bg-green-100 dark:bg-green-900/40"
                                      : n.type === "transaction"
                                        ? "bg-blue-100 dark:bg-blue-900/40"
                                        : "bg-gray-100 dark:bg-gray-800"
                                }`}
                              >
                                {n.type === "budget" ? (
                                  <PieChart
                                    size={14}
                                    className="text-orange-600 dark:text-orange-300"
                                  />
                                ) : n.type === "goal" ? (
                                  <DollarSign
                                    size={14}
                                    className="text-green-600 dark:text-green-300"
                                  />
                                ) : n.type === "transaction" ? (
                                  <CreditCard
                                    size={14}
                                    className="text-blue-600 dark:text-blue-300"
                                  />
                                ) : (
                                  <Bell size={14} className="text-gray-600 dark:text-gray-400" />
                                )}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <p
                                    className={`text-sm truncate ${!n.isRead ? "font-semibold text-gray-900 dark:text-gray-100" : "font-medium text-gray-700 dark:text-gray-300"}`}
                                  >
                                    {n.title}
                                  </p>
                                  {!n.isRead && (
                                    <span className="w-2 h-2 rounded-full bg-indigo-500 flex-shrink-0" />
                                  )}
                                </div>
                                <p className="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5">
                                  {n.message}
                                </p>
                                <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
                                  {(() => {
                                    const diff =
                                      Date.now() -
                                      new Date(n.createdAt).getTime();
                                    const mins = Math.floor(diff / 60000);
                                    if (mins < 1) return "Just now";
                                    if (mins < 60) return `${mins}m ago`;
                                    const hrs = Math.floor(mins / 60);
                                    if (hrs < 24) return `${hrs}h ago`;
                                    const days = Math.floor(hrs / 24);
                                    return `${days}d ago`;
                                  })()}
                                </p>
                              </div>
                            </div>
                          </div>
                        ),
                      )
                    )}
                  </div>

                  <div className="p-3 text-center border-t border-gray-100 dark:border-gray-800">
                    <Link
                      href="/dashboard/notifications"
                      className="text-sm font-medium text-indigo-600 dark:text-indigo-300 hover:text-indigo-800"
                      onClick={() => setIsNotifOpen(false)}
                    >
                      View all notifications
                    </Link>
                  </div>
                </div>
              )}
            </div>

            <div className="w-px h-6 bg-gray-200 dark:bg-gray-700"></div>

            {/* User Profile Dropdown */}
            <div className="relative" ref={userMenuRef}>
              <button
                className="flex items-center focus:outline-none"
                onClick={toggleUserMenu}
              >
                <Image
                  src={userImage || "/images/user/avatar-1.png"}
                  alt={userName}
                  width={40}
                  height={40}
                  className="w-10 h-10 rounded-full border-2 border-gray-300 dark:border-gray-700 mr-2"
                />
                <span className="text-sm font-medium hidden sm:block">
                  {userName}
                </span>
              </button>

              {/* User Dropdown Menu */}
              {isUserMenuOpen && (
                <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-gray-900 rounded-md shadow-lg z-50 border border-gray-200 dark:border-gray-700">
                  <div className="p-4 border-b border-gray-100 dark:border-gray-800">
                    <div className="flex items-center">
                      <Image
                        src={userImage}
                        alt={userName}
                        width={40}
                        height={40}
                        className="w-10 h-10 rounded-full border-2 border-gray-300 dark:border-gray-700 mr-2"
                      />
                      <div>
                        <p className="font-medium text-gray-900 dark:text-gray-100">{userName}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">{userEmail}</p>
                      </div>
                    </div>
                  </div>
                  <div className="py-1">
                    <Link
                      href="/dashboard/profile"
                      className="block px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100"
                      onClick={() => setIsUserMenuOpen(false)}
                    >
                      Your Profile
                    </Link>
                    {/* <Link
                      href="/dashboard/settings"
                      className="block px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100"
                      onClick={() => setIsUserMenuOpen(false)}
                    >
                      Settings
                    </Link> */}
                    {/* <Link
                      href="/dashboard/billing"
                      className="block px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100"
                      onClick={() => setIsUserMenuOpen(false)}
                    >
                      Billing
                    </Link> */}
                  </div>
                  <div className="py-1 border-t border-gray-100 dark:border-gray-800">
                    <button
                      onClick={() => signOutSecurely()}
                      className="w-full cursor-pointer text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100 flex items-center"
                    >
                      <LogOut size={16} className="mr-2" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <div
          className="flex-1 overflow-y-auto no-scrollbar p-4 sm:p-6 bg-gray-50 dark:bg-gray-950 page-transition pb-[calc(6rem+env(safe-area-inset-bottom,0px))] md:pb-6"
        >
          {children}
        </div>
        <footer className="hidden md:block bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 py-4 px-6 text-center text-sm text-gray-600 dark:text-gray-400">
          &copy; {new Date().getFullYear()} Money Manager. All rights reserved.
        </footer>
      </main>

      {/* ─── Mobile Bottom Navigation ──────────────────────── */}
      {/* <div className="md:hidden fixed bottom-0 left-0 right-0 z-40 safe-bottom-nav">
        <div className="relative" style={{ height: "64px" }}>
          <svg
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              width: "100%",
              height: "110px",
            }}
            viewBox="0 0 375 80"
            preserveAspectRatio="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="M0,38
           L148,38
           Q158,38 163,30
           Q172,24 187.5,24
           Q203,24 212,30
           Q217,38 227,38
           L375,38
           L375,80 L0,80 Z"
              fill="white"
            />
            <path
              d="M0,38
           L148,38
           Q158,38 163,30
           Q172,24 187.5,24
           Q203,24 212,30
           Q217,38 227,38
           L375,38"
              fill="none"
              stroke="#e5e7eb"
              strokeWidth="1"
            />
          </svg>
          <div
            className="relative z-10 flex justify-around items-end w-full px-2"
            style={{ height: "64px", paddingBottom: "8px" }}
          >
            <Link
              href="/dashboard"
              className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] w-16 active:scale-90 transition-transform ${
                pathname === "/dashboard" ? "text-indigo-600 dark:text-indigo-300" : "text-gray-400 dark:text-gray-500"
              }`}
            >
              <Home size={20} />
              <span className="text-[10px] mt-1 font-medium">Home</span>
            </Link>

            <Link
              href="/dashboard/transactions"
              className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] w-16 active:scale-90 transition-transform ${
                pathname === "/dashboard/transactions" ? "text-indigo-600 dark:text-indigo-300" : "text-gray-400 dark:text-gray-500"
              }`}
            >
              <List size={20} />
              <span className="text-[10px] mt-1 font-medium">History</span>
            </Link>

            
            <div
              className="flex flex-col items-center w-16"
              style={{ marginBottom: "14px" }}
            >
              <button
                onClick={() => {
                  setShowQuickAdd(true);
                  setQuickErrors({});
                  setQuickType("expense");
                }}
                className="w-12 h-12 bg-indigo-600 text-white rounded-full flex items-center justify-center shadow-lg hover:bg-indigo-700 active:scale-90 transition-all"
              >
                <Plus size={24} />
              </button>
            </div>

            <Link
              href="/dashboard/budgets"
              className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] w-16 active:scale-90 transition-transform ${
                pathname === "/dashboard/budgets" ? "text-indigo-600 dark:text-indigo-300" : "text-gray-400 dark:text-gray-500"
              }`}
            >
              <PieChart size={20} />
              <span className="text-[10px] mt-1 font-medium">Budgets</span>
            </Link>

            <button
              onClick={toggleSidebar}
              className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] w-16 active:scale-90 transition-transform ${
                sidebarOpen ? "text-indigo-600 dark:text-indigo-300" : "text-gray-400 dark:text-gray-500"
              }`}
            >
              <Menu size={20} />
              <span className="text-[10px] mt-1 font-medium">Menu</span>
            </button>
          </div>
        </div>
      </div> */}

      {/* ─── Mobile Bottom Navigation ──────────────────────── */}
      <MobileBottomNav
        toggleSidebar={toggleSidebar}
        sidebarOpen={sidebarOpen}
        setShowQuickAdd={setShowQuickAdd}
        setQuickErrors={setQuickErrors}
        setQuickType={setQuickType}
      />

      {/* Mobile Menu Bottom Sheet */}
      {sidebarOpen && isMobile && (
        <div className="md:hidden fixed inset-0 z-[60] flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/50"
            onClick={closeSidebar}
          ></div>
          <div className="bg-white dark:bg-gray-900 w-full rounded-t-[2rem] p-6 pb-safe z-10 animate-slide-up max-h-[80vh] flex flex-col">
            <div className="w-12 h-1.5 bg-gray-300 dark:bg-gray-600 rounded-full mx-auto mb-6"></div>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">Menu</h2>
              <button
                onClick={closeSidebar}
                className="p-2 bg-gray-100 dark:bg-gray-800 rounded-full text-gray-500 dark:text-gray-400"
              >
                <X size={20} />
              </button>
            </div>

            <div className="overflow-y-auto overscroll-contain no-scrollbar flex-1 pb-4">
              <div className="grid grid-cols-4 gap-4 mb-6">
                {menuItems
                  .filter(
                    (item) =>
                      ![
                        "/dashboard",
                        "/dashboard/transactions",
                        "/dashboard/budgets",
                      ].includes(item.href),
                  )
                  .map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={closeSidebar}
                      className="flex flex-col items-center p-3 bg-gray-50 dark:bg-gray-800 rounded-2xl hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                    >
                      <div className="w-12 h-12 bg-white dark:bg-gray-900 rounded-full flex items-center justify-center text-indigo-600 dark:text-indigo-300 shadow-sm mb-2">
                        {item.icon}
                      </div>
                      <span className="text-xs font-medium text-gray-700 dark:text-gray-300 text-center">
                        {item.label}
                      </span>
                    </Link>
                  ))}
              </div>

              <div className="space-y-2 mt-4">
                <h3 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider mb-3 px-2">
                  Account
                </h3>
                {secondaryItems.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={closeSidebar}
                    className="flex items-center p-3 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 rounded-xl"
                  >
                    <span className="w-8 h-8 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center mr-3 text-gray-500 dark:text-gray-400">
                      {item.icon}
                    </span>
                    <span className="font-medium text-sm">{item.label}</span>
                  </Link>
                ))}
                <button
                  onClick={() => {
                    closeSidebar();
                    signOutSecurely();
                  }}
                  className="w-full flex items-center p-3 text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-xl mt-2"
                >
                  <span className="w-8 h-8 rounded-full bg-red-100 dark:bg-red-900/40 flex items-center justify-center mr-3">
                    <LogOut size={16} />
                  </span>
                  <span className="font-medium text-sm">Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── Quick Add Transaction Modal ──────────────────────── */}
      {showQuickAdd && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end md:items-center justify-center z-[100] md:p-4">
          <div className="bg-white dark:bg-gray-900 w-full md:max-w-md rounded-t-[2rem] md:rounded-2xl shadow-2xl animate-slide-up md:animate-none flex flex-col max-h-[90vh]">
            <div className="w-12 h-1.5 bg-gray-300 dark:bg-gray-600 rounded-full mx-auto mt-4 mb-2 md:hidden"></div>
            {/* Modal Header */}
            <div className="flex justify-between items-center px-6 pt-5 pb-4 border-b border-gray-100 dark:border-gray-800">
              <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">
                Quick Add Transaction
              </h2>
              <button
                onClick={() => {
                  setShowQuickAdd(false);
                  setQuickErrors({});
                }}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                <X size={20} />
              </button>
            </div>

            <div className="overflow-y-auto overscroll-contain no-scrollbar pb-safe">
              <form onSubmit={handleQuickAdd} className="p-6 space-y-4">
                {/* Type Tabs */}
                <div className="grid grid-cols-3 gap-1 bg-gray-100 dark:bg-gray-800 p-1 rounded-xl">
                  {(
                    [
                      {
                        value: "expense",
                        label: "Expense",
                        Icon: ArrowUpCircle,
                        color: "text-red-600 dark:text-red-300",
                      },
                      {
                        value: "income",
                        label: "Income",
                        Icon: ArrowDownCircle,
                        color: "text-green-600 dark:text-green-300",
                      },
                      {
                        value: "transfer",
                        label: "Transfer",
                        Icon: ArrowLeftRight,
                        color: "text-blue-600 dark:text-blue-300",
                      },
                    ] as const
                  ).map(({ value, label, Icon, color }) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        setQuickType(value);
                        setQuickErrors({});
                      }}
                      className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-sm font-medium transition-all ${
                        quickType === value
                          ? "bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-gray-100"
                          : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                      }`}
                    >
                      <Icon
                        size={14}
                        className={quickType === value ? color : ""}
                      />
                      {label}
                    </button>
                  ))}
                </div>

                {/* Description */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    name="description"
                    placeholder="e.g. Grocery shopping"
                    className={`w-full px-3 py-2.5 border rounded-xl text-base md:text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 ${
                      quickErrors.description
                        ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                        : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    }`}
                  />
                  {quickErrors.description && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-300">
                      {quickErrors.description[0]}
                    </p>
                  )}
                </div>

                {/* Amount + Date row */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Amount (₹)
                    </label>
                    <input
                      type="number"
                      name="amount"
                      placeholder="0"
                      min="0"
                      step="0.01"
                      className={`w-full px-3 py-2.5 border rounded-xl text-base md:text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 ${
                        quickErrors.amount
                          ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                          : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                      }`}
                    />
                    {quickErrors.amount && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-300">
                        {quickErrors.amount[0]}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Date
                    </label>
                    <input
                      type="date"
                      name="date"
                      defaultValue={new Date().toISOString().split("T")[0]}
                      className={`w-full px-3 py-2.5 border rounded-xl text-base md:text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 ${
                        quickErrors.date
                          ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30"
                          : "border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                      }`}
                    />
                    {quickErrors.date && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-300">
                        {quickErrors.date[0]}
                      </p>
                    )}
                  </div>
                </div>

                {/* Category (not for transfer) */}
                {quickType !== "transfer" && (
                  <MobileSelect
                    label="Category"
                    placeholder="Select category"
                    value={quickCategory}
                    onChange={setQuickCategory}
                    options={categoryNames.map((c) => ({ value: c, label: c }))}
                    error={quickErrors.category?.[0]}
                  />
                )}

                {/* From Account (expense / transfer) */}
                {(quickType === "expense" || quickType === "transfer") && (
                  <MobileSelect
                    label="From Account"
                    placeholder="Select account"
                    value={quickFromAccountId}
                    onChange={setQuickFromAccountId}
                    options={accounts.map((acc) => ({
                      value: acc._id,
                      label: acc.name,
                      description: `₹${acc.balance?.toLocaleString("en-IN")}`,
                    }))}
                    error={quickErrors.fromAccountId?.[0]}
                  />
                )}

                {/* To Account (income / transfer) */}
                {(quickType === "income" || quickType === "transfer") && (
                  <MobileSelect
                    label="To Account"
                    placeholder="Select account"
                    value={quickToAccountId}
                    onChange={setQuickToAccountId}
                    options={accounts.map((acc) => ({
                      value: acc._id,
                      label: acc.name,
                      description: `₹${acc.balance?.toLocaleString("en-IN")}`,
                    }))}
                    error={quickErrors.toAccountId?.[0]}
                  />
                )}

                {/* Actions */}
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowQuickAdd(false);
                      setQuickErrors({});
                    }}
                    className="flex-1 px-4 py-2.5 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800 font-medium"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={addTransaction.isPending}
                    className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm text-white rounded-xl font-medium transition-colors disabled:opacity-60 ${
                      quickType === "expense"
                        ? "bg-red-500 hover:bg-red-600"
                        : quickType === "income"
                          ? "bg-green-500 hover:bg-green-600"
                          : "bg-blue-500 hover:bg-blue-600"
                    }`}
                  >
                    {addTransaction.isPending && (
                      <Loader2 size={15} className="animate-spin" />
                    )}
                    Add {quickType.charAt(0).toUpperCase() + quickType.slice(1)}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* ─── Toasts (rendered at layout root so transformed ancestors can't trap them) ── */}
      <div className="fixed z-[200] pointer-events-none flex flex-col gap-3 bottom-24 md:bottom-auto md:top-7 left-1/2 -translate-x-1/2 items-center md:right-7 md:left-auto md:translate-x-0 md:items-end">
        {toasts.map((toast) => (
          <Toast key={toast.id} {...toast} onClose={removeToast} />
        ))}
      </div>
    </div>
  );
}
