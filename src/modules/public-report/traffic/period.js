// Período do Relatório completo. Na URL: ?periodo=inicio (desde o início até ontem)
// ou ?inicio=AAAA-MM-DD&fim=AAAA-MM-DD. Sem nada na URL, cada aba usa o seu padrão.
import { addDays, daysBetween } from '../../../shared/utils/trafficMetrics.js';

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 400;

/** Semana fechada de segunda a domingo, a última antes de hoje. */
export function lastWeekRange(today) {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = domingo
  const sunday = addDays(today, -(dow === 0 ? 7 : dow));
  return { start: addDays(sunday, -6), end: sunday };
}

export const PERIOD_PRESETS = [
  { id: 'inicio', label: 'Desde o início até ontem', lifetime: true },
  { id: 'semana', label: 'Última semana (seg–dom)' },
  { id: 'last7', label: 'Últimos 7 dias' },
];

export function presetRange(id, today) {
  if (id === 'semana') return lastWeekRange(today);
  if (id === 'last7') return { start: addDays(today, -7), end: addDays(today, -1) };
  return null;
}

/** Aba Google Ads não tem "desde o início": lá o padrão é a última semana fechada. */
export const supportsLifetime = (tabId) => tabId !== 'google';

/**
 * { mode: 'inicio' } ou { mode: 'range', start, end, preset }.
 * URL inválida ou vazia cai no padrão da aba.
 */
export function readPeriod(params, tabId, today) {
  const start = params.get('inicio');
  const end = params.get('fim');
  const lifetimeOk = supportsLifetime(tabId);
  if (params.get('periodo') === 'inicio' && lifetimeOk) return { mode: 'inicio', preset: 'inicio' };
  if (YMD.test(start || '') && YMD.test(end || '') && start <= end && end <= today && daysBetween(start, end) < MAX_DAYS) {
    const preset = PERIOD_PRESETS.find(p => {
      const r = presetRange(p.id, today);
      return r && r.start === start && r.end === end;
    })?.id || null;
    return { mode: 'range', start, end, preset };
  }
  if (lifetimeOk) return { mode: 'inicio', preset: 'inicio' };
  return { mode: 'range', ...lastWeekRange(today), preset: 'semana' };
}

export function periodQuery(period) {
  return period.mode === 'inicio' ? 'periodo=inicio' : `inicio=${period.start}&fim=${period.end}`;
}
