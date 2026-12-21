import { fmtMoney } from '../../../shared/utils/trafficMetrics';
import { EventCell, PeriodCell, stageClass } from './ui';

function AudienceTable({ audience }) {
  return (
    <section className="tr-section">
      <h3 className="tr-subtitle tr-audience">{audience.label}</h3>
      <div className="tr-table-box">
        <table className="tr-x">
          <thead>
            <tr>
              <th className="h-navy">Conteúdo</th>
              <th className="h-navy">Período</th>
              <th className="h-navy">Investimento</th>
              {audience.events.map(event => <th key={event.key} className={stageClass(event.stage)}>{event.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {audience.rows.map(row => (
              <tr key={row.key}>
                <th scope="row" className="tr-x-name">{row.name}</th>
                <td><PeriodCell period={row.period} /></td>
                <td>{fmtMoney(row.spend)}</td>
                {row.events.map(event => <td key={event.key}><EventCell count={event.count} cost={event.cost} /></td>)}
              </tr>
            ))}
            {!audience.rows.length && (
              <tr><td colSpan={3 + audience.events.length} className="tr-empty">Nenhum criativo ativo.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Criativos ativos por público (Comprador / Vendedor), um evento por coluna. */
export default function MetaTab({ data }) {
  const audiences = data.meta?.audiences || [];
  if (!audiences.length) return <div className="tr-table-box"><p className="tr-empty">Nenhum público configurado.</p></div>;
  return audiences.map(audience => <AudienceTable key={audience.id} audience={audience} />);
}
