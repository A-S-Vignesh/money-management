import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Providers } from "./Providers";
import ServiceWorkerProvider from "@/components/ServiceWorkerProvider";
import LayoutWrapper from "@/landingcomponents/LayoutWrapper";
import ThemeProvider from "@/components/ThemeProvider";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "./siteConfig";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Resolves relative OpenGraph/canonical URLs against the real origin.
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} — Personal finance, simplified`,
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: `${SITE_NAME} — Personal finance, simplified`,
    description: SITE_DESCRIPTION,
    url: "/",
    locale: "en_IN",
    images: [
      {
        url: "/screenshots/laptop.png",
        alt: "Money Nest dashboard",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `${SITE_NAME} — Personal finance, simplified`,
    description: SITE_DESCRIPTION,
    images: ["/screenshots/laptop.png"],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Nest",
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#4f46e5" />
        <meta
          name="google-site-verification"
          content="rY46jA55lDxJARyTs3BCYKp079RBOphEEL6aDqQ_hB4"
        />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100`}
      >
        <ServiceWorkerProvider />
        <ThemeProvider>
          <LayoutWrapper>
            <Providers>{children}</Providers>
          </LayoutWrapper>
        </ThemeProvider>
      </body>
    </html>
  );
}
