// Cálculos puros do Relatório completo em 3 abas (Seguidores, Google Ads, Meta Ads).
// Sem rede e sem dependências: tudo aqui é coberto por tests/traffic-live.test.js.

export const STAGES = ['topo', 'meio', 'fundo'];
export const TAB_IDS = ['seguidores', 'google', 'meta'];

/**
 * Eventos padrão do relatório (Consórcio Market). Valem enquanto a configuração não
 * tiver os seus próprios; a tela de configuração grava a lista editada em liveEvents.
 * Meta: action_type do insight (custom.ID = conversão personalizada).
 * Google: nome exato da ação de conversão na API (é o nome do evento, não o rótulo da tela).
 */
export const DEFAULT_LIVE_EVENTS = {
  meta: {
    comprador: [
      { label: 'Simular compra', key: 'custom.1578159926966348', stage: 'topo' },
      { label: 'Cota no carrinho', key: 'custom.1503586791825245', stage: 'meio' },
      { label: 'Proposta enviada', key: 'custom.1781540386404787', stage: 'fundo' },
    ],
    vendedor: [
      { label: 'Clique em vender carta', key: 'custom.1048270594923619', stage: 'topo' },
      // Os dois eventos novos de meio de funil ainda não chegam por anúncio na Meta.
      { label: 'Clique em anunciar grátis', key: 'custom.1780648063223499', stage: 'meio' },
      { label: 'Carta publicada', key: 'custom.1480816700576107', stage: 'fundo' },
    ],
  },
  google: {
    comprador: [
      { label: 'Simular compra', key: 'Consórcio Market (web) simulator_cta_clicked', stage: 'topo' },
      { label: 'Cota no carrinho', key: 'Consórcio Market (web) cota_added_to_cart', stage: 'meio' },
      { label: 'Proposta enviada', key: 'Consórcio Market (web) proposal_submitted', stage: 'fundo' },
    ],
    vendedor: [
      { label: 'Clique em vender carta', key: 'Consórcio Market (web) sell_cta_clicked', stage: 'topo' },
      { label: 'Preenchimento manual', key: 'PH - preenchimento_manual_completed', stage: 'meio' },
      { label: 'Carta publicada', key: 'Consórcio Market (web) cota_listing_created', stage: 'fundo' },
    ],
  },
};

const MAX_EVENTS = 8;

function cleanEvents(list) {
  return (Array.isArray(list) ? list : [])
    .map(item => ({
      label: String(item?.label || '').trim().slice(0, 60),
      key: String(item?.key || '').trim().slice(0, 200),
      stage: STAGES.includes(item?.stage) ? item.stage : 'topo',
    }))
    .filter(item => item.key)
    .map(item => ({ ...item, label: item.label || item.key }))
    .slice(0, MAX_EVENTS);
}

const slug = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Chave dos eventos padrão de um público: pelo id ou, se o id for outro, pelo nome ("Comprador"). */
export function defaultEventsKey(audience) {
  const id = typeof audience === 'string' ? audience : audience?.id;
  if (DEFAULT_LIVE_EVENTS.meta[id]) return id;
  const label = slug(typeof audience === 'string' ? '' : audience?.label);
  return DEFAULT_LIVE_EVENTS.meta[label] ? label : null;
}

/** Comprador antes de Vendedor; outros públicos depois, na ordem da configuração. */
export function sortAudiences(audiences) {
  const rank = (a) => ({ comprador: 0, vendedor: 1 })[defaultEventsKey(a)] ?? 2;
  return [...audiences].sort((a, b) => rank(a) - rank(b));
}

/**
 * liveEvents salvo → { meta: { [público]: eventos }, google: {...} }. Sem nada salvo, usa o padrão.
 * audiences: ids ou { id, label }.
 */
export function normalizeLiveEvents(raw, audiences = ['comprador', 'vendedor']) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const out = {};
  for (const platform of ['meta', 'google']) {
    out[platform] = {};
    for (const audience of audiences) {
      const id = typeof audience === 'string' ? audience : audience.id;
      const saved = source?.[platform]?.[id];
      const fallbackKey = defaultEventsKey(audience);
      out[platform][id] = Array.isArray(saved)
        ? cleanEvents(saved)
        : cleanEvents(fallbackKey ? DEFAULT_LIVE_EVENTS[platform][fallbackKey] : []);
    }
  }
  return out;
}

/* ─────────────────────────── Datas ─────────────────────────── */

export function addDays(ymd, days) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const countDays = (start, end) => Math.round((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86_400_000) + 1;

/* ─────────────────────────── Números ─────────────────────────── */

const num = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** A atribuição data-driven do Google devolve frações: o relatório mostra inteiros. */
export const roundConversions = (value) => Math.round(num(value));

/** Célula de evento: quantidade e custo por conversão (investimento ÷ quantidade). Zero = "sem conversão". */
export function eventCell(spend, count) {
  const quantity = roundConversions(count);
  return { count: quantity, cost: quantity > 0 && Number.isFinite(spend) ? spend / quantity : null };
}

/* ─────────────────────────── Meta ─────────────────────────── */

/** "custom.123" é como a conversão personalizada aparece na configuração; no insight vem com prefixo. */
export function metaActionCount(actions, key) {
  if (!actions || !key) return 0;
  if (actions[key] != null) return num(actions[key]);
  const prefixed = `offsite_conversion.${key}`;
  return actions[prefixed] != null ? num(actions[prefixed]) : 0;
}

export function actionsToMap(list) {
  const map = {};
  for (const action of list || []) {
    if (!action?.action_type) continue;
    map[action.action_type] = (map[action.action_type] || 0) + num(action.value);
  }
  return map;
}

/**
 * Seguidores ganhos pelo anúncio: campo instagram_profile_follow do insight (nível de anúncio).
 * Dependendo da versão da API ele vem como número, como lista de ações ou dentro de actions.
 * null = a API não mandou nada (diferente de 0).
 */
export function profileFollowsFromRow(row) {
  if (!row) return null;
  const field = row.instagram_profile_follow;
  if (Array.isArray(field)) return field.reduce((sum, item) => sum + num(item?.value), 0);
  if (field !== undefined && field !== null && field !== '') return num(field);
  const fromActions = (row.actions || []).filter(a => /(^|\.)instagram_profile_follow$/.test(String(a?.action_type || '')));
  return fromActions.length ? fromActions.reduce((sum, a) => sum + num(a.value), 0) : null;
}

/**
 * Post turbinado: campanha "Post do Instagram: …", ou objetivo de cliques otimizado para
 * visitas ao perfil, ou marcada assim na configuração (override vence).
 */
export function isBoostedPostCampaign({ name, objective, optimizationGoals = [], override }) {
  if (typeof override === 'boolean') return override;
  if (/^post do instagram:/i.test(String(name || '').trim())) return true;
  const clicks = ['LINK_CLICKS', 'OUTCOME_TRAFFIC'].includes(String(objective || ''));
  return clicks && optimizationGoals.includes('VISIT_INSTAGRAM_PROFILE');
}

/**
 * Soma as linhas diárias por grupo (post ou criativo) e acha o primeiro dia com gasto.
 * ads: [{ id, groupKey, groupName, audience }]; daily: [{ ad_id, date_start, spend, actions, follows }].
 * window: { start, end, lifetime }. Na visão "desde o início" o período de cada grupo vai do
 * primeiro dia com gasto até o fim da janela (ontem), ou até o último dia com gasto se o grupo
 * não estiver mais ativo; com intervalo escolhido, é o intervalo. Grupo ativo = algum anúncio ativo.
 */
export function aggregateGroups(ads, daily, window) {
  const adById = new Map(ads.map(ad => [String(ad.id), ad]));
  const groups = new Map();
  for (const ad of ads) {
    if (!groups.has(ad.groupKey)) {
      groups.set(ad.groupKey, {
        key: ad.groupKey, name: ad.groupName, audience: ad.audience ?? null,
        spend: 0, actions: {}, follows: null, firstSpend: null, lastSpend: null, active: false, adIds: [],
      });
    }
    const group = groups.get(ad.groupKey);
    group.adIds.push(String(ad.id));
    if (ad.active) group.active = true;
  }
  for (const row of daily) {
    const ad = adById.get(String(row.ad_id));
    if (!ad) continue;
    const group = groups.get(ad.groupKey);
    const spend = num(row.spend);
    group.spend += spend;
    for (const [key, value] of Object.entries(row.actions || {})) group.actions[key] = (group.actions[key] || 0) + num(value);
    if (row.follows != null) group.follows = (group.follows ?? 0) + num(row.follows);
    if (spend > 0 && row.date_start && (!group.firstSpend || row.date_start < group.firstSpend)) group.firstSpend = row.date_start;
    if (spend > 0 && row.date_start && (!group.lastSpend || row.date_start > group.lastSpend)) group.lastSpend = row.date_start;
  }
  return [...groups.values()].map(group => {
    const start = window.lifetime ? group.firstSpend : window.start;
    const end = window.lifetime && !group.active && group.lastSpend ? group.lastSpend : window.end;
    const period = start && start <= end ? { start, end, days: countDays(start, end) } : null;
    return { ...group, period };
  }).sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name, 'pt-BR'));
}

/** Nome do criativo sem espaços repetidos: anúncios duplicados em vários conjuntos viram uma linha. */
export const creativeKey = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Linhas da aba Meta: um item por criativo, com as células dos eventos do público. */
export function metaCreativeRows(groups, events) {
  return groups.map(group => ({
    key: group.key,
    name: group.name,
    active: Boolean(group.active),
    period: group.period,
    spend: group.spend,
    events: events.map(event => ({ ...event, ...eventCell(group.spend, metaActionCount(group.actions, event.key)) })),
  }));
}

/** Coluna da aba Seguidores: investimento, seguidores e custo por seguidor. */
export function followerColumn(group) {
  const follows = group.follows == null ? null : roundConversions(group.follows);
  return {
    key: group.key,
    title: group.name,
    active: Boolean(group.active),
    period: group.period,
    spend: group.spend,
    follows,
    costPerFollower: follows > 0 ? group.spend / follows : null,
  };
}

/* ─────────────────────────── Google ─────────────────────────── */

/**
 * Ação primária: "Conversões". Secundária (fora da coluna Conversões): "Todas as conv.".
 * Ação que não veio na lista de conversion_action (ex.: importada e oculta): usa
 * "Conversões" e, se vier zerada, "Todas as conv.", para não sumir com o evento.
 */
export function pickGoogleValue(metrics, actionName, primaryByName) {
  const primary = primaryByName.get(actionName);
  if (primary === false) return num(metrics?.allConversions);
  if (primary === true) return num(metrics?.conversions);
  return num(metrics?.conversions) || num(metrics?.allConversions);
}

/** Soma por nome exato da ação: cópias "PH -" de uma ação (web) ficam de fora. */
export function sumGoogleConversions(rows, primaryByName) {
  const out = {};
  for (const row of rows || []) {
    const name = row.segments?.conversionActionName;
    if (!name) continue;
    out[name] = (out[name] || 0) + pickGoogleValue(row.metrics, name, primaryByName);
  }
  return out;
}

const MATCH_TYPES = { EXACT: 'Exata', PHRASE: 'Frase', BROAD: 'Ampla' };
export const matchTypeLabel = (type) => MATCH_TYPES[type] || type || '—';

/**
 * Palavras-chave ativas com menor custo por conversão do evento.
 * convRows: linhas de keyword_view segmentadas por ação; costByKeyword: Map(`adGroup~criterion` → custo).
 * Só entram palavras com ao menos 1 conversão depois do arredondamento.
 */
export function topKeywordsForEvent(convRows, costByKeyword, actionName, primaryByName, limit = 5) {
  const byKeyword = new Map();
  for (const row of convRows || []) {
    if (row.segments?.conversionActionName !== actionName) continue;
    const criterion = row.adGroupCriterion || {};
    if (criterion.status && criterion.status !== 'ENABLED') continue;
    const id = `${row.adGroup?.id}~${criterion.criterionId}`;
    const entry = byKeyword.get(id) || { id, text: criterion.keyword?.text || '—', matchType: criterion.keyword?.matchType || null, raw: 0 };
    entry.raw += pickGoogleValue(row.metrics, actionName, primaryByName);
    byKeyword.set(id, entry);
  }
  return [...byKeyword.values()]
    .map(entry => {
      const count = roundConversions(entry.raw);
      const spend = costByKeyword.get(entry.id) ?? 0;
      return { text: entry.text, matchType: entry.matchType, matchLabel: matchTypeLabel(entry.matchType), count, cost: count > 0 ? spend / count : null };
    })
    .filter(entry => entry.count > 0)
    .sort((a, b) => a.cost - b.cost || b.count - a.count || a.text.localeCompare(b.text, 'pt-BR'))
    .slice(0, limit);
}

/** Colunas da aba Google para um público: quantidade, custo e palavras-chave por evento. */
export function googleEventColumns(events, spend, totals, keywordRows, costByKeyword, primaryByName) {
  return events.map(event => ({
    ...event,
    ...eventCell(spend, totals[event.key] || 0),
    keywords: topKeywordsForEvent(keywordRows, costByKeyword, event.key, primaryByName),
  }));
}
