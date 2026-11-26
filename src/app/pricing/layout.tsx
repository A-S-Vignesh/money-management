// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../siteConfig";

export const metadata = pageMetadata({
  title: "Pricing",
  description:
    "Simple, transparent pricing for Money Nest. Start free and upgrade when you need more.",
  path: "/pricing",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
