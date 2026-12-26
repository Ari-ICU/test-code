'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'studio_desktop_notifications_enabled';

export function useStudioNotifications() {
  const [supported, setSupported] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [enabled, setEnabled] = useState(false);
  const lastEventRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    setSupported(true);
    setPermission(Notification.permission);
    const saved = window.localStorage.getItem(STORAGE_KEY) === 'true';
    setEnabled(saved && Notification.permission === 'granted');
  }, []);

  const toggle = useCallback(async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return false;
    if (enabled) {
      setEnabled(false);
      window.localStorage.setItem(STORAGE_KEY, 'false');
      return false;
    }
    let perm = Notification.permission;
    if (perm === 'default') {
      perm = await Notification.requestPermission();
      setPermission(perm);
    }
    const next = perm === 'granted';
    setEnabled(next);
    window.localStorage.setItem(STORAGE_KEY, next ? 'true' : 'false');
    if (next) {
      try {
        new Notification('Donghua Studio Alerts Enabled', {
          body: 'You will be notified when translations finish or need attention.'
        });
      } catch {}
    }
    return next;
  }, [enabled]);

  const notify = useCallback(
    (key: string, title: string, body: string) => {
      if (!enabled || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      const now = Date.now();
      const prev = lastEventRef.current.get(key) || 0;
      if (now - prev < 15_000) return;
      lastEventRef.current.set(key, now);
      try {
        new Notification(title, { body });
      } catch {}
    },
    [enabled]
  );

  return { supported, permission, enabled, toggle, notify };
}
