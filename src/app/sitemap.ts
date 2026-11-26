import type { MetadataRoute } from "next";
import { SITE_URL } from "./siteConfig";

type Entry = {
  path: string;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  priority: number;
};

// Public, indexable pages only. Origin comes from NEXT_PUBLIC_SITE_URL
// (see siteConfig.ts) so previews/custom domains emit their own URLs.
const ENTRIES: Entry[] = [
  { path: "/", changeFrequency: "yearly", priority: 1 },
  { path: "/features/expense-tracking", changeFrequency: "monthly", priority: 0.8 },
  { path: "/features/budget-planning", changeFrequency: "monthly", priority: 0.8 },
  { path: "/features/investments", changeFrequency: "monthly", priority: 0.8 },
  { path: "/features/bill-reminders", changeFrequency: "monthly", priority: 0.8 },
  { path: "/features/reports", changeFrequency: "monthly", priority: 0.8 },
  { path: "/features/savings-goals", changeFrequency: "monthly", priority: 0.8 },
  { path: "/pricing", changeFrequency: "yearly", priority: 0.7 },
  { path: "/about", changeFrequency: "yearly", priority: 0.6 },
  { path: "/contact", changeFrequency: "yearly", priority: 0.6 },
  { path: "/terms", changeFrequency: "yearly", priority: 0.4 },
  { path: "/privacy", changeFrequency: "yearly", priority: 0.4 },
  { path: "/cookies", changeFrequency: "yearly", priority: 0.4 },
  { path: "/login", changeFrequency: "yearly", priority: 0.3 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();
  return ENTRIES.map(({ path, changeFrequency, priority }) => ({
    url: `${SITE_URL}${path}`,
    lastModified,
    changeFrequency,
    priority,
  }));
}
