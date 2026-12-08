// Conversões do PostHog para o Relatório completo (Tráfego Pago), em tempo real.
//
// POST { shareId, inicio, fim, campaigns: [{ key: 'meta:123' | 'google:456', name }], refresh? }
//
// - Valida o link do relatório como /api/traffic-report: get_shared_report(shareId) com
//   objective 'trafego_pago' e a configuração salva ligada a esse link. Só devolve dados
//   do projeto PostHog configurado para aquele cliente.
// - Conversão = pessoa única: count(DISTINCT person_id). Cada recorte (total, campanha,
//   funil, plataforma) sai da própria contagem; nada é somado.
// - Atribuição: properties.utm_campaign, com fallback para person.properties.$initial_utm_campaign
//   (o mesmo para utm_source). Valor normalizado (minúsculas, sem espaços nas pontas, '+' vira
//   espaço) e casado com o ID da campanha, o nome da campanha ou um apelido da configuração.
//   O que não casa vai para "outros" (outras origens / orgânico).
// - Período no fuso America/Bahia. Cache em memória de 60 s.
// - A chave POSTHOG_PERSONAL_API_KEY nunca sai daqui nem vai para log. Host só dos domínios
//   oficiais e project ID só da lista POSTHOG_ALLOWED_PROJECTS: a configuração fica numa
//   tabela editável pelo app, então ela sozinha não pode redirecionar a chave.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const TZ = "America/Bahia";
const OBJECTIVE = "trafego_pago";
const CACHE_TTL_MS = 60_000;
const MIN_REFRESH_MS = 10_000;
const MAX_RANGE_DAYS = 400;
const ALLOWED_HOSTS = new Set(["https://eu.posthog.com", "https://us.posthog.com", "https://app.posthog.com"]);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const CAMPAIGN_KEY = /^(meta|google):\d{1,30}$/;
const EVENT_NAME = /^[\w$.:\- ]{1,100}$/;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/* ───────────────────────────── Datas ───────────────────────────── */

function addDays(ymd: string, days: number) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const daysBetween = (start: string, end: string) =>
  Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);

function previousRange(start: string, end: string) {
  const length = daysBetween(start, end) + 1;
  const prevEnd = addDays(start, -1);
  return { start: addDays(prevEnd, -(length - 1)), end: prevEnd };
}

const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/* ─────────────────────────── Normalização ─────────────────────────── */

/** Mesma regra aplicada no HogQL: minúsculas, '+' (espaço na URL) vira espaço, pontas aparadas. */
export const normalizeUtm = (value: unknown) => String(value ?? "").replaceAll("+", " ").trim().toLowerCase();

type Campaign = { key: string; name: string };

/** valor de utm normalizado → chave da campanha. ID primeiro, depois apelidos, depois nome. */
export function buildCampaignLookup(campaigns: Campaign[], aliases: Record<string, string>) {
  const map = new Map<string, string>();
  for (const c of campaigns) map.set(c.key.split(":")[1], c.key);
  for (const [alias, key] of Object.entries(aliases || {})) {
    const value = normalizeUtm(alias);
    if (value && CAMPAIGN_KEY.test(key) && !map.has(value)) map.set(value, key);
  }
  for (const c of campaigns) {
    const value = normalizeUtm(c.name);
    if (value && !map.has(value)) map.set(value, c.key);
  }
  return map;
}

/* ─────────────────────────── Configuração ─────────────────────────── */

type Step = { label?: string; posthog?: string | null };
type SavedConfig = {
  id: string;
  shareId?: string | null;
  updatedAt?: string;
  audiences?: { id: string }[];
  funnels?: Record<string, Step[]>;
  campaignAudience?: Record<string, string>;
  conversionSource?: string;
  posthog?: { host?: string; projectId?: string; aliases?: Record<string, string> };
};

async function loadConfigForShare(shareId: string) {
  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || anonKey, { auth: { persistSession: false } });

  // Mesma validação do link público: RPC que aceita id ou slug.
  const { data: shares, error: shareError } = await createClient(url, anonKey, { auth: { persistSession: false } })
    .rpc("get_shared_report", { p_id: shareId });
  if (shareError) throw new Error("Não foi possível validar o link.");
  const share = Array.isArray(shares) ? shares[0] : null;
  if (!share || share.objective !== OBJECTIVE) throw new HttpError(404, "Relatório não encontrado.");

  const { data: rows, error } = await db.from("app_preferences").select("key,value").like("key", "%traffic_report_configs");
  if (error) throw new Error("Não foi possível ler a configuração do relatório.");
  for (const row of rows || []) {
    const configs = row.value && typeof row.value === "object" ? Object.values(row.value as Record<string, SavedConfig>) : [];
    const found = configs.find(c => c?.shareId === share.id);
    if (found) return found;
  }
  throw new HttpError(404, "A configuração deste relatório foi removida.");
}

function readPosthogSettings(config: SavedConfig) {
  if (config.conversionSource !== "posthog") throw new HttpError(409, "Este relatório não usa o PostHog como fonte de conversões.");
  const host = String(config.posthog?.host || "").replace(/\/+$/, "");
  const projectId = String(config.posthog?.projectId || "");
  const allowedProjects = (Deno.env.get("POSTHOG_ALLOWED_PROJECTS") || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!ALLOWED_HOSTS.has(host)) throw new HttpError(400, "Host do PostHog não permitido.");
  if (!/^\d+$/.test(projectId) || !allowedProjects.includes(projectId)) throw new HttpError(403, "Projeto do PostHog não liberado para relatórios.");

  const audiences = Array.isArray(config.audiences) ? config.audiences.map(a => a.id) : [];
  const funnelIds = audiences.length ? audiences : ["geral"];
  const events = [...new Set(funnelIds.flatMap(id => (config.funnels?.[id] || []).map(step => String(step?.posthog || "").trim())))]
    .filter(name => EVENT_NAME.test(name));
  if (!events.length) throw new HttpError(400, "Nenhum evento do PostHog configurado nos funis.");

  // Sem funis nomeados, toda campanha casada entra no funil único "geral".
  const campaignAudience: Record<string, string> = {};
  for (const [key, audience] of Object.entries(config.campaignAudience || {})) {
    if (CAMPAIGN_KEY.test(key) && audiences.includes(audience)) campaignAudience[key] = audience;
  }
  return { host, projectId, events, campaignAudience, singleFunnel: !audiences.length, aliases: config.posthog?.aliases || {} };
}

/* ───────────────────────────── Consulta ───────────────────────────── */

// Uma passada só: cada evento gera uma linha por recorte (arrayJoin) e cada recorte conta
// pessoas únicas. Recortes: total, outros, platform:<p>, campaign:<key>, aud:<a>,
// audp:<a>|<p>, assigned, assignedp:<p> e raw:<valor> (utm sem campanha, para diagnóstico).
const HOGQL = `
SELECT period, event, dim, count(DISTINCT person_id) AS persons
FROM (
  SELECT period, event, person_id,
    arrayJoin(arrayFilter(x -> x != '', [
      'total',
      if(ck = '', 'outros', ''),
      if(plat != '', concat('platform:', plat), ''),
      if(ck != '', concat('campaign:', ck), ''),
      if(aud != '', concat('aud:', aud), ''),
      if(aud != '' AND plat != '', concat('audp:', aud, '|', plat), ''),
      if(aud != '', 'assigned', ''),
      if(aud != '' AND plat != '', concat('assignedp:', plat), ''),
      if(ck = '' AND utm != '' AND period = 'cur', concat('raw:', src, ' · ', utm), '')
    ])) AS dim
  FROM (
    SELECT period, event, person_id, utm, src, ck,
      if({single_funnel} AND ck != '', 'geral', transform(ck, {aud_keys}, {aud_values}, '')) AS aud,
      multiIf(startsWith(ck, 'meta:'), 'meta', startsWith(ck, 'google:'), 'google', '') AS plat
    FROM (
      SELECT event, person_id, utm, src,
        if(day >= toDate({cur_start}), 'cur', 'prev') AS period,
        transform(utm, {utm_values}, {utm_keys}, '') AS ck
      FROM (
        SELECT event, person_id,
          toDate(toTimeZone(timestamp, '${TZ}')) AS day,
          lower(trim(replaceAll(coalesce(nullIf(properties.utm_campaign, ''), nullIf(person.properties.$initial_utm_campaign, ''), ''), '+', ' '))) AS utm,
          lower(trim(coalesce(nullIf(properties.utm_source, ''), nullIf(person.properties.$initial_utm_source, ''), ''))) AS src
        FROM events
        WHERE has({events}, event)
          AND timestamp >= toDateTime({lo}) AND timestamp < toDateTime({hi})
      )
      WHERE day >= toDate({prev_start}) AND day <= toDate({cur_end})
    )
  )
)
GROUP BY period, event, dim
LIMIT 10000`;

type Counts = Record<string, Record<string, number>>;

async function queryPosthog(settings: ReturnType<typeof readPosthogSettings>, lookup: Map<string, string>, range: { start: string; end: string }, prev: { start: string; end: string }) {
  const apiKey = Deno.env.get("POSTHOG_PERSONAL_API_KEY");
  if (!apiKey) throw new Error("Chave do PostHog não configurada.");
  // transform() não aceita listas vazias: um par sentinela mantém o tipo.
  const utmValues = [...lookup.keys(), "\u0000"];
  const utmKeys = [...lookup.values(), ""];
  const audKeys = [...Object.keys(settings.campaignAudience), "\u0000"];
  const audValues = [...Object.values(settings.campaignAudience), ""];
  const values = {
    events: settings.events,
    utm_values: utmValues,
    utm_keys: utmKeys,
    aud_keys: audKeys,
    aud_values: audValues,
    single_funnel: settings.singleFunnel,
    cur_start: range.start,
    cur_end: range.end,
    prev_start: prev.start,
    // Folga de um dia nas pontas: o filtro exato é pela data no fuso da Bahia.
    lo: `${addDays(prev.start, -1)} 00:00:00`,
    hi: `${addDays(range.end, 2)} 00:00:00`,
  };

  const res = await fetch(`${settings.host}/api/projects/${settings.projectId}/query/`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: HOGQL, values }, name: "relatorio-completo-conversoes" }),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    // Só status e mensagem do PostHog; nunca cabeçalhos ou a chave.
    console.error("[posthog-conversions] PostHog", res.status, String(detail?.detail || detail?.error || "").slice(0, 300));
    throw new Error(`O PostHog respondeu ${res.status}.`);
  }
  const body = await res.json();
  const current: Counts = {};
  const previous: Counts = {};
  const unmatched: Record<string, { value: string; persons: number }[]> = {};
  for (const [period, event, dim, persons] of body.results || []) {
    if (String(dim).startsWith("raw:")) {
      (unmatched[event] ||= []).push({ value: String(dim).slice(4), persons: Number(persons) });
      continue;
    }
    const target = period === "cur" ? current : previous;
    (target[event] ||= {})[dim] = Number(persons);
  }
  for (const list of Object.values(unmatched)) list.sort((a, b) => b.persons - a.persons).splice(15);
  return { current, previous, unmatched };
}

/* ───────────────────────────── Handler ───────────────────────────── */

const cache = new Map<string, { at: number; value: unknown }>();

async function sha(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}

function readBody(body: Record<string, unknown>) {
  const shareId = String(body.shareId || "");
  const start = String(body.inicio || "");
  const end = String(body.fim || "");
  if (!/^[a-z0-9-]{1,80}$/i.test(shareId)) throw new HttpError(400, "Link inválido.");
  if (!YMD.test(start) || !YMD.test(end) || start > end) throw new HttpError(400, "Período inválido.");
  if (end > todayIn(TZ)) throw new HttpError(400, "O período não pode terminar no futuro.");
  if (daysBetween(start, end) + 1 > MAX_RANGE_DAYS) throw new HttpError(400, `Escolha um período de até ${MAX_RANGE_DAYS} dias.`);
  const list = Array.isArray(body.campaigns) ? body.campaigns.slice(0, 1000) : [];
  const campaigns: Campaign[] = list
    .map((c: { key?: unknown; name?: unknown }) => ({ key: String(c?.key || ""), name: String(c?.name || "").slice(0, 300) }))
    .filter((c: Campaign) => CAMPAIGN_KEY.test(c.key));
  return { shareId, range: { start, end }, campaigns, refresh: body.refresh === true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "Método não permitido." });
  try {
    const input = readBody(await req.json().catch(() => ({})));
    const config = await loadConfigForShare(input.shareId);
    const settings = readPosthogSettings(config);
    // Campanhas dos funis entram mesmo sem gasto no período (a pessoa pode converter depois).
    const known = Object.keys(settings.campaignAudience).map(key => ({ key, name: "" }));
    const lookup = buildCampaignLookup([...input.campaigns, ...known], settings.aliases);
    const prev = previousRange(input.range.start, input.range.end);

    const cacheKey = await sha(JSON.stringify([config.id, config.updatedAt, input.range, [...lookup.entries()].sort()]));
    const hit = cache.get(cacheKey);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (hit && age < CACHE_TTL_MS && (!input.refresh || age < MIN_REFRESH_MS)) return json(200, hit.value);

    const counts = await queryPosthog(settings, lookup, input.range, prev);
    const value = {
      source: "posthog",
      timezone: TZ,
      range: input.range,
      previousRange: prev,
      events: settings.events,
      fetchedAt: new Date().toISOString(),
      ...counts,
    };
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
    cache.set(cacheKey, { at: Date.now(), value });
    return json(200, value);
  } catch (error) {
    if (error instanceof HttpError) return json(error.status, { error: error.message });
    console.error("[posthog-conversions]", error instanceof Error ? error.message : "erro");
    return json(502, { error: "Conversões indisponíveis no momento." });
  }
});
