import { useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Modal, Platform, Share, ActivityIndicator } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import { format } from 'date-fns';
import { theme, outcomeColor } from '@/lib/theme';
import { topScorelines } from '@/lib/scores';
import { translateLeague } from '@/lib/leagues';
import type { Match, Prediction } from '@/types';

const STORE_URL =
  'https://play.google.com/store/apps/details?id=com.footballai.insights&referrer=utm_source%3Dshare';

const pct = (v: number) => `${Math.round(v * 100)}%`;

/**
 * Botón "Compartir pronóstico": abre una vista previa de una tarjeta con la marca
 * ProSoccer AI y la comparte como imagen (WhatsApp, Instagram, etc.).
 * En web, o si no se puede compartir archivos, comparte el texto con el enlace.
 */
export function SharePrediction({ match, prediction }: { match: Match; prediction: Prediction }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<View>(null);

  const score =
    prediction.mostLikelyScore ??
    (prediction.expectedHomeGoals != null && prediction.expectedAwayGoals != null
      ? topScorelines(prediction.expectedHomeGoals, prediction.expectedAwayGoals, 1)[0]?.label
      : null);

  const lean =
    prediction.predictedOutcome === 'HOME_WIN' ? match.homeTeam.name
      : prediction.predictedOutcome === 'AWAY_WIN' ? match.awayTeam.name
      : 'Empate';

  const text =
    `🤖⚽ La IA de ProSoccer analizó ${match.homeTeam.name} vs ${match.awayTeam.name}:\n` +
    `${match.homeTeam.name} ${pct(prediction.homeWinProb)} · Empate ${pct(prediction.drawProb)} · ${match.awayTeam.name} ${pct(prediction.awayWinProb)}` +
    (score ? `\nMarcador más probable: ${score}` : '') +
    `\n\nDescarga gratis ProSoccer AI 👉 ${STORE_URL}`;

  const shareText = () => Share.share({ message: text }).catch(() => {});

  const onShare = async () => {
    try {
      setBusy(true);
      const canShareFiles = Platform.OS !== 'web' && (await Sharing.isAvailableAsync());
      if (!canShareFiles || !cardRef.current) {
        await shareText();
        return;
      }
      const uri = await captureRef(cardRef, { format: 'png', quality: 1, result: 'tmpfile' });
      await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'Compartir pronóstico' });
    } catch {
      await shareText();
    } finally {
      setBusy(false);
    }
  };

  const rows = [
    { label: match.homeTeam.name, value: prediction.homeWinProb, color: theme.colors.green },
    { label: 'Empate', value: prediction.drawProb, color: theme.colors.yellow },
    { label: match.awayTeam.name, value: prediction.awayWinProb, color: theme.colors.blue },
  ];

  return (
    <>
      <Pressable onPress={() => setOpen(true)} style={({ pressed }) => [pressed && { opacity: 0.85 }]}>
        <LinearGradient colors={theme.gradients.brand} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.openBtn}>
          <Ionicons name="share-social" size={18} color={theme.colors.onPrimary} />
          <Text style={styles.openBtnText}>Compartir pronóstico</Text>
        </LinearGradient>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          {/* Tarjeta que se convierte en imagen */}
          <View ref={cardRef} collapsable={false} style={styles.shareCard}>
            <LinearGradient colors={['#0e2a54', '#0a1d3d', '#05070D']} style={StyleSheet.absoluteFill} />
            <View style={styles.brandRow}>
              <Image source={require('../../assets/images/logo.png')} style={styles.brandLogo} />
              <Text style={styles.brandText}>ProSoccer <Text style={{ color: theme.colors.primary }}>AI</Text></Text>
            </View>

            <Text style={styles.league}>
              {translateLeague(match.league?.name)}
              {match.startTime ? ` · ${format(new Date(match.startTime), 'dd/MM HH:mm')}` : ''}
            </Text>

            <View style={styles.teamsRow}>
              <View style={styles.team}>
                {match.homeTeam.logo ? <Image source={{ uri: match.homeTeam.logo }} style={styles.teamLogo} contentFit="contain" /> : null}
                <Text style={styles.teamName} numberOfLines={2}>{match.homeTeam.name}</Text>
              </View>
              <Text style={styles.vs}>VS</Text>
              <View style={styles.team}>
                {match.awayTeam.logo ? <Image source={{ uri: match.awayTeam.logo }} style={styles.teamLogo} contentFit="contain" /> : null}
                <Text style={styles.teamName} numberOfLines={2}>{match.awayTeam.name}</Text>
              </View>
            </View>

            <View style={styles.leanBox}>
              <Text style={styles.leanLabel}>🧠 La IA se inclina por</Text>
              <Text style={[styles.leanValue, { color: outcomeColor(prediction.predictedOutcome) }]}>
                {lean === 'Empate' ? 'Empate' : `${lean}`} · {pct(prediction.confidence)}
              </Text>
            </View>

            <View style={{ gap: 8, marginTop: 14 }}>
              {rows.map((r) => (
                <View key={r.label} style={styles.barRow}>
                  <Text style={styles.barLabel} numberOfLines={1}>{r.label}</Text>
                  <View style={styles.barTrack}>
                    <View style={[styles.barFill, { width: `${Math.round(r.value * 100)}%`, backgroundColor: r.color }]} />
                  </View>
                  <Text style={[styles.barPct, { color: r.color }]}>{pct(r.value)}</Text>
                </View>
              ))}
            </View>

            {score ? <Text style={styles.score}>Marcador más probable: <Text style={{ color: theme.colors.gold }}>{score}</Text></Text> : null}

            <View style={styles.footer}>
              <Text style={styles.footerCta}>📲 Descarga gratis ProSoccer AI en Google Play</Text>
              <Text style={styles.footerNote}>Análisis deportivo informativo · probabilidades estimadas por IA</Text>
            </View>
          </View>

          <View style={styles.actions}>
            <Pressable onPress={() => setOpen(false)} style={styles.closeBtn}>
              <Text style={styles.closeText}>Cerrar</Text>
            </Pressable>
            <Pressable disabled={busy} onPress={onShare} style={({ pressed }) => [{ flex: 1 }, pressed && { opacity: 0.85 }]}>
              <LinearGradient colors={theme.gradients.brand} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.shareBtn}>
                {busy ? <ActivityIndicator color={theme.colors.onPrimary} /> : (
                  <>
                    <Ionicons name="logo-whatsapp" size={18} color={theme.colors.onPrimary} />
                    <Text style={styles.openBtnText}>Compartir</Text>
                  </>
                )}
              </LinearGradient>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  openBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: theme.radius.md, paddingVertical: 12 },
  openBtnText: { color: theme.colors.onPrimary, fontSize: 15, fontWeight: '800' },
  backdrop: { flex: 1, backgroundColor: 'rgba(2,8,20,0.85)', justifyContent: 'center', padding: 20, gap: 16 },
  shareCard: { borderRadius: theme.radius.xl, padding: 20, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.bg, maxWidth: 420, width: '100%', alignSelf: 'center' },
  brandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  brandLogo: { width: 30, height: 30, borderRadius: 8 },
  brandText: { color: theme.colors.text, fontSize: 18, fontWeight: '900' },
  league: { color: theme.colors.muted, fontSize: 12, textAlign: 'center', marginTop: 8 },
  teamsRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16 },
  team: { flex: 1, alignItems: 'center', gap: 6 },
  teamLogo: { width: 52, height: 52 },
  teamName: { color: theme.colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  vs: { color: theme.colors.neural, fontSize: 16, fontWeight: '900', paddingHorizontal: 8 },
  leanBox: { marginTop: 16, backgroundColor: theme.colors.primaryDim, borderRadius: theme.radius.md, padding: 12, alignItems: 'center' },
  leanLabel: { color: theme.colors.muted, fontSize: 12 },
  leanValue: { fontSize: 18, fontWeight: '900', marginTop: 2, textAlign: 'center' },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  barLabel: { color: theme.colors.text, fontSize: 12, width: 90 },
  barTrack: { flex: 1, height: 8, borderRadius: 999, backgroundColor: theme.colors.cardAlt, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 999 },
  barPct: { fontSize: 13, fontWeight: '800', width: 42, textAlign: 'right' },
  score: { color: theme.colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center', marginTop: 14 },
  footer: { marginTop: 16, borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 12, alignItems: 'center', gap: 4 },
  footerCta: { color: theme.colors.neural, fontSize: 13, fontWeight: '800', textAlign: 'center' },
  footerNote: { color: theme.colors.muted, fontSize: 10, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 12, maxWidth: 420, width: '100%', alignSelf: 'center' },
  closeBtn: { paddingVertical: 12, paddingHorizontal: 18, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.border, justifyContent: 'center' },
  closeText: { color: theme.colors.text, fontWeight: '700' },
  shareBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: theme.radius.md, paddingVertical: 12 },
});
