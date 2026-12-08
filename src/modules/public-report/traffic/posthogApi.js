// Conversões do PostHog (Edge Function posthog-conversions do Supabase).
// A chave do PostHog fica só na função; aqui vai apenas o link do relatório e o período.

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export async function fetchPosthogConversions({ shareId, range, campaigns, refresh = false }) {
  if (!SUPABASE_URL || !ANON_KEY) throw new Error('Supabase não configurado.');
  const res = await fetch(`${SUPABASE_URL}/functions/v1/posthog-conversions`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ shareId, inicio: range.start, fim: range.end, campaigns, refresh }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}
