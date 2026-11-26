import type { MetadataRoute } from "next";
import { SITE_URL } from "./siteConfig";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Private app pages, API and the Sentry tunnel aren't for crawlers.
      disallow: ["/dashboard", "/dashboard/", "/api/", "/monitoring"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
