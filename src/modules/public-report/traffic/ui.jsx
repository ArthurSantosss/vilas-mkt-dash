import { fmtDDMM, fmtInt, fmtMoney } from '../../../shared/utils/trafficMetrics';

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' };

// eslint-disable-next-line react-refresh/only-export-components
export const Icon = {
  Calendar: () => (
    <svg viewBox="0 0 24 24" className="tr-icon" aria-hidden="true" {...stroke}>
      <rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" />
    </svg>
  ),
  ChevronLeft: () => <svg viewBox="0 0 24 24" className="tr-icon" aria-hidden="true" {...stroke}><path d="M15 6l-6 6 6 6" /></svg>,
  ChevronRight: () => <svg viewBox="0 0 24 24" className="tr-icon" aria-hidden="true" {...stroke}><path d="M9 6l6 6-6 6" /></svg>,
  Info: () => (
    <svg viewBox="0 0 24 24" className="tr-icon" style={{ width: 14, height: 14, marginTop: 1 }} aria-hidden="true" {...stroke}>
      <circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.01" />
    </svg>
  ),
};

export function Segmented({ options, value, onChange, label }) {
  return (
    <div className="tr-seg" role="group" aria-label={label}>
      {options.map(option => (
        <button
          key={option.id}
          type="button"
          className={value === option.id ? 'is-active' : ''}
          aria-pressed={value === option.id}
          disabled={option.disabled}
          title={option.title}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Note({ children }) {
  if (!children) return null;
  return <p className="tr-note"><Icon.Info /><span>{children}</span></p>;
}

/** Classe do cabeçalho pela etapa do funil (só a cor distingue topo, meio e fundo). */
// eslint-disable-next-line react-refresh/only-export-components
export const stageClass = (stage) => (stage === 'fundo' ? 'h-bot' : stage === 'meio' ? 'h-mid' : stage === 'topo' ? 'h-top' : 'h-navy');

/** "DD/MM a DD/MM" com "N dias" embaixo. */
export function PeriodCell({ period, empty = 'sem gasto' }) {
  if (!period) return <span className="tr-muted">{empty}</span>;
  return (
    <div className="tr-stack">
      <span>{fmtDDMM(period.start)} a {fmtDDMM(period.end)}</span>
      <span className="tr-muted">{period.days} {period.days === 1 ? 'dia' : 'dias'}</span>
    </div>
  );
}

/** Quantidade em cima, custo por conversão embaixo. Zero = "sem conversão". */
export function EventCell({ count, cost }) {
  if (!count) return <span className="tr-muted">sem conversão</span>;
  return (
    <div className="tr-stack">
      <strong>{fmtInt(count)}</strong>
      <span className="tr-muted">{fmtMoney(cost)}</span>
    </div>
  );
}
