'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { assetPath } from '@/lib/constants';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function PwaRegister() {
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    if (LOCAL_HOSTS.has(window.location.hostname)) return;

    let cancelled = false;
    let notified = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    const cleanups: Array<() => void> = [];

    const notifyUpdated = () => {
      if (cancelled || notified || !hadController) return;
      notified = true;
      toast.info('Đã cập nhật phiên bản mới của Mê Đá ✓');
    };

    const onControllerChange = () => notifyUpdated();
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    cleanups.push(() => navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange));

    navigator.serviceWorker
      .register(assetPath('/sw.js'))
      .then((registration) => {
        if (cancelled) return;

        const watchWorker = (worker: ServiceWorker | null) => {
          if (!worker) return;
          const onStateChange = () => {
            if (worker.state === 'activated') notifyUpdated();
          };
          worker.addEventListener('statechange', onStateChange);
          cleanups.push(() => worker.removeEventListener('statechange', onStateChange));
        };

        const onUpdateFound = () => watchWorker(registration.installing);
        registration.addEventListener('updatefound', onUpdateFound);
        cleanups.push(() => registration.removeEventListener('updatefound', onUpdateFound));

        if (registration.installing) watchWorker(registration.installing);
      })
      .catch(() => {
        // Ignore SW registration failures when offline or serving without sw.js
      });

    return () => {
      cancelled = true;
      for (const fn of cleanups) fn();
    };
  }, []);

  return null;
}
