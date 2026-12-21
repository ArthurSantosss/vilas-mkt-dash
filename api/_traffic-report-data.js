// Coleta do Relatório completo (3 abas: Seguidores, Google Ads, Meta Ads). Tudo é lido
// ao vivo das APIs da Meta e do Google Ads para o intervalo pedido (ou "desde o início").
// Os cálculos puros ficam em src/shared/utils/trafficLive.js. As funções do Instagram no fim do
// arquivo são usadas pelo relatório do Instagram (_instagram-data.js).

import { normalizeAdAccountId } from './_meta-tokens.js';
import { metaGet, metaGetAll, resolveWorkingToken, listTokenCandidates, isRetryableTokenError } from './_meta-graph.js';
import { googleAdsSearch, readWithAuthorizedRoutes } from './google-ads-proxy.js';
import { describeGoogleAdsError } from './_google-ads-errors.js';
import {
  normalizeLiveEvents, actionsToMap, profileFollowsFromRow, isBoostedPostCampaign,
  aggregateGroups, creativeKey, sumGoogleConversions,
} from '../src/shared/utils/trafficLive.js';

const num = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const optionalNum = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(ymd, days) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function daysBetween(start, end) {
  return Math.round((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86_400_000);
}

/** Período anterior de mesmo tamanho, terminando no dia anterior ao início. */
export function previousRange({ start, end }) {
  const length = daysBetween(start, end) + 1;
  const prevEnd = addDays(start, -1);
  return { start: addDays(prevEnd, -(length - 1)), end: prevEnd };
}

export function todayIn(timeZone = 'America/Sao_Paulo', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function sanitizeKeyMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** Normaliza o JSON salvo em shared_reports.config. Campos ausentes viram vazios. */
export function normalizeTrafficConfig(raw, fallbackAccountId = null) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const metaAccounts = [...new Set((Array.isArray(config.metaAccounts) ? config.metaAccounts : [fallbackAccountId])
    .map(normalizeAdAccountId).filter(Boolean))];
  const googleAccounts = [...new Set((Array.isArray(config.googleAccounts) ? config.googleAccounts : [])
    .map(id => String(id || '').replace(/-/g, '')).filter(id => /^\d{10}$/.test(id)))];
  const audiences = (Array.isArray(config.audiences) ? config.audiences : [])
    .filter(item => item && typeof item.id === 'string' && item.id.trim())
    .map(item => ({ id: item.id.trim(), label: String(item.label || item.id).trim() }));
  const rawFunnels = sanitizeKeyMap(config.funnels);
  const funnelIds = audiences.length ? audiences.map(a => a.id) : ['geral'];
  const funnels = Object.fromEntries(funnelIds.map(id => [id, (Array.isArray(rawFunnels[id]) ? rawFunnels[id] : [])
    .slice(0, 3)
    .map(step => ({
      label: String(step?.label || '').trim(),
      meta: String(step?.meta || '').trim() || null,
      google: String(step?.google || '').trim() || null,
      metaLabel: String(step?.metaLabel || '').trim() || null,
      googleLabel: String(step?.googleLabel || '').trim() || null,
      posthog: POSTHOG_EVENT.test(String(step?.posthog || '').trim()) ? String(step.posthog).trim() : null,
    }))]));
  return {
    metaAccounts,
    googleAccounts,
    instagramUserId: /^\d+$/.test(String(config.instagramUserId || '')) ? String(config.instagramUserId) : null,
    audiences,
    funnels,
    campaignAudience: sanitizeKeyMap(config.campaignAudience),
    boostedOverride: sanitizeKeyMap(config.boostedOverride),
    // Eventos das abas Google Ads e Meta Ads, por público. Sem nada salvo, vale o padrão.
    liveEvents: normalizeLiveEvents(config.liveEvents, audiences.length ? audiences : ['geral']),
    // Campanhas da aba Google Ads ("google:ID"). Vazio = todas com veiculação no período.
    googleCampaigns: [...new Set((Array.isArray(config.googleCampaigns) ? config.googleCampaigns : [])
      .map(String).filter(key => /^google:\d{1,30}$/.test(key)))],
    ...normalizeConversionSource(config),
  };
}

/* ─────────────────────── Fonte das conversões ─────────────────────── */

export const POSTHOG_HOSTS = ['https://eu.posthog.com', 'https://us.posthog.com'];
const POSTHOG_EVENT = /^[\w$.:\- ]{1,100}$/;
const CAMPAIGN_KEY = /^(meta|google):\d{1,30}$/;

/**
 * 'meta' (padrão): conversões das próprias plataformas (Meta e Google Ads).
 * 'posthog': conversões = pessoas únicas no PostHog, lidas pela Edge Function posthog-conversions.
 * aliases: valor de utm_campaign → campanha, para UTMs que não são o ID nem o nome.
 */
function normalizeConversionSource(config) {
  const raw = config.posthog && typeof config.posthog === 'object' ? config.posthog : {};
  const host = String(raw.host || '').replace(/\/+$/, '');
  const aliases = Object.fromEntries(Object.entries(sanitizeKeyMap(raw.aliases))
    .map(([alias, key]) => [String(alias).replaceAll('+', ' ').trim().toLowerCase().slice(0, 200), String(key)])
    .filter(([alias, key]) => alias && CAMPAIGN_KEY.test(key)));
  return {
    conversionSource: config.conversionSource === 'posthog' ? 'posthog' : 'meta',
    posthog: {
      host: POSTHOG_HOSTS.includes(host) ? host : POSTHOG_HOSTS[0],
      projectId: /^\d{1,12}$/.test(String(raw.projectId || '')) ? String(raw.projectId) : '',
      aliases,
    },
  };
}

/* ───────────────────────────── Meta ───────────────────────────── */

function metaTimeRange({ start, end }) {
  return JSON.stringify({ since: start, until: end });
}

/**
 * Detecção antiga (usada só nas opções da configuração): campanha criada a partir de um
 * post (boosted_object_id) e que não é cópia de outra campanha.
 */
export function isBoostedCampaign(meta) {
  if (!meta?.boosted_object_id) return false;
  return !meta.source_campaign_id || String(meta.source_campaign_id) === '0';
}

async function fetchMetaCampaignMeta(accountId, token) {
  try {
    return await metaGetAll(`/${accountId}/campaigns`, {
      fields: 'id,name,objective,start_time,boosted_object_id,source_campaign_id',
      limit: 500,
    }, token, 10);
  } catch (error) {
    if (isRetryableTokenError(error)) throw error;
    // Se o campo boosted_object_id não for aceito, segue sem detecção automática.
    return metaGetAll(`/${accountId}/campaigns`, { fields: 'id,name,objective,start_time', limit: 500 }, token, 10);
  }
}

// Sem filtro explícito a API esconde arquivados: a aba Seguidores precisa de posts já encerrados.
const AD_STATUSES = ['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'ARCHIVED', 'IN_PROCESS', 'WITH_ISSUES', 'DISAPPROVED', 'PENDING_REVIEW', 'PREAPPROVED', 'PENDING_BILLING_INFO'];

/** ACTIVE = anúncio, conjunto e campanha veiculando hoje. onlyActive: só esses. */
async function fetchAds(accountId, token, onlyActive) {
  return metaGetAll(`/${accountId}/ads`, {
    fields: 'id,name,campaign_id,effective_status,adset{optimization_goal}',
    effective_status: JSON.stringify(onlyActive ? ['ACTIVE'] : AD_STATUSES),
    limit: 200,
  }, token, 20);
}

const META_AD_CHUNK = 50;

/**
 * Linhas diárias por anúncio na janela. Por dia porque a visão "desde o início" precisa do
 * primeiro dia com gasto de cada post/criativo; as contagens se somam sem distorção.
 * withFollows: pede instagram_profile_follow. Se a API recusar o campo, segue sem ele e avisa.
 */
async function fetchDailyAdRows(accountId, adIds, window, token, withFollows) {
  const rows = [];
  let followsError = null;
  for (let i = 0; i < adIds.length; i += META_AD_CHUNK) {
    const base = {
      level: 'ad',
      time_increment: 1,
      time_range: metaTimeRange(window),
      filtering: JSON.stringify([{ field: 'ad.id', operator: 'IN', value: adIds.slice(i, i + META_AD_CHUNK) }]),
      limit: 500,
    };
    let data = null;
    if (withFollows && !followsError) {
      try {
        data = await metaGetAll(`/${accountId}/insights`, { ...base, fields: 'ad_id,spend,actions,instagram_profile_follow' }, token);
      } catch (error) {
        if (isRetryableTokenError(error)) throw error;
        followsError = error.message;
      }
    }
    const followsOk = Boolean(data);
    if (!data) data = await metaGetAll(`/${accountId}/insights`, { ...base, fields: 'ad_id,spend,actions' }, token);
    for (const row of data) {
      rows.push({
        ad_id: String(row.ad_id),
        date_start: row.date_start,
        spend: row.spend,
        actions: actionsToMap(row.actions),
        // A Meta omite métricas zeradas: com o campo aceito, ausência vale 0.
        follows: followsOk ? (profileFollowsFromRow(row) ?? 0) : null,
      });
    }
  }
  return { rows, followsError };
}

const ymdOf = (iso) => (iso ? todayIn(undefined, new Date(iso)) : null);

/** Janela da consulta: o intervalo escolhido, ou do início da campanha mais antiga até ontem. */
function windowFor(mode, range, campaigns, today) {
  if (mode !== 'inicio') return { start: range.start, end: range.end, lifetime: false };
  const end = addDays(today, -1);
  const oldest = addDays(today, -1095); // a API de insights só volta 37 meses
  const starts = campaigns.map(c => ymdOf(c.start_time)).filter(Boolean).sort();
  const start = starts[0] && starts[0] > oldest ? starts[0] : oldest;
  return { start, end, lifetime: true };
}

/**
 * Coleta da Meta para as abas Seguidores (posts turbinados) e Meta Ads (por criativo).
 * Devolve os grupos já somados; a forma final de cada aba sai de src/shared/utils/trafficLive.js.
 */
export async function collectMetaLive(config, section, { mode, range, today }) {
  const result = { accounts: [], groups: [], followsNote: null, window: null };
  const ads = [];
  const daily = [];
  const audienceIds = new Set(config.audiences.map(a => a.id));
  await Promise.all(config.metaAccounts.map(async (accountId) => {
    try {
      const { token, accountName } = await resolveWorkingToken(accountId);
      const [campaignMeta, activeAds] = await Promise.all([fetchMetaCampaignMeta(accountId, token), fetchAds(accountId, token, false)]);
      const campaignById = new Map(campaignMeta.map(c => [String(c.id), c]));
      const goals = new Map();
      for (const ad of activeAds) {
        const id = String(ad.campaign_id);
        if (!goals.has(id)) goals.set(id, new Set());
        if (ad.adset?.optimization_goal) goals.get(id).add(ad.adset.optimization_goal);
      }
      const boosted = (id) => {
        const campaign = campaignById.get(id) || {};
        return isBoostedPostCampaign({
          name: campaign.name, objective: campaign.objective,
          optimizationGoals: [...(goals.get(id) || [])], override: config.boostedOverride[`meta:${id}`],
        });
      };
      const picked = [];
      for (const ad of activeAds) {
        const campaignId = String(ad.campaign_id);
        const campaign = campaignById.get(campaignId) || {};
        if (section === 'seguidores') {
          if (!boosted(campaignId)) continue;
          // Todos os posts com veiculação no período; os ativos hoje ganham o selo "Ativo".
          picked.push({ id: String(ad.id), groupKey: `meta:${campaignId}`, groupName: campaign.name || `Campanha ${campaignId}`, campaignId, active: ad.effective_status === 'ACTIVE' });
        } else {
          const audience = config.campaignAudience[`meta:${campaignId}`];
          if (boosted(campaignId) || !audienceIds.has(audience)) continue;
          const name = String(ad.name || `Anúncio ${ad.id}`).trim().replace(/\s+/g, ' ');
          picked.push({ id: String(ad.id), groupKey: `${audience}|${creativeKey(name)}`, groupName: name, audience, campaignId, active: ad.effective_status === 'ACTIVE' });
        }
      }
      const campaigns = [...new Set(picked.map(ad => ad.campaignId))].map(id => campaignById.get(id)).filter(Boolean);
      const window = windowFor(mode, range, campaigns, today);
      result.window = result.window && result.window.start < window.start ? result.window : window;
      ads.push(...picked);
      if (picked.length && window.start <= window.end) {
        const { rows, followsError } = await fetchDailyAdRows(accountId, picked.map(ad => ad.id), window, token, section === 'seguidores');
        daily.push(...rows);
        if (followsError) result.followsNote = `A Meta não liberou instagram_profile_follow: ${followsError}`;
      }
      result.accounts.push({ id: accountId, name: accountName, ok: true });
    } catch (error) {
      result.accounts.push({ id: accountId, name: null, ok: false, error: error.message });
    }
  }));
  const window = result.window || windowFor(mode, range, [], today);
  result.window = window;
  result.groups = aggregateGroups(ads, daily, window);
  return result;
}

/* ──────────────────────────── Google ──────────────────────────── */

const micros = (value) => num(value) / 1_000_000;
const gaqlRange = ({ start, end }) => `segments.date BETWEEN '${start}' AND '${end}'`;
// Contas grandes passam dos 20s padrão.
const REPORT_SEARCH = { timeoutMs: 45_000, timeoutRetries: 1 };

async function fetchConversionActions(customerId, token, loginCustomerId) {
  const payload = await googleAdsSearch(customerId, `
    SELECT conversion_action.name, conversion_action.include_in_conversions_metric, conversion_action.status
    FROM conversion_action WHERE conversion_action.status != 'REMOVED'`, token, loginCustomerId, REPORT_SEARCH);
  return (payload.results || []).map(row => ({
    name: row.conversionAction?.name,
    primary: row.conversionAction?.includeInConversionsMetric !== false,
  })).filter(item => item.name);
}

const campaignIdsOf = (keys) => keys.map(key => String(key).replace(/^google:/, '')).filter(id => /^\d+$/.test(id));

async function fetchGoogleLiveAccount(customerId, config, range, token, loginCustomerId) {
  const where = gaqlRange(range);
  const actions = await fetchConversionActions(customerId, token, loginCustomerId);
  const primaryByName = new Map(actions.map(a => [a.name, a.primary]));
  const configured = campaignIdsOf(config.googleCampaigns);
  const onlyConfigured = configured.length ? ` AND campaign.id IN (${configured.join(',')})` : '';
  const [spendRows, nameRows] = await Promise.all([
    googleAdsSearch(customerId, `
      SELECT campaign.id, campaign.name, metrics.cost_micros
      FROM campaign WHERE ${where}${onlyConfigured} AND metrics.impressions > 0`, token, loginCustomerId, REPORT_SEARCH),
    configured.length
      ? googleAdsSearch(customerId, `SELECT campaign.id, campaign.name FROM campaign WHERE campaign.id IN (${configured.join(',')})`, token, loginCustomerId, REPORT_SEARCH)
      : Promise.resolve({ results: [] }),
  ]);
  const campaigns = new Map();
  for (const row of nameRows.results || []) campaigns.set(String(row.campaign?.id), { id: String(row.campaign?.id), name: row.campaign?.name, spend: 0 });
  for (const row of spendRows.results || []) {
    const id = String(row.campaign?.id);
    const entry = campaigns.get(id) || { id, name: row.campaign?.name, spend: 0 };
    entry.spend += micros(row.metrics?.costMicros);
    campaigns.set(id, entry);
  }
  const ids = [...campaigns.keys()];
  if (!ids.length) return { campaigns: [], conversions: [], keywordRows: [], keywordCosts: [], primaryByName, keywordError: null };
  const inIds = `campaign.id IN (${ids.join(',')})`;
  const [conversions, keywordConversions, keywordCosts] = await Promise.all([
    googleAdsSearch(customerId, `
      SELECT campaign.id, segments.conversion_action_name, metrics.conversions, metrics.all_conversions
      FROM campaign WHERE ${where} AND ${inIds} AND metrics.all_conversions > 0`, token, loginCustomerId, REPORT_SEARCH),
    settle(googleAdsSearch(customerId, `
      SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text,
        ad_group_criterion.keyword.match_type, ad_group_criterion.status,
        segments.conversion_action_name, metrics.conversions, metrics.all_conversions
      FROM keyword_view
      WHERE ${where} AND ${inIds} AND ad_group_criterion.status = 'ENABLED' AND ad_group.status = 'ENABLED'
        AND metrics.all_conversions > 0`, token, loginCustomerId, REPORT_SEARCH)),
    settle(googleAdsSearch(customerId, `
      SELECT ad_group.id, ad_group_criterion.criterion_id, metrics.cost_micros
      FROM keyword_view
      WHERE ${where} AND ${inIds} AND ad_group_criterion.status = 'ENABLED' AND metrics.cost_micros > 0`, token, loginCustomerId, REPORT_SEARCH)),
  ]);
  return {
    campaigns: [...campaigns.values()],
    conversions: conversions.results || [],
    keywordRows: keywordConversions.value?.results || [],
    keywordCosts: (keywordCosts.value?.results || []).map(row => [`${row.adGroup?.id}~${row.adGroupCriterion?.criterionId}`, micros(row.metrics?.costMicros)]),
    primaryByName,
    keywordError: keywordConversions.error || keywordCosts.error || null,
  };
}

/** Aba Google Ads: campanha(s) da configuração (ou todas com veiculação), por evento e público. */
export async function collectGoogleLive(config, range) {
  const result = { accounts: [], campaigns: [], spend: 0, totals: {}, keywordRows: [], keywordCosts: new Map(), primaryByName: new Map(), keywordNote: null };
  await Promise.all(config.googleAccounts.map(async (customerId) => {
    try {
      const data = await readWithAuthorizedRoutes({ customerId }, async (token, account) => ({
        ...(await fetchGoogleLiveAccount(customerId, config, range, token, account.loginCustomerId)),
        name: account.name || null,
      }));
      result.campaigns.push(...data.campaigns);
      result.keywordRows.push(...data.keywordRows);
      for (const [key, cost] of data.keywordCosts) result.keywordCosts.set(key, (result.keywordCosts.get(key) || 0) + cost);
      for (const [name, primary] of data.primaryByName) result.primaryByName.set(name, primary);
      for (const [name, value] of Object.entries(sumGoogleConversions(data.conversions, data.primaryByName))) {
        result.totals[name] = (result.totals[name] || 0) + value;
      }
      if (data.keywordError) result.keywordNote = `Palavras-chave indisponíveis: ${data.keywordError}`;
      result.accounts.push({ id: customerId, name: data.name, ok: true });
    } catch (error) {
      result.accounts.push({ id: customerId, name: null, ok: false, error: describeGoogleAdsError(error).message });
    }
  }));
  result.spend = result.campaigns.reduce((sum, c) => sum + c.spend, 0);
  return result;
}

/* ─────────────────────────── Instagram ─────────────────────────── */

export const unix = (ymd, endOfDay = false) => Math.floor(new Date(`${ymd}T${endOfDay ? '23:59:59' : '00:00:00'}-03:00`).getTime() / 1000);

export async function resolveInstagramToken(igUserId, metaAccounts) {
  const candidates = await listTokenCandidates(metaAccounts[0] || null);
  let lastError;
  for (const token of candidates) {
    try {
      const profile = await metaGet(`/${igUserId}`, { fields: 'username,followers_count' }, token);
      return { token, profile };
    } catch (error) {
      lastError = error;
      if (!isRetryableTokenError(error)) throw error;
    }
  }
  const error = new Error('Nenhum token Meta tem acesso a esta conta do Instagram (permissões instagram_basic e instagram_manage_insights).');
  error.cause = lastError;
  throw error;
}

/** follower_count por dia: a API só devolve os últimos 30 dias, sem incluir hoje. */
export async function fetchFollowerGains(igUserId, range, token, today) {
  const oldest = addDays(today, -30);
  const yesterday = addDays(today, -1);
  if (range.start < oldest) {
    return { value: null, note: 'A API do Instagram só libera seguidores por dia dos últimos 30 dias.' };
  }
  const end = range.end > yesterday ? yesterday : range.end;
  if (end < range.start) {
    return { value: null, note: 'Seguidores do dia de hoje ainda não foram liberados pela API do Instagram.' };
  }
  const data = await metaGet(`/${igUserId}/insights`, {
    metric: 'follower_count',
    period: 'day',
    since: unix(range.start),
    until: unix(addDays(end, 1)),
  }, token);
  const values = data.data?.[0]?.values || [];
  if (!values.length) return { value: null, note: 'O Instagram não devolveu seguidores para este período.' };
  const value = values.reduce((sum, item) => sum + num(item.value), 0);
  return { value, note: end !== range.end ? 'Hoje ainda não entra: o Instagram libera os seguidores do dia no dia seguinte.' : null };
}

/**
 * Métrica do perfil somada no período (total_value, em blocos de 30 dias). Cada uma é lida
 * sozinha: o Instagram tirou algumas da API (ex.: website_clicks), e a recusa de uma não
 * pode derrubar as outras.
 */
export async function fetchAccountMetric(igUserId, metric, range, token) {
  let total = 0;
  let start = range.start;
  while (start <= range.end) {
    const chunkEnd = addDays(start, 29) < range.end ? addDays(start, 29) : range.end;
    const data = await metaGet(`/${igUserId}/insights`, {
      metric,
      metric_type: 'total_value',
      period: 'day',
      since: unix(start),
      until: unix(chunkEnd, true),
    }, token);
    const item = (data.data || []).find(entry => entry.name === metric);
    if (!item) throw new Error(`o Instagram não devolveu ${metric}`);
    total += num(item.total_value?.value);
    start = addDays(chunkEnd, 1);
  }
  return total;
}

const MEDIA_METRICS = ['reach', 'views', 'saved', 'shares', 'likes', 'comments'];
const REELS_METRICS = ['ig_reels_avg_watch_time', 'reels_skip_rate'];

export async function fetchMediaInsights(mediaId, isReel, token) {
  let metrics = isReel ? [...MEDIA_METRICS, ...REELS_METRICS] : [...MEDIA_METRICS];
  // Métricas recusadas para um tipo de mídia saem da lista e o resto é lido.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const data = await metaGet(`/${mediaId}/insights`, { metric: metrics.join(',') }, token);
      return Object.fromEntries((data.data || []).map(item => [item.name, optionalNum(item.values?.[0]?.value ?? item.total_value?.value)]));
    } catch (error) {
      const message = String(error.message || '');
      const rejected = metrics.find(metric => message.includes(metric));
      if (!rejected) return {};
      metrics = metrics.filter(metric => metric !== rejected);
      if (!metrics.length) return {};
    }
  }
  return {};
}

export async function fetchPosts(igUserId, range, token) {
  const startTs = unix(range.start);
  const endTs = unix(range.end, true);
  const media = [];
  let page = await metaGet(`/${igUserId}/media`, {
    fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,media_url,thumbnail_url',
    limit: 50,
  }, token);
  for (let pages = 0; pages < 20; pages += 1) {
    let reachedOlder = false;
    for (const item of page.data || []) {
      const ts = Math.floor(new Date(item.timestamp).getTime() / 1000);
      if (ts < startTs) { reachedOlder = true; break; }
      if (ts <= endTs) media.push(item);
    }
    if (reachedOlder || !page.paging?.next) break;
    const next = new URL(page.paging.next);
    next.searchParams.delete('access_token');
    page = await metaGet(next.toString(), {}, token);
  }

  const posts = [];
  for (let i = 0; i < media.length; i += 5) {
    const chunk = media.slice(i, i + 5);
    const insights = await Promise.all(chunk.map(item => fetchMediaInsights(item.id, item.media_product_type === 'REELS', token)));
    chunk.forEach((item, index) => {
      const data = insights[index];
      posts.push({
        id: item.id,
        caption: item.caption || '',
        permalink: item.permalink || null,
        timestamp: item.timestamp,
        productType: item.media_product_type || null,
        mediaType: item.media_type || null,
        thumbnail: item.thumbnail_url || (item.media_type === 'VIDEO' ? null : item.media_url) || null,
        reach: data.reach ?? null,
        views: data.views ?? null,
        likes: data.likes ?? optionalNum(item.like_count),
        comments: data.comments ?? optionalNum(item.comments_count),
        saves: data.saved ?? null,
        shares: data.shares ?? null,
        avgWatchTimeMs: data.ig_reels_avg_watch_time ?? null,
        skipRate: data.reels_skip_rate ?? null,
      });
    });
  }
  return posts;
}

export async function settle(promise) {
  try { return { value: await promise, error: null }; } catch (error) { return { value: null, error: error.message }; }
}

/* ───────────────────── Opções para a configuração ───────────────────── */

/** Nome do evento do pixel na regra da conversão personalizada (quando houver). */
export function customConversionEvent(rule) {
  try {
    const text = typeof rule === 'string' ? rule : JSON.stringify(rule || {});
    return JSON.stringify(JSON.parse(text)).match(/"event":\{"eq":"([^"]+)"/)?.[1] || null;
  } catch {
    return null;
  }
}

export async function collectOptions({ metaAccounts = [], googleAccounts = [] }) {
  const since = addDays(todayIn(), -90);
  const range = { start: since, end: todayIn() };
  const meta = await Promise.all(metaAccounts.map(normalizeAdAccountId).filter(Boolean).map(async (accountId) => {
    try {
      const { token, accountName } = await resolveWorkingToken(accountId);
      const [campaignRows, accountRows, customConversions, campaignMeta, pages] = await Promise.all([
        metaGetAll(`/${accountId}/insights`, { level: 'campaign', time_range: metaTimeRange(range), fields: 'campaign_id,campaign_name,spend', limit: 500 }, token),
        metaGet(`/${accountId}/insights`, { level: 'account', time_range: metaTimeRange(range), fields: 'actions' }, token),
        metaGetAll(`/${accountId}/customconversions`, { fields: 'id,name,is_archived,rule', limit: 200 }, token, 5).catch(() => []),
        fetchMetaCampaignMeta(accountId, token).catch(() => []),
        metaGetAll('/me/accounts', { fields: 'name,instagram_business_account{id,username}', limit: 100 }, token, 5).catch(() => []),
      ]);
      const actionCounts = new Map((accountRows.data?.[0]?.actions || []).map(action => [action.action_type, num(action.value)]));
      const boostedIds = new Set(campaignMeta.filter(c => isBoostedCampaign(c) || isBoostedPostCampaign({ name: c.name, objective: c.objective })).map(c => String(c.id)));
      return {
        accountId,
        name: accountName,
        campaigns: campaignRows.map(row => ({ id: String(row.campaign_id), key: `meta:${row.campaign_id}`, name: row.campaign_name, spend: num(row.spend), boosted: boostedIds.has(String(row.campaign_id)) })),
        // Conversões personalizadas aparecem mesmo sem disparo recente (ex.: recém-criadas).
        customConversions: customConversions.map(conversion => {
          const key = `offsite_conversion.custom.${conversion.id}`;
          return {
            key,
            label: conversion.name || key,
            eventName: customConversionEvent(conversion.rule),
            archived: Boolean(conversion.is_archived),
            count: actionCounts.get(key) || 0,
          };
        }).sort((a, b) => Number(a.archived) - Number(b.archived) || b.count - a.count || a.label.localeCompare(b.label, 'pt-BR')),
        events: [...actionCounts.entries()]
          .filter(([key]) => !key.startsWith('offsite_conversion.custom.'))
          .map(([key, count]) => ({ key, label: key, count }))
          .sort((a, b) => b.count - a.count),
        instagramAccounts: pages.map(page => page.instagram_business_account).filter(Boolean)
          .map(ig => ({ id: String(ig.id), username: ig.username || ig.id })),
      };
    } catch (error) {
      return { accountId, error: error.message, campaigns: [], customConversions: [], events: [], instagramAccounts: [] };
    }
  }));

  const google = await Promise.all(googleAccounts.map(id => String(id).replace(/-/g, '')).filter(id => /^\d{10}$/.test(id)).map(async (customerId) => {
    try {
      return await readWithAuthorizedRoutes({ customerId }, async (token, account) => {
        const [campaigns, actions] = await Promise.all([
          googleAdsSearch(customerId, `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, metrics.cost_micros FROM campaign WHERE ${gaqlRange(range)} AND metrics.impressions > 0`, token, account.loginCustomerId),
          fetchConversionActions(customerId, token, account.loginCustomerId),
        ]);
        return {
          accountId: customerId,
          name: account.name || customerId,
          campaigns: (campaigns.results || []).map(row => ({ id: String(row.campaign.id), key: `google:${row.campaign.id}`, name: row.campaign.name, channelType: row.campaign.advertisingChannelType, spend: micros(row.metrics?.costMicros) })),
          events: actions.map(a => ({ key: a.name, label: a.primary ? a.name : `${a.name} (secundária)` })),
        };
      });
    } catch (error) {
      return { accountId: customerId, error: describeGoogleAdsError(error).message, campaigns: [], events: [] };
    }
  }));

  const igSeen = new Map();
  for (const account of meta) for (const ig of account.instagramAccounts || []) igSeen.set(ig.id, ig);
  return { meta, google, instagramAccounts: [...igSeen.values()] };
}
