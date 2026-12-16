import { useState } from 'react';
import { View, Text, Pressable, Modal, StyleSheet, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '@/hooks/useAuth';
import { theme } from '@/lib/theme';

/** Botón "Eliminar cuenta" con modal de confirmación (requisito de Google Play). */
export function DeleteAccountButton({ isPremium }: { isPremium: boolean }) {
  const { deleteAccount } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (busy) return;
    setOpen(false);
    setError(null);
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const res = await deleteAccount();
    setBusy(false);
    if (res.ok) setOpen(false);
    else setError(res.error ?? 'No se pudo eliminar la cuenta.');
  };

  return (
    <>
      <Pressable onPress={() => setOpen(true)} style={({ pressed }) => [styles.trigger, pressed && { opacity: 0.7 }]}>
        <Ionicons name="trash-outline" size={16} color={theme.colors.danger} />
        <Text style={styles.triggerText}>Eliminar mi cuenta</Text>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <View style={styles.iconWrap}>
              <Ionicons name="warning" size={28} color={theme.colors.danger} />
            </View>
            <Text style={styles.title}>¿Eliminar tu cuenta?</Text>
            <Text style={styles.body}>
              Se borrarán de forma permanente tu cuenta, tu historial de pronósticos y tus equipos y ligas favoritas.
              Esta acción no se puede deshacer.
            </Text>
            {isPremium ? (
              <Text style={styles.warn}>
                Importante: eliminar la cuenta no cancela tu suscripción. Cancélala en Google Play → Pagos y suscripciones
                para que no se te siga cobrando.
              </Text>
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}

            <View style={styles.actions}>
              <Pressable onPress={close} disabled={busy} style={({ pressed }) => [styles.btn, styles.cancel, pressed && { opacity: 0.8 }]}>
                <Text style={styles.cancelText}>Cancelar</Text>
              </Pressable>
              <Pressable onPress={confirm} disabled={busy} style={({ pressed }) => [styles.btn, styles.danger, pressed && { opacity: 0.8 }]}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.dangerText}>Sí, eliminar</Text>}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12 },
  triggerText: { color: theme.colors.danger, fontSize: 14, fontWeight: '700' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  sheet: { width: '100%', maxWidth: 420, backgroundColor: theme.colors.card, borderColor: theme.colors.border, borderWidth: 1, borderRadius: theme.radius.lg, padding: 20, gap: 12 },
  iconWrap: { alignSelf: 'center', width: 52, height: 52, borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,84,112,0.15)' },
  title: { color: theme.colors.text, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  body: { color: theme.colors.muted, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  warn: { color: theme.colors.gold, fontSize: 13, lineHeight: 18, textAlign: 'center' },
  error: { color: theme.colors.danger, fontSize: 13, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  btn: { flex: 1, borderRadius: theme.radius.md, paddingVertical: 13, alignItems: 'center', justifyContent: 'center' },
  cancel: { borderWidth: 1, borderColor: theme.colors.border },
  cancelText: { color: theme.colors.text, fontWeight: '700', fontSize: 15 },
  danger: { backgroundColor: theme.colors.danger },
  dangerText: { color: '#fff', fontWeight: '800', fontSize: 15 },
});
