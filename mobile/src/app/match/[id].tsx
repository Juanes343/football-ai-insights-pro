import { useEffect } from 'react';
import { ScrollView, View, Text, StyleSheet, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useLocalSearchParams, Stack } from 'expo-router';
import { format } from 'date-fns';
import { useMatch } from '@/hooks/useMatches';
import { useMatchPrediction } from '@/hooks/usePredictions';
import { PredictionCard } from '@/components/PredictionCard';
import { MarketsList } from '@/components/Markets';
import { PaywallCard } from '@/components/Paywall';
import { NeuralBg } from '@/components/NeuralBg';
import { ConfidenceRing, ProbBars1X2, TrendChart } from '@/components/Charts';
import { Card, Loading, Empty, Muted } from '@/components/ui';
import { SharePrediction } from '@/components/SharePrediction';
import { AdvancedAnalysis } from '@/components/AdvancedAnalysis';
import { trackPredictionView } from '@/lib/review';
import { useFavorites } from '@/hooks/useFavorites';
import type { Team as TeamT } from '@/types';
import { theme, statusLabel, outcomeLabel } from '@/lib/theme';

export default function MatchDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const externalId = parseInt(id ?? '0', 10);
  const match = useMatch(externalId);
  const prediction = useMatchPrediction(externalId);
  const fav = useFavorites();

  // Cuenta pronósticos vistos para pedir la reseña de la tienda en un buen momento.
  const predictionId = prediction.data?.id;
  useEffect(() => {
    if (predictionId) trackPredictionView();
  }, [predictionId]);

  return (
    <View style={{ flex: 1 }}>
      <NeuralBg />
      <Stack.Screen options={{ title: 'Partido' }} />
      <ScrollView style={styles.screen} contentContainerStyle={{ padding: 16, gap: 16 }}>
        {match.isLoading ? (
          <Loading />
        ) : !match.data ? (
          <Card><Empty>Partido no encontrado.</Empty></Card>
        ) : (
          <Card>
            <Text style={styles.status}>
              {match.data.status === 'LIVE' && match.data.minute ? `${match.data.minute}' · ` : ''}
              {statusLabel(match.data.status)}
            </Text>
            <View style={styles.scoreRow}>
              <Team team={match.data.homeTeam} fav={fav} />
              <View style={styles.scoreMid}>
                <Text style={styles.score}>
                  {match.data.homeScore ?? '–'} : {match.data.awayScore ?? '–'}
                </Text>
                {match.data.startTime ? (
                  <Muted style={{ fontSize: 11, marginTop: 4 }}>
                    {format(new Date(match.data.startTime), 'dd/MM HH:mm')}
                  </Muted>
                ) : null}
              </View>
              <Team team={match.data.awayTeam} fav={fav} />
            </View>
            <Muted style={{ textAlign: 'center', marginTop: 8, fontSize: 11 }}>{match.data.league?.name}</Muted>
          </Card>
        )}

        {prediction.isLoading ? (
          <Loading label="Analizando partido…" />
        ) : prediction.data ? (
          <>
            {/* IA Confidence + 1X2 */}
            <Card accent={prediction.data.confidence >= 0.75 ? 'gold' : 'cyan'}>
              <View style={styles.confRow}>
                <ConfidenceRing value={prediction.data.confidence} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={styles.confTitle}>IA CONFIDENCE</Text>
                  <Muted style={{ fontSize: 11 }}>Confianza del modelo</Muted>
                  <View style={styles.predChip}>
                    <Text style={styles.predChipText}>{outcomeLabel(prediction.data.predictedOutcome)}</Text>
                  </View>
                </View>
              </View>
              <View style={styles.divider} />
              <ProbBars1X2
                home={prediction.data.homeWinProb}
                draw={prediction.data.drawProb}
                away={prediction.data.awayWinProb}
                predicted={prediction.data.predictedOutcome}
              />
            </Card>

            {/* Compartir el pronóstico como imagen (WhatsApp / Instagram) */}
            {match.data ? <SharePrediction match={match.data} prediction={prediction.data} /> : null}

            {/* Tendencia de gol (mini-gráfico) */}
            {(() => {
              const eh = prediction.data.expectedHomeGoals ?? 0;
              const ea = prediction.data.expectedAwayGoals ?? 0;
              let lambda = eh + ea;
              if (!lambda || lambda < 0.3) lambda = 1.3;
              const mins = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];
              const curve = mins.map((t) => 1 - Math.exp((-lambda * t) / 90));
              const finalPct = Math.round((1 - Math.exp(-lambda)) * 100);
              return (
                <Card>
                  <View style={styles.trendHead}>
                    <Text style={styles.sectionTitle}>📈 Tendencia de gol</Text>
                    <Text style={styles.trendPct}>{finalPct}%</Text>
                  </View>
                  <Muted style={{ fontSize: 11, marginBottom: 8 }}>
                    Probabilidad de al menos 1 gol a lo largo del partido (modelo Poisson).
                  </Muted>
                  <TrendChart values={curve} xLabels={["0'", "45'", "90'"]} />
                </Card>
              );
            })()}

            {/* Contenido premium: análisis + mercados (o paywall) */}
            {prediction.data.locked ? (
              <PaywallCard />
            ) : (
              <>
                {prediction.data.analysis ? (
                  <Card>
                    <Text style={styles.sectionTitle}>🧠 Análisis general</Text>
                    <Text style={styles.analysis}>{prediction.data.analysis}</Text>
                  </Card>
                ) : null}

                {prediction.data.markets && prediction.data.markets.length > 0 ? (
                  <View>
                    <Text style={[styles.sectionTitle, { marginBottom: 12 }]}>📊 Pronósticos</Text>
                    <MarketsList markets={prediction.data.markets} />
                    <Muted style={{ fontSize: 11, marginTop: 12, textAlign: 'center' }}>
                      Las probabilidades son estimadas por IA y pueden variar.
                    </Muted>
                  </View>
                ) : null}

                {!prediction.data.premium && prediction.data.freeRemaining != null ? (
                  <Text style={styles.freeNote}>
                    👁️ Te quedan {prediction.data.freeRemaining} pronósticos completos gratis hoy.
                  </Text>
                ) : null}
              </>
            )}

            {/* Forma, tendencias, historial y desglose del pronóstico (Premium; candado si es gratis) */}
            {match.data ? (
              <AdvancedAnalysis
                externalId={externalId}
                premium={!!prediction.data.premium}
                homeName={match.data.homeTeam.name}
                awayName={match.data.awayTeam.name}
              />
            ) : null}

            {/* Detalle del modelo (1X2, marcador, 2ª opinión) — básico, siempre visible */}
            <PredictionCard prediction={prediction.data} />

            <Muted style={{ fontSize: 11, textAlign: 'center', marginTop: 4 }}>
              Contenido informativo de análisis deportivo. No promovemos ni gestionamos apuestas. +18.
            </Muted>
          </>
        ) : (
          <Card><Empty>Sin predicción disponible.</Empty></Card>
        )}
      </ScrollView>
    </View>
  );
}

function Team({ team, fav }: { team: TeamT; fav: ReturnType<typeof useFavorites> }) {
  const on = fav.isFavoriteTeam(team.externalId);
  return (
    <View style={styles.team}>
      {team.logo ? <Image source={team.logo} style={styles.logo} /> : null}
      <Text style={styles.teamName} numberOfLines={2}>{team.name}</Text>
      {fav.enabled ? (
        <Pressable
          onPress={() => fav.toggleTeam(team)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={on ? `Quitar ${team.name} de favoritos` : `Marcar ${team.name} como favorito`}
          style={({ pressed }) => [styles.favBtn, on && styles.favBtnOn, pressed && { opacity: 0.7 }]}
        >
          <Ionicons name={on ? 'star' : 'star-outline'} size={13} color={on ? theme.colors.gold : theme.colors.muted} />
          <Text style={[styles.favText, on && { color: theme.colors.gold }]}>{on ? 'Favorito' : 'Seguir'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'transparent' },
  favBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  favBtnOn: { borderColor: theme.colors.gold },
  favText: { color: theme.colors.muted, fontSize: 11, fontWeight: '700' },
  confRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  confTitle: { color: theme.colors.text, fontSize: 16, fontWeight: '900', letterSpacing: 0.5 },
  predChip: { alignSelf: 'flex-start', marginTop: 4, backgroundColor: theme.colors.primaryDim, borderColor: theme.colors.primary, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  predChipText: { color: theme.colors.primary, fontSize: 12, fontWeight: '800' },
  divider: { height: 1, backgroundColor: theme.colors.border, marginVertical: 14 },
  trendHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  trendPct: { color: theme.colors.neural, fontSize: 22, fontWeight: '900' },
  status: { color: theme.colors.muted, fontSize: 12, textAlign: 'center', marginBottom: 12 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  team: { flex: 1, alignItems: 'center', gap: 8 },
  logo: { width: 56, height: 56 },
  teamName: { color: theme.colors.text, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  scoreMid: { alignItems: 'center', paddingHorizontal: 8 },
  score: { color: theme.colors.text, fontSize: 32, fontWeight: '800' },
  sectionTitle: { color: theme.colors.text, fontSize: 16, fontWeight: '700' },
  analysis: { color: theme.colors.text, fontSize: 14, lineHeight: 21, marginTop: 8 },
  freeNote: { color: theme.colors.gold, fontSize: 12, textAlign: 'center', fontWeight: '600' },
});
