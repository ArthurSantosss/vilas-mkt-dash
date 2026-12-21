import { fmtInt, fmtMoney } from '../../../shared/utils/trafficMetrics';
import { Note, PeriodCell } from './ui';

/** Posts turbinados com veiculação no período, lado a lado; os ativos hoje levam o selo "Ativo". */
export default function FollowersTab({ data }) {
  const posts = data.followers?.posts || [];
  if (!posts.length) {
    return <div className="tr-table-box"><p className="tr-empty">Nenhum post turbinado com veiculação no período.</p></div>;
  }
  const rows = [
    { label: 'Período', render: post => <PeriodCell period={post.period} /> },
    { label: 'Investimento total', render: post => fmtMoney(post.spend) },
    { label: 'Seguidores ganhos', render: post => fmtInt(post.follows) },
    { label: 'Custo por seguidor', strong: true, render: post => fmtMoney(post.costPerFollower) },
  ];
  return (
    <>
      <div className="tr-table-box">
        <table className="tr-x">
          <thead>
            <tr>
              <th className="h-navy">Indicador</th>
              {posts.map(post => (
                <th key={post.key} className="h-navy tr-x-post">
                  <span>{post.title}</span>
                  {post.active && <span className="tr-pill good">Ativo</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.label} className={row.strong ? 'is-strong' : undefined}>
                <th scope="row">{row.label}</th>
                {posts.map(post => <td key={post.key}>{row.render(post)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Note>{data.followers?.note}</Note>
    </>
  );
}
