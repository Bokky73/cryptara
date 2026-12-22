import type { Metadata } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import "@rainbow-me/rainbowkit/styles.css";
import "./globals.css";
import "@/styles/print.css";
import { Web3Provider } from "@/providers/Web3Provider";
import { I18nProvider } from "@/i18n/I18nProvider";
import { requestLocale } from "@/i18n/server";
import { WebVitalsReporter } from "@/components/WebVitalsReporter";
import { OfflineInteractionGuard } from "@/components/OfflineInteractionGuard";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { ThemeProvider } from "@/theme/ThemeProvider";
import { THEME_STORAGE_KEY } from "@/theme/useTheme";

export const metadata: Metadata = {
  title: "Cryptara | AI Crypto Guardian",
  description: "Multi-agent crypto portfolio intelligence and user-authorized execution for GOAT Network.",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/brand/logo.png",
    apple: "/icons/icon-192.png",
  },
  manifest: "/manifest.webmanifest",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f1e8" },
    { media: "(prefers-color-scheme: dark)", color: "#050505" },
  ],
};

const themeBootstrapScript = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var t=localStorage.getItem(k);var allowed=["light","dark","system","high-contrast"];var theme=allowed.indexOf(t)>=0?t:"dark";document.documentElement.setAttribute("data-theme",theme);}catch(e){document.documentElement.setAttribute("data-theme","dark");}})();`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { locale, timeZone } = await requestLocale();
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang={locale} className="h-full antialiased" suppressHydrationWarning>
      <head>
        <Script id="theme-bootstrap" strategy="beforeInteractive" nonce={nonce}>
          {themeBootstrapScript}
        </Script>
      </head>
      <body className="min-h-full bg-background text-foreground">
        <I18nProvider locale={locale} timeZone={timeZone}>
          <WebVitalsReporter />
          <ServiceWorkerRegister />
          <OfflineInteractionGuard />
          <ThemeProvider>
            <Web3Provider>{children}</Web3Provider>
          </ThemeProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
