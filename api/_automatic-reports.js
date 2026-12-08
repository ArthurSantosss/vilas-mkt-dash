import { getSupabase } from './_supabase-server.js';
import { getConfiguredAuth } from './_auth.js';

const META_BASE = 'https://graph.facebook.com/v22.0';

export function createReportStore(db = getSupabase(), email = getConfiguredAuth().authorizedEmail) {
  const prefixed = key => email ? `${email}_${key}` : key;
  const table = () => db.from('app_preferences');
  return {
    async get(key) {
      const { data, error } = await table().select('value').eq('key', prefixed(key)).maybeSingle();
      if (error) throw new Error('Não foi possível ler a configuração dos relatórios.');
      return data?.value ?? null;
    },
    async set(key, value) {
      const { error } = await table().upsert({ key: prefixed(key), value, updated_at: new Date().toISOString() });
      if (error) throw new Error('Não foi possível salvar a configuração ou o histórico dos relatórios.');
    },
    async agencies() {
      const saved = await this.get('account_agencies');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
      const { data, error } = await db.from('account_agencies').select('account_id,agency_name');
      if (error) throw new Error('Não foi possível consultar os vínculos das agências.');
      return Object.fromEntries((data || []).map(row => [row.account_id, row.agency_name]));
    },
  };
}

export async function metaRows(path, params, token, fetchImpl) {
  const rows = [];
  let after;
  for (let page = 0; page < 100; page++) {
    const url = new URL(`${META_BASE}/${path}`);
    for (const [key, value] of Object.entries({ ...params, limit: 100, ...(after ? { after } : {}) })) {
      url.searchParams.set(key, String(value));
    }
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const metaError = payload?.error || {};
      const code = Number(metaError.code);
      const subcode = Number(metaError.error_subcode);
      const message = String(metaError.message || '');
      const retryableCodes = new Set([3, 10, 102, 190, 200, 803]);
      const retryableSubcodes = new Set([458, 459, 460, 463, 464, 466, 467, 492]);
      const error = new Error(message || `Falha ao consultar dados do Meta Ads (HTTP ${res.status}).`);
      error.status = res.status;
      error.metaCode = code || null;
      error.retryableToken = res.status === 401 || retryableCodes.has(code) || retryableSubcodes.has(subcode)
        || /access token|session|permission|unsupported get request/i.test(message);
      throw error;
    }
    if (payload.error || !Array.isArray(payload.data)) throw new Error('Resposta inválida do Meta Ads.');
    rows.push(...payload.data);
    if (!payload.paging?.next) return rows;
    const next = payload.paging?.cursors?.after;
    if (!next || next === after) throw new Error('Não foi possível carregar todas as páginas do Meta Ads.');
    after = next;
  }
  throw new Error('A consulta excedeu o limite de páginas do Meta Ads.');
}

export async function metaRowsWithFallback(path, params, tokens, fetchImpl) {
  let lastError;
  for (const token of tokens) {
    try {
      return { rows: await metaRows(path, params, token, fetchImpl), token };
    } catch (error) {
      lastError = error;
      if (!error.retryableToken) throw error;
    }
  }
  const error = new Error('Nenhuma conexão Meta válida conseguiu acessar esta conta. Reconecte a conta ou revise os tokens das Business Managers em Configurações.');
  error.cause = lastError;
  throw error;
}
