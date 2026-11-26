// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../../siteConfig";

export const metadata = pageMetadata({
  title: "Bill Reminders",
  description:
    "Stay ahead of due dates with reminders for recurring bills and subscriptions.",
  path: "/features/bill-reminders",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
