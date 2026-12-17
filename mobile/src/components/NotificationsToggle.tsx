import { useEffect, useState } from 'react';
import { View, Text, Switch, StyleSheet, Linking } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Notifications from 'expo-notifications';
import { disablePush, enablePush, isPushDisabledByUser, pushSupported } from '@/lib/notifications';
import { theme } from '@/lib/theme';

/** Interruptor de notificaciones en Perfil (solo en el build real del celular). */
export function NotificationsToggle() {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false); // permiso negado en Ajustes del sistema

  useEffect(() => {
    if (!pushSupported()) return;
    (async () => {
      const [{ status, canAskAgain }, disabled] = await Promise.all([
        Notifications.getPermissionsAsync(),
        isPushDisabledByUser(),
      ]);
      setOn(status === 'granted' && !disabled);
      setBlocked(status !== 'granted' && !canAskAgain);
    })();
  }, []);

  if (!pushSupported()) return null;

  const toggle = async (value: boolean) => {
    setBusy(true);
    if (value) {
      const ok = await enablePush();
      setOn(ok);
      if (!ok) {
        const { canAskAgain } = await Notifications.getPermissionsAsync();
        setBlocked(!canAskAgain);
      }
    } else {
      await disablePush();
      setOn(false);
    }
    setBusy(false);
  };

  return (
    <View style={styles.row}>
      <Ionicons name="notifications" size={20} color={theme.colors.primary} />
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>Notificaciones</Text>
        <Text style={styles.sub}>
          {blocked
            ? 'Bloqueadas en tu celular. Toca aquí para activarlas en Ajustes.'
            : 'Partidos de tus equipos favoritos y pronósticos del día.'}
        </Text>
      </View>
      {blocked ? (
        <Ionicons name="open-outline" size={18} color={theme.colors.muted} onPress={() => Linking.openSettings()} />
      ) : (
        <Switch
          value={on}
          disabled={busy}
          onValueChange={toggle}
          trackColor={{ true: theme.colors.primary, false: theme.colors.border }}
          thumbColor="#fff"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: theme.colors.card, borderColor: theme.colors.border, borderWidth: 1, borderRadius: theme.radius.md, padding: 14 },
  title: { color: theme.colors.text, fontSize: 15, fontWeight: '700' },
  sub: { color: theme.colors.muted, fontSize: 12, marginTop: 2 },
});
