// lib/moneyFormat.ts
//
// Server-side money formatting in each user's own currency/locale
// (User.currency / User.locale) for notification and response messages —
// instead of a hardcoded ₹ / en-IN. (Client code uses utils/formatCurrency,
// which reads the profile store.)

import User from "@/models/User";

const formatterCache = new Map<string, Intl.NumberFormat>();

// Cached per (locale, currency); a bad stored locale or currency code falls
// back to INR / en-IN rather than throwing mid-request.
export function moneyFormatter(currency?: string, locale?: string): Intl.NumberFormat {
  const key = `${locale ?? ""}|${currency ?? ""}`;
  let fmt = formatterCache.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat(locale || "en-IN", {
        style: "currency",
        currency: currency || "INR",
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
    } catch {
      fmt = new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
    }
    formatterCache.set(key, fmt);
  }
  return fmt;
}

// One lean lookup, then a plain formatting function for the request. Message
// formatting must never fail the work it decorates, so a lookup error falls
// back to the default currency.
export async function userMoneyFormatter(userId: string): Promise<(amount: number) => string> {
  let currency: string | undefined;
  let locale: string | undefined;
  try {
    const user = await User.findById(userId).select("currency locale").lean();
    currency = user?.currency;
    locale = user?.locale;
  } catch {
    /* fall back to defaults */
  }
  const fmt = moneyFormatter(currency, locale);
  return (amount: number) => fmt.format(amount);
}
