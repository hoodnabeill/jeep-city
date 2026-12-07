import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DigitsProvider, ToastProvider } from "@jc/ui";
import "./app.css";
import "./print/print.css";
import "./phone/index.css";
import { App } from "./App";
import { applyTheme, applyUiScale, SessionProvider } from "./lib";
import { setUpNativeShell } from "./native";

applyTheme();
setUpNativeShell();
applyUiScale();
// Web version only (the Windows and phone apps carry their own files): installable on a phone, opens offline.
if (import.meta.env.PROD && !import.meta.env.VITE_APP_SHELL && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => {}); });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DigitsProvider>
      <ToastProvider>
        <SessionProvider>
          <App />
        </SessionProvider>
      </ToastProvider>
    </DigitsProvider>
  </StrictMode>,
);
