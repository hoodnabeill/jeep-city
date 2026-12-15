import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DigitsProvider, ToastProvider } from "@jc/ui";
import "./app.css";
import "./print/print.css";
import "./phone/index.css";
import { App } from "./App";
import { ErrorBoundary } from "./shell/ErrorBoundary";
import { applyTheme, applyUiScale, SessionProvider } from "./lib";
import { setUpNativeShell } from "./native";

// A phone held sideways is wider than 760px and got the desktop layout (side rail, tall bar) on a 390px-high screen.
// On a phone-sized touch screen the page is laid out 760px wide in landscape, so it keeps the phone layout.
function fitPhoneLandscape() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  const phone = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 520;
  const wide = Math.max(screen.width, screen.height) > 760 && matchMedia("(orientation: landscape)").matches; // iPhone keeps screen.width when turned
  const want = phone && wide ? "width=760, viewport-fit=cover" : "width=device-width, initial-scale=1.0, viewport-fit=cover";
  if (meta.content !== want) meta.content = want;
}
fitPhoneLandscape();
addEventListener("resize", fitPhoneLandscape);
addEventListener("orientationchange", fitPhoneLandscape);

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
          <ErrorBoundary full>
            <App />
          </ErrorBoundary>
        </SessionProvider>
      </ToastProvider>
    </DigitsProvider>
  </StrictMode>,
);
