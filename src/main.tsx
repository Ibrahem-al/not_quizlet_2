import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { BrowserRouter } from 'react-router-dom';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

/**
 * A new deploy installs its service worker in the background, but the open page
 * keeps running the old build. Reload into the new one, only when nothing can be
 * lost: before the first tap or key press, or later while the tab is hidden on a
 * page that holds no unsaved work.
 */
function applyUpdatesSafely(serviceWorker: ServiceWorkerContainer) {
  const CHECK_EVERY_MS = 60 * 60 * 1000;
  const RESTFUL_PAGE = /^\/($|stats$|folders\/)/;
  const hadWorker = serviceWorker.controller !== null;
  let interacted = false;
  let updateReady = false;
  let lastCheck = Date.now();

  const markInteracted = () => {
    interacted = true;
  };
  window.addEventListener('pointerdown', markInteracted, { once: true, capture: true });
  window.addEventListener('keydown', markInteracted, { once: true, capture: true });

  serviceWorker.addEventListener('controllerchange', () => {
    // The very first worker taking over is an install, not an update.
    if (!hadWorker || updateReady) return;
    updateReady = true;
    if (!interacted) window.location.reload();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      const typing = document.activeElement?.matches('input, textarea, [contenteditable="true"]');
      if (updateReady && !typing && RESTFUL_PAGE.test(window.location.pathname)) {
        window.location.reload();
      }
      return;
    }
    // Browsers only look for updates on a page load, which an installed app
    // that is never closed may not have for days.
    if (Date.now() - lastCheck > CHECK_EVERY_MS) {
      lastCheck = Date.now();
      void serviceWorker
        .getRegistration()
        .then((registration) => registration?.update())
        .catch(() => {}); // offline
    }
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  applyUpdatesSafely(navigator.serviceWorker);
}
