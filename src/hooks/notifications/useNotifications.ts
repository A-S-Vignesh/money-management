import { useQuery } from "@tanstack/react-query";

interface UseNotificationsParams {
  page?: number;
  limit?: number;
  type?: string;
  read?: string;
}

const POLL_INTERVAL_MS = 60 * 1000;

export function useNotifications(params: UseNotificationsParams = {}) {
  const { page = 1, limit = 10, type, read } = params;

  return useQuery({
    queryKey: ["notifications", { page, limit, type, read }],
    queryFn: async () => {
      const searchParams = new URLSearchParams();
      searchParams.set("page", String(page));
      searchParams.set("limit", String(limit));
      if (type && type !== "all") searchParams.set("type", type);
      if (read) searchParams.set("read", read);

      const res = await fetch(`/api/notifications?${searchParams}`);
      if (!res.ok) throw new Error("Failed to fetch notifications");
      return res.json();
    },
    staleTime: POLL_INTERVAL_MS,
    // Poll once a minute for the badge + list, but only while the tab is
    // visible: a backgrounded dashboard left open all day shouldn't hit the
    // API (and the rate limiter) 1,440 times. Coming back to the tab
    // triggers refetchOnWindowFocus, so the badge is fresh immediately.
    refetchInterval: () =>
      typeof document === "undefined" || document.visibilityState === "visible"
        ? POLL_INTERVAL_MS
        : false,
    refetchIntervalInBackground: false,
  });
}
