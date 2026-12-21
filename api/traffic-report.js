/* global process */

// Relatório completo (Tráfego Pago).
// Público (link do cliente, somente leitura):
//   GET ?shareId=…&secao=seguidores|google|meta&inicio=YYYY-MM-DD&fim=YYYY-MM-DD
//   GET ?shareId=…&secao=seguidores|meta&periodo=inicio      desde o 1º dia com gasto até ontem
// Plataforma (exige login):
//   GET  ?action=report&configId=…&secao=…&inicio=…&fim=…   relatório dentro do painel
//   GET  ?action=configs                                     lista as configurações
//   GET  ?action=options&meta=act_1&google=1234567890        campanhas, eventos e Instagram
//   POST ?action=save-config   { config }                    cria/atualiza
//   POST ?action=delete-config { id }
//   POST ?action=share         { id, slug }                  cria (ou devolve) o link do cliente
//
// As configurações ficam em app_preferences (chave traffic_report_configs). O link
// é uma linha comum de shared_reports com objective = 'trafego_pago'; o cliente só
// enxerga as contas gravadas na configuração ligada ao link.

import crypto from 'node:crypto';
import { getConfiguredAuth, isAuthenticatedRequest } from './_auth.js';
import { createReportStore } from './_automatic-reports.js';
import { getSupabase } from './_supabase-server.js';
import {
  YMD, addDays, daysBetween, todayIn, normalizeTrafficConfig,
  collectMetaLive, collectGoogleLive, collectOptions,
} from './_traffic-report-data.js';
import { TAB_IDS, sortAudiences, metaCreativeRows, followerColumn, googleEventColumns } from '../src/shared/utils/trafficLive.js';

export const TRAFFIC_OBJECTIVE = 'trafego_pago';
const CONFIGS_KEY = 'traffic_report_configs';
const MAX_RANGE_DAYS = 400;
const cache = new Map();
const CACHE_LIMIT = 200;

function readCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function writeCache(key, value, ttlMs) {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function clearCacheFor(configId) {
  for (const key of cache.keys()) if (key.startsWith(`${configId}|`)) cache.delete(key);
}

async function readConfigs(store) {
  const value = await store.get(CONFIGS_KEY);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function fetchShare(shareId) {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) throw new Error('Supabase não configurado no servidor.');
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/get_shared_report`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: shareId }),
  });
  if (!res.ok) throw new Error(`Supabase RPC ${res.status}: ${await res.text()}`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows[0] || null : null;
}

export function validateRange(inicio, fim, today) {
  if (!YMD.test(String(inicio || '')) || !YMD.test(String(fim || ''))) return 'Informe inicio e fim no formato AAAA-MM-DD.';
  if (inicio > fim) return 'A data de início precisa ser anterior à data de fim.';
  if (fim > today) return 'O período não pode terminar no futuro.';
  if (daysBetween(inicio, fim) + 1 > MAX_RANGE_DAYS) return `Escolha um período de até ${MAX_RANGE_DAYS} dias.`;
  return null;
}

/** Mantém só os campos conhecidos; o resto do JSON enviado é descartado. */
export function sanitizeSavedConfig(input, existing = null) {
  const normalized = normalizeTrafficConfig(input);
  return {
    id: existing?.id || String(input?.id || '') || crypto.randomUUID(),
    name: String(input?.name || '').trim().slice(0, 120) || 'Relatório sem nome',
    agency: String(input?.agency || '').trim().slice(0, 80) || null,
    shareId: existing?.shareId || null,
    ...normalized,
    updatedAt: new Date().toISOString(),
  };
}

const failuresOf = (accounts, platform) => accounts.filter(a => !a.ok).map(a => `${platform} ${a.name || a.id}: ${a.error}`);

/** Monta os dados de uma aba. Cada aba consulta só a plataforma que mostra. */
async function collectSection(config, section, { mode, range, today }) {
  if (section === 'google') {
    const google = await collectGoogleLive(config, range);
    return {
      window: { ...range, lifetime: false },
      failures: failuresOf(google.accounts, 'Google Ads'),
      google: {
        campaigns: google.campaigns.map(c => ({ id: c.id, name: c.name, spend: c.spend })),
        spend: google.spend,
        keywordNote: google.keywordNote,
        audiences: sortAudiences(config.audiences).map(audience => ({
          id: audience.id,
          label: audience.label,
          events: googleEventColumns(config.liveEvents.google[audience.id] || [], google.spend, google.totals,
            google.keywordRows, google.keywordCosts, google.primaryByName)
            .map(event => ({ ...event, found: google.primaryByName.has(event.key) })),
        })),
      },
    };
  }
  const meta = await collectMetaLive(config, section, { mode, range, today });
  const base = { window: meta.window, failures: failuresOf(meta.accounts, 'Meta') };
  if (section === 'seguidores') {
    // Só posts com veiculação no período (ativos ou não); ativos primeiro.
    const posts = meta.groups.filter(g => g.spend > 0).map(followerColumn).sort((a, b) => Number(b.active) - Number(a.active) || b.spend - a.spend);
    return { ...base, followers: { posts, note: meta.followsNote } };
  }
  return {
    ...base,
    meta: {
      audiences: sortAudiences(config.audiences).map(audience => ({
        id: audience.id,
        label: audience.label,
        events: config.liveEvents.meta[audience.id] || [],
        // Criativos com veiculação no período ou ativos hoje; ativos primeiro.
        rows: metaCreativeRows(meta.groups.filter(g => g.audience === audience.id && (g.spend > 0 || g.active)), config.liveEvents.meta[audience.id] || [])
          .sort((a, b) => Number(b.active) - Number(a.active) || b.spend - a.spend),
      })),
    },
  };
}

async function buildReport({ saved, section, mode, range, today, clientLabel, agency }) {
  const cacheKey = `${saved.id}|${saved.updatedAt}|${section}|${mode === 'inicio' ? `inicio|${today}` : `${range.start}|${range.end}`}`;
  const cached = readCache(cacheKey);
  if (cached) return cached;
  const config = normalizeTrafficConfig(saved);
  const data = await collectSection(config, section, { mode, range, today });
  const payload = {
    clientLabel,
    agency,
    section,
    mode,
    platforms: { meta: config.metaAccounts.length > 0, google: config.googleAccounts.length > 0 },
    ...data,
    fetchedAt: new Date().toISOString(),
  };
  // Períodos que tocam ontem/hoje (inclusive "desde o início até ontem") ainda mudam: cache de 5 min. Passado fechado: 1 hora.
  const recent = mode === 'inicio' || range.end >= addDays(today, -1);
  writeCache(cacheKey, payload, recent ? 5 * 60_000 : 60 * 60_000);
  return payload;
}

/** Aba e período pedidos. "periodo=inicio" só vale para Seguidores e Meta Ads. */
export function readRequest(query, today) {
  const section = TAB_IDS.includes(query.secao) ? query.secao : 'seguidores';
  if (query.periodo === 'inicio' && section !== 'google') {
    return { section, mode: 'inicio', range: { start: addDays(today, -1), end: addDays(today, -1) } };
  }
  const error = validateRange(query.inicio, query.fim, today);
  return error ? { error } : { section, mode: 'range', range: { start: query.inicio, end: query.fim } };
}

const slugify = (value) => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

async function createShare(db, config, requestedSlug) {
  const id = crypto.randomBytes(9).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 14).toLowerCase();
  const baseSlug = slugify(requestedSlug) || slugify(config.name) || id;
  const row = {
    id,
    owner_email: getConfiguredAuth().authorizedEmail || null,
    account_id: config.metaAccounts[0] || config.googleAccounts[0] || 'sem-conta',
    agency: config.agency,
    objective: TRAFFIC_OBJECTIVE,
    campaign_ids: null,
    client_label: config.name,
    public_slug: baseSlug,
  };
  let { error } = await db.from('shared_reports').insert(row);
  if (error?.code === '23505') ({ error } = await db.from('shared_reports').insert({ ...row, public_slug: `${baseSlug}-${id.slice(-4)}` }));
  if (error) throw new Error(`Não foi possível criar o link: ${error.message}`);
  const { data } = await db.from('shared_reports').select('id, public_slug').eq('id', id).maybeSingle();
  return data || { id, public_slug: row.public_slug };
}

async function handlePlatform(req, res, action) {
  if (!isAuthenticatedRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
  const store = createReportStore();
  const split = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);

  if (action === 'options') {
    return res.status(200).json(await collectOptions({ metaAccounts: split(req.query.meta), googleAccounts: split(req.query.google) }));
  }

  if (action === 'configs') {
    const configs = await readConfigs(store);
    const db = getSupabase();
    const shareIds = Object.values(configs).map(c => c.shareId).filter(Boolean);
    const { data: shares } = shareIds.length
      ? await db.from('shared_reports').select('id, public_slug').in('id', shareIds)
      : { data: [] };
    const byId = new Map((shares || []).map(s => [s.id, s]));
    const list = Object.values(configs)
      .map(c => ({ ...c, share: byId.get(c.shareId) || null }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return res.status(200).json({ configs: list });
  }

  if (action === 'report') {
    const configs = await readConfigs(store);
    const saved = configs[String(req.query.configId || '')];
    if (!saved) return res.status(404).json({ error: 'Configuração não encontrada.' });
    const today = todayIn();
    const { section, mode, range, error } = readRequest(req.query, today);
    if (error) return res.status(400).json({ error });
    const payload = await buildReport({ saved, section, mode, range, today, clientLabel: saved.name, agency: saved.agency });
    return res.status(200).json(payload);
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const configs = await readConfigs(store);

  if (action === 'save-config') {
    const existing = body.config?.id ? configs[body.config.id] : null;
    const saved = sanitizeSavedConfig(body.config, existing);
    if (!saved.metaAccounts.length && !saved.googleAccounts.length) return res.status(400).json({ error: 'Marque ao menos uma conta Meta ou Google.' });
    await store.set(CONFIGS_KEY, { ...configs, [saved.id]: saved });
    clearCacheFor(saved.id);
    if (saved.shareId) {
      await getSupabase().from('shared_reports')
        .update({ client_label: saved.name, agency: saved.agency, account_id: saved.metaAccounts[0] || saved.googleAccounts[0] || 'sem-conta' })
        .eq('id', saved.shareId);
    }
    return res.status(200).json({ config: saved });
  }

  if (action === 'delete-config') {
    const target = configs[body.id];
    if (!target) return res.status(404).json({ error: 'Configuração não encontrada.' });
    if (target.shareId) await getSupabase().from('shared_reports').delete().eq('id', target.shareId);
    const next = { ...configs };
    delete next[body.id];
    await store.set(CONFIGS_KEY, next);
    return res.status(200).json({ ok: true });
  }

  if (action === 'share') {
    const target = configs[body.id];
    if (!target) return res.status(404).json({ error: 'Configuração não encontrada.' });
    const db = getSupabase();
    if (target.shareId) {
      const { data } = await db.from('shared_reports').select('id, public_slug').eq('id', target.shareId).maybeSingle();
      if (data) return res.status(200).json({ share: data });
    }
    const share = await createShare(db, { ...target, ...normalizeTrafficConfig(target) }, body.slug);
    await store.set(CONFIGS_KEY, { ...configs, [target.id]: { ...target, shareId: share.id } });
    return res.status(200).json({ share });
  }

  return res.status(400).json({ error: 'Ação desconhecida.' });
}

async function handlePublic(req, res) {
  const shareId = String(req.query.shareId || '');
  if (!shareId) return res.status(400).json({ error: 'shareId obrigatório' });
  const today = todayIn();
  const { section, mode, range, error } = readRequest(req.query, today);
  if (error) return res.status(400).json({ error });

  const share = await fetchShare(shareId);
  if (!share || share.objective !== TRAFFIC_OBJECTIVE) return res.status(404).json({ error: 'Relatório não encontrado' });
  const saved = Object.values(await readConfigs(createReportStore())).find(c => c.shareId === share.id);
  if (!saved) return res.status(404).json({ error: 'A configuração deste relatório foi removida.' });

  const payload = await buildReport({
    saved, section, mode, range, today,
    clientLabel: saved.name || share.client_label, agency: saved.agency || share.agency,
  });
  return res.status(200).json(payload);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  req.query = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams.entries());
  try {
    const action = req.query.action;
    if (action) return await handlePlatform(req, res, action);
    if (req.method !== 'GET') return res.status(405).json({ error: 'Método não permitido' });
    return await handlePublic(req, res);
  } catch (error) {
    console.error('[traffic-report] Error:', error);
    return res.status(500).json({ error: 'Não foi possível montar o relatório.', details: String(error.message || error) });
  }
}
