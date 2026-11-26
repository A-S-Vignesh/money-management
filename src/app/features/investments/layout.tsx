// Server layout so this client-component page can still export metadata.
import { pageMetadata } from "../../siteConfig";

export const metadata = pageMetadata({
  title: "Investment Tracking",
  description:
    "Track stocks, mutual funds and other holdings with profit and loss and allocation breakdowns.",
  path: "/features/investments",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
