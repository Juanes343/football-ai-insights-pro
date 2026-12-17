/**
 * Repara texto UTF-8 que llegó leído como Latin-1 ("Bayern MÃ¼nchen" → "Bayern München").
 * Solo actúa si ve las secuencias típicas, así que no toca texto que ya está bien.
 */
export function fixMojibake(s: string | null | undefined): string | null {
  if (s == null) return null;
  if (!/[ÃÂ][\u0080-¿]/.test(s)) return s;
  try {
    const fixed = Buffer.from(s, 'latin1').toString('utf8');
    return fixed.includes('�') ? s : fixed;
  } catch {
    return s;
  }
}
