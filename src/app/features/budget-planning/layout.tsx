// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../../siteConfig";

export const metadata = pageMetadata({
  title: "Budget Planning",
  description:
    "Set weekly, monthly or yearly budgets by category and get alerted before you overspend.",
  path: "/features/budget-planning",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
