// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../../siteConfig";

export const metadata = pageMetadata({
  title: "Expense Tracking",
  description:
    "Log expenses in seconds, categorise spending and see exactly where your money goes each month.",
  path: "/features/expense-tracking",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
