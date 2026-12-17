import { useEffect, useRef } from 'react';
import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useAuthStore } from '@/store/auth';
import { registerPush } from '@/lib/notifications';

/**
 * Sin interfaz: registra el dispositivo para push cuando hay sesión y abre el partido
 * cuando el usuario toca una notificación (también si la app estaba cerrada).
 */
export function PushBridge() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const lastResponse = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);

  useEffect(() => {
    if (accessToken) registerPush(true);
  }, [accessToken]);

  useEffect(() => {
    if (!lastResponse || !accessToken) return;
    const id = lastResponse.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    const url = lastResponse.notification.request.content.data?.url;
    if (typeof url === 'string' && url.startsWith('/')) {
      // Pequeña espera para que el router esté montado en arranque en frío.
      setTimeout(() => router.push(url as any), 300);
    }
  }, [lastResponse, accessToken]);

  return null;
}
