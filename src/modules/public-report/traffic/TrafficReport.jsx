import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { todayIn, rangeTouchesToday, fmtUpdatedAt } from '../../../shared/utils/trafficMetrics';
import { PERIOD_PRESETS, presetRange, readPeriod, periodQuery, supportsLifetime } from './period';
import DateRangePicker from './DateRangePicker';
import FollowersTab from './FollowersTab';
import GoogleTab from './GoogleTab';
import MetaTab from './MetaTab';
import { Segmented } from './ui';
import './traffic-report.css';

const TABS = [
  { id: 'seguidores', label: 'Seguidores', title: 'Seguidores · posts turbinados (Meta)', Component: FollowersTab, needs: 'meta' },
  { id: 'google', label: 'Google Ads', title: 'Google Ads · por evento', Component: GoogleTab, needs: 'google' },
  { id: 'meta', label: 'Meta Ads', title: 'Meta Ads · por criativo', Component: MetaTab, needs: 'meta' },
];

async function getJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`O servidor não respondeu como esperado (HTTP ${res.status}).`);
  }
  if (!res.ok) throw new Error(json.details ? `${json.error} ${json.details}` : json.error || `Erro HTTP ${res.status}`);
  return json;
}

/**
 * source: { shareKey } no link do cliente, ou { configId } dentro da plataforma.
 * embedded: dentro do painel (sem fundo de página inteira).
 */
export default function TrafficReport({ source, share = null, embedded = false, toolbar = null }) {
  const sourceKey = source.configId ? `config:${source.configId}` : `share:${source.shareKey}`;
  const [params, setParams] = useSearchParams();
  const today = todayIn();

  // As abas de cada plataforma só aparecem quando o relatório tem a conta (vem em todo payload).
  const [platforms, setPlatforms] = useState(null);
  const visibleTabs = TABS.filter(tab => !platforms || platforms[tab.needs]);
  const tabId = visibleTabs.some(t => t.id === params.get('aba')) ? params.get('aba') : visibleTabs[0]?.id || 'seguidores';
  const activeTab = TABS.find(t => t.id === tabId);

  const period = readPeriod(params, tabId, today);
  const live = period.mode === 'range' && rangeTouchesToday(period, today);
  const base = source.configId
    ? `action=report&configId=${encodeURIComponent(source.configId)}`
    : `shareId=${encodeURIComponent(source.shareKey)}`;

  const report = useQuery({
    queryKey: ['traffic-report', sourceKey, tabId, periodQuery(period)],
    queryFn: () => getJson(`/api/traffic-report?${base}&secao=${tabId}&${periodQuery(period)}`),
    staleTime: 60_000,
    // Período com hoje: busca de novo a cada 5 min (mesmo prazo do cache do servidor).
    refetchInterval: live ? 5 * 60_000 : false,
    retry: 1,
  });
  const data = report.data;
  const clientLabel = data?.clientLabel || share?.client_label || 'Consórcio Market';

  if (data?.platforms && (platforms?.meta !== data.platforms.meta || platforms?.google !== data.platforms.google)) {
    setPlatforms(data.platforms);
  }

  useEffect(() => {
    if (!embedded) document.title = `${clientLabel} · ${activeTab.label}`;
  }, [clientLabel, embedded, activeTab.label]);

  const withParams = (mutate) => {
    const next = new URLSearchParams(params);
    mutate(next);
    return next;
  };
  const setRange = (range) => setParams(withParams(next => {
    next.delete('periodo');
    next.set('inicio', range.start);
    next.set('fim', range.end);
  }));
  const setPreset = (id) => {
    if (id === 'inicio') {
      setParams(withParams(next => { next.delete('inicio'); next.delete('fim'); next.set('periodo', 'inicio'); }));
    } else {
      setRange(presetRange(id, today));
    }
  };
  const tabHref = (id) => `?${withParams(next => next.set('aba', id)).toString()}`;

  const presets = PERIOD_PRESETS.filter(p => !p.lifetime || supportsLifetime(tabId));
  const pickerValue = period.mode === 'range' ? period : { start: data?.window?.start || today, end: data?.window?.end || today };

  return (
    <div className={`tr${embedded ? ' tr-embedded' : ''}`}>
      <div className="tr-wrap">
        {toolbar && <div>{toolbar}</div>}
        <header className="tr-hero">
          <div>
            <h1 className="tr-client">{clientLabel}</h1>
            <p className="tr-hero-period">{activeTab.title}</p>
          </div>
        </header>

        <nav className="tr-tabs" aria-label="Abas do relatório">
          {visibleTabs.map(tab => (
            <Link key={tab.id} to={tabHref(tab.id)} className={`tr-tab${tab.id === tabId ? ' is-active' : ''}`} aria-current={tab.id === tabId ? 'page' : undefined}>
              {tab.label}
            </Link>
          ))}
        </nav>

        <div className="tr-controls">
          <Segmented label="Período" options={presets} value={period.preset} onChange={setPreset} />
          <DateRangePicker key={`${pickerValue.start}|${pickerValue.end}`} value={pickerValue} today={today} onApply={setRange} />
          <span className="tr-spacer" />
          {data?.fetchedAt && <span className="tr-badge">Atualizado em {fmtUpdatedAt(data.fetchedAt)}</span>}
        </div>

        {report.isLoading && <div className="tr-loading"><span className="tr-spin" />Buscando dados…</div>}
        {report.error && (
          <div className="tr-alert">
            <p>Não foi possível carregar o relatório: {report.error.message}</p>
            <button type="button" className="tr-btn" style={{ marginTop: 10 }} onClick={() => report.refetch()}>Tentar novamente</button>
          </div>
        )}
        {data?.failures?.length > 0 && (
          <div className="tr-alert">
            {data.failures.map(text => <p key={text}>Conta sem resposta: {text}</p>)}
          </div>
        )}

        {data && data.section === tabId && (
          <section className="tr-body">
            <activeTab.Component data={data} embedded={embedded} />
          </section>
        )}
      </div>
    </div>
  );
}
