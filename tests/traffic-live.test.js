import test from 'node:test';
import assert from 'node:assert/strict';
import {
  profileFollowsFromRow, followerColumn, aggregateGroups, creativeKey, metaCreativeRows, metaActionCount,
  isBoostedPostCampaign, roundConversions, eventCell, sumGoogleConversions, pickGoogleValue,
  topKeywordsForEvent, googleEventColumns, normalizeLiveEvents, DEFAULT_LIVE_EVENTS,
} from '../src/shared/utils/trafficLive.js';
import { normalizeTrafficConfig } from '../api/_traffic-report-data.js';
import { readRequest } from '../api/traffic-report.js';
import { lastWeekRange, readPeriod } from '../src/modules/public-report/traffic/period.js';

/* ───────────── Seguidores: instagram_profile_follow ───────────── */

test('instagram_profile_follow: número, lista de ações ou dentro de actions', () => {
  assert.equal(profileFollowsFromRow({ instagram_profile_follow: '12' }), 12);
  assert.equal(profileFollowsFromRow({ instagram_profile_follow: [{ action_type: 'instagram_profile_follow', value: '3' }, { value: '2' }] }), 5);
  assert.equal(profileFollowsFromRow({ actions: [{ action_type: 'onsite_conversion.instagram_profile_follow', value: '4' }, { action_type: 'link_click', value: '9' }] }), 4);
  assert.equal(profileFollowsFromRow({ instagram_profile_follow: 0 }), 0);
  assert.equal(profileFollowsFromRow({ actions: [{ action_type: 'link_click', value: '9' }] }), null);
});

test('custo por seguidor = investimento ÷ seguidores; sem seguidores fica vazio', () => {
  const col = followerColumn({ key: 'meta:1', name: 'Post do Instagram: Oi', period: null, spend: 120, follows: 40 });
  assert.equal(col.follows, 40);
  assert.equal(col.costPerFollower, 3);
  assert.equal(followerColumn({ key: 'k', name: 'x', spend: 50, follows: 0 }).costPerFollower, null);
  assert.equal(followerColumn({ key: 'k', name: 'x', spend: 50, follows: null }).follows, null);
});

test('post turbinado: nome, objetivo + otimização, ou marcação na configuração', () => {
  assert.equal(isBoostedPostCampaign({ name: 'Post do Instagram: Venda sua carta' }), true);
  assert.equal(isBoostedPostCampaign({ name: 'CM Vendedor', objective: 'LINK_CLICKS', optimizationGoals: ['VISIT_INSTAGRAM_PROFILE'] }), true);
  assert.equal(isBoostedPostCampaign({ name: 'CM Vendedor', objective: 'LINK_CLICKS', optimizationGoals: ['LINK_CLICKS'] }), false);
  assert.equal(isBoostedPostCampaign({ name: 'Post do Instagram: x', override: false }), false);
  assert.equal(isBoostedPostCampaign({ name: 'Conversão', override: true }), true);
});

test('desde o início: soma por post e período do 1º dia com gasto até ontem', () => {
  const ads = [
    { id: '1', groupKey: 'meta:10', groupName: 'Post do Instagram: A', active: true },
    { id: '2', groupKey: 'meta:10', groupName: 'Post do Instagram: A', active: false },
  ];
  const daily = [
    { ad_id: '1', date_start: '2026-12-01', spend: '0', actions: {}, follows: 0 },
    { ad_id: '1', date_start: '2026-12-02', spend: '10.5', actions: {}, follows: 3 },
    { ad_id: '2', date_start: '2026-12-05', spend: '9.5', actions: {}, follows: 2 },
  ];
  const [post] = aggregateGroups(ads, daily, { start: '2026-11-01', end: '2026-12-20', lifetime: true });
  assert.equal(post.spend, 20);
  assert.equal(post.follows, 5);
  assert.deepEqual(post.period, { start: '2026-12-02', end: '2026-12-20', days: 19 });
  const col = followerColumn(post);
  assert.equal(col.costPerFollower, 4);

  const [ranged] = aggregateGroups(ads, daily, { start: '2026-12-01', end: '2026-12-07', lifetime: false });
  assert.deepEqual(ranged.period, { start: '2026-12-01', end: '2026-12-07', days: 7 });
});

/* ───────────── Meta: agrupamento por criativo ───────────── */

test('anúncios com o mesmo nome em conjuntos diferentes viram um criativo', () => {
  const key = (name) => `vendedor|${creativeKey(name)}`;
  const ads = [
    { id: '1', groupKey: key('Vídeo carta  parada'), groupName: 'Vídeo carta parada', audience: 'vendedor' },
    { id: '2', groupKey: key('vídeo carta parada '), groupName: 'vídeo carta parada', audience: 'vendedor' },
    { id: '3', groupKey: key('Estático 01'), groupName: 'Estático 01', audience: 'vendedor' },
  ];
  const daily = [
    { ad_id: '1', date_start: '2026-12-10', spend: '30', actions: { 'offsite_conversion.custom.1048270594923619': 6 } },
    { ad_id: '2', date_start: '2026-12-08', spend: '20', actions: { 'offsite_conversion.custom.1048270594923619': 4, 'offsite_conversion.custom.1480816700576107': 1 } },
    { ad_id: '3', date_start: '2026-12-12', spend: '5', actions: {} },
  ];
  const groups = aggregateGroups(ads, daily, { start: '2026-11-01', end: '2026-12-20', lifetime: true });
  assert.equal(groups.length, 2);
  const [video, estatico] = metaCreativeRows(groups, DEFAULT_LIVE_EVENTS.meta.vendedor);
  assert.equal(video.spend, 50);
  assert.equal(video.period.start, '2026-12-08');
  assert.deepEqual(video.events.map(e => [e.label, e.count, e.cost]), [
    ['Clique em vender carta', 10, 5],
    ['Clique em anunciar grátis', 0, null],
    ['Carta publicada', 1, 50],
  ]);
  assert.equal(estatico.events.every(e => e.count === 0 && e.cost === null), true);
});

test('custom.ID casa com offsite_conversion.custom.ID do insight', () => {
  assert.equal(metaActionCount({ 'offsite_conversion.custom.1': 3 }, 'custom.1'), 3);
  assert.equal(metaActionCount({ 'custom.1': 2 }, 'custom.1'), 2);
  assert.equal(metaActionCount({}, 'custom.1'), 0);
});

/* ───────────── Google: arredondamento e custo por evento ───────────── */

test('data-driven arredonda para inteiro; custo = investimento ÷ quantidade arredondada', () => {
  assert.equal(roundConversions(2.49), 2);
  assert.equal(roundConversions(2.5), 3);
  assert.deepEqual(eventCell(300, 2.6), { count: 3, cost: 100 });
  assert.deepEqual(eventCell(300, 0.4), { count: 0, cost: null });
});

test('primária usa conversions, secundária usa all_conversions, desconhecida não zera', () => {
  const primary = new Map([['A', true], ['PH - extrato_leitura_concluida', false]]);
  assert.equal(pickGoogleValue({ conversions: 2, allConversions: 5 }, 'A', primary), 2);
  assert.equal(pickGoogleValue({ conversions: 0, allConversions: 5 }, 'PH - extrato_leitura_concluida', primary), 5);
  assert.equal(pickGoogleValue({ conversions: 0, allConversions: 4 }, 'Outra', primary), 4);
});

test('soma por nome exato: cópia PH - da ação (web) não duplica', () => {
  const rows = [
    { segments: { conversionActionName: 'Consórcio Market (web) simulator_cta_clicked' }, metrics: { conversions: 3.4 } },
    { segments: { conversionActionName: 'PH - simulator_cta_clicked' }, metrics: { conversions: 3.4 } },
    { segments: { conversionActionName: 'Consórcio Market (web) simulator_cta_clicked' }, metrics: { conversions: 1.3 } },
  ];
  const totals = sumGoogleConversions(rows, new Map());
  const [simular] = googleEventColumns(DEFAULT_LIVE_EVENTS.google.comprador.slice(0, 1), 470, totals, [], new Map(), new Map());
  assert.equal(simular.count, 5);
  assert.equal(simular.cost, 94);
});

test('palavras-chave ativas com menor custo por conversão do evento (até 5)', () => {
  const action = 'Consórcio Market (web) cota_listing_created';
  const kw = (adGroup, id, text, matchType, conversions, status = 'ENABLED', name = action) => ({
    adGroup: { id: adGroup },
    adGroupCriterion: { criterionId: id, status, keyword: { text, matchType } },
    segments: { conversionActionName: name },
    metrics: { conversions },
  });
  const rows = [
    kw(1, 11, 'vender carta contemplada', 'PHRASE', 2.2),
    kw(1, 12, 'vender consórcio', 'EXACT', 1),
    kw(2, 21, 'carta de crédito', 'BROAD', 0.3),
    kw(2, 22, 'pausada', 'EXACT', 4, 'PAUSED'),
    kw(1, 11, 'vender carta contemplada', 'PHRASE', 9, 'ENABLED', 'Outra ação'),
  ];
  const costs = new Map([['1~11', 60], ['1~12', 25], ['2~21', 5], ['2~22', 1]]);
  const top = topKeywordsForEvent(rows, costs, action, new Map());
  assert.deepEqual(top.map(k => [k.text, k.count, k.cost, k.matchLabel]), [
    ['vender consórcio', 1, 25, 'Exata'],
    ['vender carta contemplada', 2, 30, 'Frase'],
  ]);
});

/* ───────────── Configuração e período ───────────── */

test('eventos padrão do vendedor no Google trazem Preenchimento manual, sem Leitura de extrato', () => {
  const config = normalizeTrafficConfig({ metaAccounts: ['act_1036091609039870'], audiences: [{ id: 'comprador', label: 'Comprador' }, { id: 'vendedor', label: 'Vendedor' }] });
  assert.deepEqual(config.liveEvents.google.vendedor.map(e => e.label), ['Clique em vender carta', 'Preenchimento manual', 'Carta publicada']);
  assert.equal(config.liveEvents.meta.vendedor[1].key, 'custom.1780648063223499');
  assert.deepEqual(config.googleCampaigns, []);
  const edited = normalizeLiveEvents({ meta: { vendedor: [{ label: 'Novo', key: 'custom.9', stage: 'meio' }, { label: 'sem chave' }] } });
  assert.deepEqual(edited.meta.vendedor, [{ label: 'Novo', key: 'custom.9', stage: 'meio' }]);
  assert.equal(edited.meta.comprador.length, 3);
});

test('URL: desde o início só nas abas da Meta; Google cai na semana seg–dom', () => {
  assert.deepEqual(lastWeekRange('2026-12-21'), { start: '2026-12-14', end: '2026-12-20' }); // segunda
  assert.deepEqual(lastWeekRange('2026-12-20'), { start: '2026-12-07', end: '2026-12-13' }); // domingo
  const today = '2026-12-21';
  assert.equal(readPeriod(new URLSearchParams(''), 'seguidores', today).mode, 'inicio');
  assert.deepEqual(readPeriod(new URLSearchParams('periodo=inicio'), 'google', today), { mode: 'range', start: '2026-12-14', end: '2026-12-20', preset: 'semana' });
  assert.equal(readRequest({ secao: 'meta', periodo: 'inicio' }, today).mode, 'inicio');
  assert.ok(readRequest({ secao: 'google', periodo: 'inicio' }, today).error);
  assert.deepEqual(readRequest({ secao: 'google', inicio: '2026-12-14', fim: '2026-12-20' }, today).range, { start: '2026-12-14', end: '2026-12-20' });
});

test('eventos padrão casam pelo nome quando o id do público é outro; Comprador vem primeiro', async () => {
  const { sortAudiences } = await import('../src/shared/utils/trafficLive.js');
  const audiences = [{ id: 'novo-funil', label: 'Vendedor' }, { id: 'novo-funil-2', label: 'Comprador' }];
  const config = normalizeTrafficConfig({ metaAccounts: ['act_1036091609039870'], audiences });
  assert.equal(config.liveEvents.google['novo-funil'].length, 3);
  assert.equal(config.liveEvents.meta['novo-funil-2'][0].label, 'Simular compra');
  assert.deepEqual(sortAudiences(audiences).map(a => a.label), ['Comprador', 'Vendedor']);
});

test('post encerrado entra com o período até o último dia com gasto e sem selo de ativo', () => {
  const ads = [
    { id: '1', groupKey: 'meta:1', groupName: 'Post do Instagram: ativo', active: true },
    { id: '2', groupKey: 'meta:2', groupName: 'Post do Instagram: encerrado', active: false },
    { id: '3', groupKey: 'meta:3', groupName: 'Post do Instagram: sem gasto', active: false },
  ];
  const daily = [
    { ad_id: '1', date_start: '2026-12-10', spend: '50', actions: {}, follows: 10 },
    { ad_id: '2', date_start: '2026-12-01', spend: '30', actions: {}, follows: 6 },
    { ad_id: '2', date_start: '2026-12-05', spend: '20', actions: {}, follows: 4 },
  ];
  const groups = aggregateGroups(ads, daily, { start: '2026-11-01', end: '2026-12-20', lifetime: true });
  const byKey = Object.fromEntries(groups.map(g => [g.key, followerColumn(g)]));
  assert.equal(byKey['meta:1'].active, true);
  assert.deepEqual(byKey['meta:1'].period, { start: '2026-12-10', end: '2026-12-20', days: 11 });
  assert.equal(byKey['meta:2'].active, false);
  assert.deepEqual(byKey['meta:2'].period, { start: '2026-12-01', end: '2026-12-05', days: 5 });
  assert.equal(byKey['meta:3'].spend, 0); // sem veiculação: o servidor tira da aba
});
