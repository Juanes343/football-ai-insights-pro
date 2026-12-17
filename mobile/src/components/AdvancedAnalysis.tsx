import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Card, Loading, Muted } from './ui';
import { PaywallCard } from './Paywall';
import { useAdvancedAnalysis, type FormItem, type TeamTrends } from '@/hooks/usePredictions';
import { theme } from '@/lib/theme';

const RESULT: Record<FormItem['result'], { label: string; color: string }> = {
  W: { label: 'G', color: theme.colors.green },
  D: { label: 'E', color: theme.colors.yellow },
  L: { label: 'P', color: theme.colors.red },
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Forma, tendencias, historial directo y desglose del pronóstico.
 * Gratis: tarjeta con candado. Premium: datos de /predictions/advanced.
 */
export function AdvancedAnalysis({
  externalId,
  premium,
  homeName,
  awayName,
}: {
  externalId: number;
  premium: boolean;
  homeName: string;
  awayName: string;
}) {
  const q = useAdvancedAnalysis(externalId, premium);

  if (!premium) {
    return (
      <PaywallCard
        title="📈 Análisis avanzado"
        subtitle={
          'Forma de los últimos 5 partidos, tendencias de cada equipo (goles, ambos marcan, +2.5, porterías a cero), ' +
          'historial entre ambos y cómo se construyó el pronóstico. Exclusivo de Premium.'
        }
      />
    );
  }
  if (q.isLoading) return <Loading label="Cargando análisis avanzado…" />;
  if (!q.data) {
    return (
      <Card>
        <Muted style={{ textAlign: 'center' }}>No se pudo cargar el análisis avanzado. Desliza para reintentar.</Muted>
      </Card>
    );
  }
  const a = q.data;

  return (
    <View style={{ gap: 16 }}>
      {/* Forma reciente */}
      <Card>
        <Text style={styles.title}>📈 Forma reciente</Text>
        <Muted style={styles.caption}>Últimos 5 partidos (más reciente a la izquierda). G ganó · E empató · P perdió</Muted>
        <FormRow name={homeName} items={a.form.home} />
        <FormRow name={awayName} items={a.form.away} />
      </Card>

      {/* Tendencias */}
      {a.trends.home || a.trends.away ? (
        <Card>
          <Text style={styles.title}>📊 Tendencias</Text>
          <Muted style={styles.caption}>Sobre sus últimos partidos jugados</Muted>
          <View style={styles.trHead}>
            <Text style={[styles.trLabel, { flex: 1.4 }]} />
            <Text style={styles.trTeam} numberOfLines={1}>{homeName}</Text>
            <Text style={styles.trTeam} numberOfLines={1}>{awayName}</Text>
          </View>
          <TrendRow label="Goles a favor (prom.)" h={a.trends.home} a={a.trends.away} f={(t) => t.avgGoalsFor.toFixed(1)} />
          <TrendRow label="Goles en contra (prom.)" h={a.trends.home} a={a.trends.away} f={(t) => t.avgGoalsAgainst.toFixed(1)} />
          <TrendRow label="Más de 2.5 goles" h={a.trends.home} a={a.trends.away} f={(t) => pct(t.over25)} />
          <TrendRow label="Ambos marcan" h={a.trends.home} a={a.trends.away} f={(t) => pct(t.btts)} />
          <TrendRow label="Portería a cero" h={a.trends.home} a={a.trends.away} f={(t) => pct(t.cleanSheets)} />
          <TrendRow label="Sin marcar" h={a.trends.home} a={a.trends.away} f={(t) => pct(t.failedToScore)} />
          <TrendRow label="Victorias" h={a.trends.home} a={a.trends.away} f={(t) => pct(t.wins)} />
          <Muted style={styles.caption}>
            Muestra: {a.trends.home?.matches ?? 0} y {a.trends.away?.matches ?? 0} partidos.
          </Muted>
        </Card>
      ) : null}

      {/* Historial directo */}
      {a.h2h.matches.length > 0 ? (
        <Card>
          <Text style={styles.title}>🤝 Historial entre ambos</Text>
          <View style={styles.h2hSummary}>
            <Summary value={a.h2h.homeWins} label={homeName} color={theme.colors.green} />
            <Summary value={a.h2h.draws} label="Empates" color={theme.colors.yellow} />
            <Summary value={a.h2h.awayWins} label={awayName} color={theme.colors.blue} />
          </View>
          {a.h2h.matches.map((m, i) => (
            <View key={i} style={styles.h2hRow}>
              <Text style={styles.h2hDate}>{m.date ? new Date(m.date).getFullYear() : ''}</Text>
              <Text style={styles.h2hText} numberOfLines={1}>
                {m.home} <Text style={{ fontWeight: '800' }}>{m.homeGoals}-{m.awayGoals}</Text> {m.away}
              </Text>
            </View>
          ))}
        </Card>
      ) : null}

      {/* Cómo se construyó el pronóstico */}
      {a.sources ? (
        <Card>
          <Text style={styles.title}>🧩 Cómo se construyó el pronóstico</Text>
          <Muted style={styles.caption}>Probabilidades de cada fuente: Local · Empate · Visitante</Muted>
          {a.sources.model ? (
            <SourceRow label="Nuestro modelo" h={a.sources.model.homeWinProb} d={a.sources.model.drawProb} a={a.sources.model.awayWinProb} />
          ) : null}
          {a.sources.api ? (
            <SourceRow label="Estadísticas API-Football" h={a.sources.api.homeWinProb} d={a.sources.api.drawProb} a={a.sources.api.awayWinProb} />
          ) : null}
          {a.sources.market ? (
            <SourceRow label="Consenso del mercado" h={a.sources.market.home} d={a.sources.market.draw} a={a.sources.market.away} />
          ) : null}
          {a.expectedGoals?.home != null && a.expectedGoals?.away != null ? (
            <Muted style={{ ...styles.caption, marginTop: 10 }}>
              Goles esperados: {a.expectedGoals.home.toFixed(1)} – {a.expectedGoals.away.toFixed(1)}
              {a.expectedGoals.mostLikelyScore ? ` · marcador más probable ${a.expectedGoals.mostLikelyScore}` : ''}
            </Muted>
          ) : null}
        </Card>
      ) : null}
    </View>
  );
}

function FormRow({ name, items }: { name: string; items: FormItem[] }) {
  return (
    <View style={styles.formRow}>
      <Text style={styles.formName} numberOfLines={1}>{name}</Text>
      <View style={styles.formChips}>
        {items.length === 0 ? <Muted style={{ fontSize: 12 }}>Sin datos</Muted> : null}
        {items.map((f, i) => (
          <View key={i} style={[styles.chip, { backgroundColor: RESULT[f.result].color + '26', borderColor: RESULT[f.result].color }]}>
            <Text style={[styles.chipLetter, { color: RESULT[f.result].color }]}>{RESULT[f.result].label}</Text>
            <Text style={styles.chipScore}>{f.goalsFor}-{f.goalsAgainst}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function TrendRow({
  label, h, a, f,
}: { label: string; h: TeamTrends | null; a: TeamTrends | null; f: (t: TeamTrends) => string }) {
  return (
    <View style={styles.trRow}>
      <Text style={[styles.trLabel, { flex: 1.4 }]}>{label}</Text>
      <Text style={styles.trVal}>{h ? f(h) : '—'}</Text>
      <Text style={styles.trVal}>{a ? f(a) : '—'}</Text>
    </View>
  );
}

function Summary({ value, label, color }: { value: number; label: string; color: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center' }}>
      <Text style={[styles.sumValue, { color }]}>{value}</Text>
      <Text style={styles.sumLabel} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function SourceRow({ label, h, d, a }: { label: string; h: number; d: number; a: number }) {
  return (
    <View style={{ marginTop: 10 }}>
      <View style={styles.srcHead}>
        <Ionicons name="ellipse" size={7} color={theme.colors.primary} />
        <Text style={styles.srcLabel}>{label}</Text>
        <Text style={styles.srcPct}>{pct(h)} · {pct(d)} · {pct(a)}</Text>
      </View>
      <View style={styles.bar}>
        <View style={{ flex: h, backgroundColor: theme.colors.green }} />
        <View style={{ flex: d, backgroundColor: theme.colors.yellow }} />
        <View style={{ flex: a, backgroundColor: theme.colors.blue }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { color: theme.colors.text, fontSize: 16, fontWeight: '800' },
  caption: { fontSize: 11, marginTop: 4 },
  formRow: { marginTop: 12, gap: 6 },
  formName: { color: theme.colors.text, fontSize: 13, fontWeight: '700' },
  formChips: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  chip: { alignItems: 'center', borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, minWidth: 44 },
  chipLetter: { fontSize: 13, fontWeight: '900' },
  chipScore: { color: theme.colors.muted, fontSize: 10, marginTop: 1 },
  trHead: { flexDirection: 'row', marginTop: 12, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  trTeam: { flex: 1, color: theme.colors.text, fontSize: 11, fontWeight: '800', textAlign: 'center' },
  trRow: { flexDirection: 'row', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  trLabel: { color: theme.colors.muted, fontSize: 12 },
  trVal: { flex: 1, color: theme.colors.text, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  h2hSummary: { flexDirection: 'row', marginTop: 12, marginBottom: 6 },
  sumValue: { fontSize: 22, fontWeight: '900' },
  sumLabel: { color: theme.colors.muted, fontSize: 11, marginTop: 2 },
  h2hRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, borderTopWidth: 1, borderTopColor: theme.colors.border },
  h2hDate: { color: theme.colors.muted, fontSize: 11, width: 34 },
  h2hText: { flex: 1, color: theme.colors.text, fontSize: 12 },
  srcHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 5 },
  srcLabel: { flex: 1, color: theme.colors.text, fontSize: 12, fontWeight: '700' },
  srcPct: { color: theme.colors.muted, fontSize: 11 },
  bar: { flexDirection: 'row', height: 7, borderRadius: 999, overflow: 'hidden' },
});
