// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../../siteConfig";

export const metadata = pageMetadata({
  title: "Savings Goals",
  description:
    "Set savings goals, link them to an account and watch your progress toward every target.",
  path: "/features/savings-goals",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
