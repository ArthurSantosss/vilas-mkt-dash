import { fmtDDMM, fmtInt, fmtMoney } from '../../../shared/utils/trafficMetrics';
import { Note, stageClass } from './ui';

function Keywords({ list }) {
  if (!list?.length) return <span className="tr-muted">—</span>;
  return (
    <ol className="tr-kw">
      {list.map(kw => (
        <li key={`${kw.text}|${kw.matchType}`}>
          <span className="tr-kw-text">{kw.text}</span>
          <span className="tr-muted">{fmtInt(kw.count)} · {fmtMoney(kw.cost)} · {kw.matchLabel}</span>
        </li>
      ))}
    </ol>
  );
}

/** Campanha de pesquisa por evento: uma coluna por evento, agrupadas em Comprador e Vendedor. */
export default function GoogleTab({ data, embedded }) {
  const google = data.google;
  const groups = (google?.audiences || []).filter(a => a.events.length);
  const events = groups.flatMap(a => a.events.map(event => ({ ...event, audience: a.id })));
  const campaignName = google?.campaigns?.length ? google.campaigns.map(c => c.name).join(' + ') : '—';
  const missing = events.filter(event => !event.found);
  const rows = [
    { label: 'Quantidade', render: event => (event.count ? fmtInt(event.count) : <span className="tr-muted">sem conversão</span>) },
    { label: 'Custo por conversão', render: event => (event.count ? fmtMoney(event.cost) : <span className="tr-muted">sem conversão</span>) },
    { label: 'Palavras-chave com menor custo por conversão', render: event => <Keywords list={event.keywords} /> },
  ];

  return (
    <>
      <div className="tr-grid tr-grid-3">
        <div className="tr-card"><p className="tr-label">Campanha</p><p className="tr-mid tr-wrap-text">{campaignName}</p></div>
        <div className="tr-card"><p className="tr-label">Período</p><p className="tr-mid">{fmtDDMM(data.window.start)} a {fmtDDMM(data.window.end)}</p></div>
        <div className="tr-card"><p className="tr-label">Investimento no período</p><p className="tr-mid">{fmtMoney(google?.spend)}</p></div>
      </div>

      <div className="tr-table-box tr-section">
        <table className="tr-x">
          <thead>
            <tr>
              <th className="h-navy" rowSpan={2}>Indicador</th>
              {groups.map(group => (
                <th key={group.id} className="h-navy tr-x-group" colSpan={group.events.length}>Eventos do {group.label.toLowerCase()}</th>
              ))}
            </tr>
            <tr>
              {events.map(event => <th key={`${event.audience}|${event.key}`} className={stageClass(event.stage)}>{event.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {events.map(event => <td key={`${event.audience}|${event.key}`}>{row.render(event)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Note>{google?.keywordNote}</Note>
      {embedded && missing.length > 0 && (
        <Note>Ação não encontrada na conta do Google Ads (confira o nome na configuração): {missing.map(e => e.key).join(' · ')}</Note>
      )}
    </>
  );
}
