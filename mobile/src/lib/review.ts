import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as StoreReview from 'expo-store-review';

/**
 * Pide la reseña de la tienda en un buen momento: cuando el usuario ya usó la app
 * varios días y vio varios pronósticos (no a la primera). Google Play además limita
 * por su cuenta cuántas veces se muestra el diálogo, así que pedirlo no garantiza verlo.
 */
const KEY = 'review-prompt:v1';
const MIN_DAYS = 3;          // días distintos usando la app
const MIN_VIEWS = 5;         // pronósticos vistos
const COOLDOWN_MS = 90 * 24 * 3_600_000;

interface ReviewState {
  days: string[];
  views: number;
  askedAt?: number;
}

async function load(): Promise<ReviewState> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as ReviewState;
  } catch {
    /* noop */
  }
  return { days: [], views: 0 };
}

/** Registrar que el usuario vio un pronóstico; si ya es buen momento, pedir la reseña. */
export async function trackPredictionView(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const s = await load();
    const today = new Date().toISOString().slice(0, 10);
    if (!s.days.includes(today)) s.days = [...s.days, today].slice(-10);
    s.views += 1;

    const cooledDown = !s.askedAt || Date.now() - s.askedAt > COOLDOWN_MS;
    const eligible = s.days.length >= MIN_DAYS && s.views >= MIN_VIEWS && cooledDown;

    if (eligible && (await StoreReview.isAvailableAsync()) && (await StoreReview.hasAction())) {
      s.askedAt = Date.now();
      await AsyncStorage.setItem(KEY, JSON.stringify(s));
      // Pequeña espera para no interrumpir mientras carga la pantalla del partido.
      setTimeout(() => StoreReview.requestReview().catch(() => {}), 2500);
      return;
    }
    await AsyncStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* nunca romper la pantalla por la reseña */
  }
}
