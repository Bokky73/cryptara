"use client";

import { useEffect } from "react";

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV === "development") return;

    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === "SW_CACHE_UPDATED") {
        const shouldReload = window.confirm(
          "A new version of the app is available. Reload to get the latest updates?"
        );
        if (shouldReload) {
          navigator.serviceWorker.controller?.postMessage({ type: "SW_SKIP_WAITING" });
          window.location.reload();
        }
      }
    };

    navigator.serviceWorker.addEventListener("message", handleMessage);

    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    };

    if (document.readyState === "complete") {
      register();
    } else {
      window.addEventListener("load", register);
    }

    return () => {
      navigator.serviceWorker.removeEventListener("message", handleMessage);
      window.removeEventListener("load", register);
    };
  }, []);

  return null;
}
