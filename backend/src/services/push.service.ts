import axios from 'axios';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

/**
 * Notificaciones push vía el servicio de Expo (gratis). Los tokens los registra la app
 * (POST /api/notifications/push-token). Ver scheduler: avisos de equipos favoritos y
 * resumen diario. Textos en tono de análisis deportivo (nada de apuestas).
 */

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const BATCH = 100; // máximo de mensajes por petición que acepta Expo

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export function isExpoToken(token: unknown): token is string {
  return typeof token === 'string' && /^Expo(nent)?PushToken\[.+\]$/.test(token);
}

class PushService {
  async registerToken(token: string, userId: string | null, platform?: string) {
    await prisma.pushToken.upsert({
      where: { token },
      create: { token, userId, platform: platform ?? null },
      update: { userId, platform: platform ?? null },
    });
  }

  async removeToken(token: string) {
    await prisma.pushToken.deleteMany({ where: { token } });
  }

  /** Marca una clave como enviada; devuelve false si ya existía (no reenviar). */
  async claim(key: string): Promise<boolean> {
    try {
      await prisma.pushLog.create({ data: { key } });
      return true;
    } catch {
      return false;
    }
  }

  async send(messages: PushMessage[]): Promise<number> {
    let sent = 0;
    for (let i = 0; i < messages.length; i += BATCH) {
      const chunk = messages.slice(i, i + BATCH).map((m) => ({
        ...m,
        sound: 'default',
        channelId: 'default',
        priority: 'high',
      }));
      try {
        const { data } = await axios.post(EXPO_PUSH_URL, chunk, {
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          timeout: 20000,
        });
        const tickets: any[] = Array.isArray(data?.data) ? data.data : [];
        const dead: string[] = [];
        tickets.forEach((t, idx) => {
          if (t?.status === 'ok') sent++;
          else if (t?.details?.error === 'DeviceNotRegistered') dead.push(chunk[idx].to);
        });
        // La app se desinstaló o el permiso se quitó: el token ya no sirve.
        if (dead.length) await prisma.pushToken.deleteMany({ where: { token: { in: dead } } });
      } catch (err: any) {
        logger.warn(`Expo push send failed: ${err?.message ?? err}`);
      }
    }
    return sent;
  }
}

export const pushService = new PushService();
