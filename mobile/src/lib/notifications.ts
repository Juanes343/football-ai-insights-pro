import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { api } from '@/lib/api';

/**
 * Notificaciones push (Expo). El backend envía:
 *  - aviso ~1 h antes de los partidos de tus equipos favoritos, y
 *  - el resumen diario de pronósticos con confianza alta (9:00 Colombia).
 * El usuario puede apagarlas en Perfil.
 */

const PREF_KEY = 'push:enabled:v1'; // 'off' si el usuario las desactivó
const TOKEN_KEY = 'push:token:v1';

// Mostrar la notificación también con la app abierta.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** Expo Go (Android) ya no admite push remotas: solo funcionan en el build real. */
function pushSupported(): boolean {
  if (Platform.OS === 'web' || !Device.isDevice) return false;
  return Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
}

export async function isPushDisabledByUser(): Promise<boolean> {
  return (await AsyncStorage.getItem(PREF_KEY).catch(() => null)) === 'off';
}

/**
 * Pide permiso (si `ask`) y registra el token del dispositivo en el backend.
 * Devuelve true si quedó activo.
 */
export async function registerPush(ask: boolean): Promise<boolean> {
  if (!pushSupported() || (await isPushDisabledByUser())) return false;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Pronósticos y partidos',
        importance: Notifications.AndroidImportance.HIGH,
        lightColor: '#00B8FF',
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted' && ask) ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== 'granted') return false;

    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    await api.post('/notifications/push-token', { token, platform: Platform.OS });
    await AsyncStorage.setItem(TOKEN_KEY, token);
    return true;
  } catch {
    return false;
  }
}

/** Activa desde Perfil (vuelve a pedir permiso si hace falta). */
export async function enablePush(): Promise<boolean> {
  await AsyncStorage.removeItem(PREF_KEY).catch(() => {});
  return registerPush(true);
}

/** Desactiva desde Perfil: el backend deja de enviar a este dispositivo. */
export async function disablePush(): Promise<void> {
  await AsyncStorage.setItem(PREF_KEY, 'off').catch(() => {});
  await forgetPushToken();
}

/** Quita el token del backend (al cerrar sesión o desactivar). */
export async function forgetPushToken(): Promise<void> {
  const token = await AsyncStorage.getItem(TOKEN_KEY).catch(() => null);
  if (!token) return;
  try {
    await api.delete('/notifications/push-token', { data: { token } });
  } catch {
    /* si falla, el backend lo limpia cuando Expo diga que ya no sirve */
  }
  await AsyncStorage.removeItem(TOKEN_KEY).catch(() => {});
}

export { pushSupported };
