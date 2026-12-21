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
                <th scope="row" className="tr-x-name">
                  <span>{row.name}</span>
                  {row.active && <span className="tr-pill good tr-x-badge">Ativo</span>}
                </th>
                <td><PeriodCell period={row.period} /></td>
                <td>{fmtMoney(row.spend)}</td>
                {row.events.map(event => <td key={event.key}><EventCell count={event.count} cost={event.cost} /></td>)}
              </tr>
            ))}
            {!audience.rows.length && (
              <tr><td colSpan={3 + audience.events.length} className="tr-empty">Nenhum criativo com veiculação no período.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Criativos com veiculação no período por público (Comprador / Vendedor); os ativos hoje levam o selo "Ativo". */
export default function MetaTab({ data }) {
  const audiences = data.meta?.audiences || [];
  if (!audiences.length) return <div className="tr-table-box"><p className="tr-empty">Nenhum público configurado.</p></div>;
  return audiences.map(audience => <AudienceTable key={audience.id} audience={audience} />);
}
