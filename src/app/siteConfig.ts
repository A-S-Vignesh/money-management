// app/siteConfig.ts
//
// Canonical site identity for metadata, robots.txt and sitemap.xml.
// NEXT_PUBLIC_SITE_URL overrides the origin per deployment (custom domain,
// staging); the production Vercel domain is the fallback so existing links
// and Search Console verification keep working.
import type { Metadata } from "next";

export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://moneynestapp.vercel.app"
).replace(/\/+$/, "");

export const SITE_NAME = "Money Nest";

export const SITE_DESCRIPTION =
  "A simple and beautiful personal finance app. Track spending, set budgets, and achieve your financial goals.";

// Per-page metadata with matching OpenGraph/Twitter cards and a canonical
// URL. `title` is the bare page title — the root layout's template appends
// " · Money Nest".
export function pageMetadata({
  title,
  description,
  path,
}: {
  title: string;
  description: string;
  path: string;
}): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title: `${title} · ${SITE_NAME}`,
      description,
      url: path,
      siteName: SITE_NAME,
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} · ${SITE_NAME}`,
      description,
    },
  };
}
