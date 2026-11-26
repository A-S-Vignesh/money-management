// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../../siteConfig";

export const metadata = pageMetadata({
  title: "Financial Reports",
  description:
    "Income vs. expense trends, category breakdowns and exportable reports for any date range.",
  path: "/features/reports",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
