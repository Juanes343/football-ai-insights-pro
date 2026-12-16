import { Linking } from 'react-native';

// Canal de SOPORTE TÉCNICO únicamente (dudas o fallas de la app).
// No se usa para vender ni cobrar: los pagos van solo por Google Play.
export const SUPPORT_WHATSAPP = '573247436484';
export const SUPPORT_LABEL = 'Soporte técnico por WhatsApp';
const SUPPORT_MESSAGE = 'Hola, necesito soporte técnico con la app ProSoccer AI.';

export function openSupportWhatsApp() {
  const url = `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(SUPPORT_MESSAGE)}`;
  Linking.openURL(url).catch(() => {});
}
