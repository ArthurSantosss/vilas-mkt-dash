# Story: Relatório de Tráfego Pago (novo modelo de link compartilhado)

**Status:** InReview
**Primeiro cliente:** Consórcio Market (públicos Comprador / Vendedor)

## Contexto

Novo modelo para o mesmo mecanismo de link personalizado (`shared_reports`, `/r/:id` e `/:slug`). O cliente escolhe qualquer intervalo no calendário e vê Meta + Google com comparação automática ao período anterior de mesmo tamanho.

## Decisões

- **Onde fica:** Relatórios → Formato → "Relatório completo". Lá se cria/edita a configuração por cliente, vê o relatório dentro do painel e copia o link do cliente.
- **Sem migration:** as configurações ficam em `app_preferences` (chave `traffic_report_configs`). O link é uma linha comum de `shared_reports` com `objective = 'trafego_pago'`; o link público reconhece esse objetivo e abre o novo layout. Esses links não aparecem na lista do modal do formato Visual.

- **Dados ao vivo por intervalo.** O pedido é ver qualquer período "em tempo real", então o servidor consulta Meta e Google direto para o intervalo escolhido (e para o anterior), com cache em memória de 5 min (período que inclui ontem ou hoje) ou 1 h (passado fechado). Alcance e parcela de impressões já vêm da API para o intervalo inteiro, sem soma de dias. Não foi criada tabela diária nem job de sincronização.
- **Conversões separadas por plataforma.** Cada etapa do funil aponta um evento do Meta (`action_type`) e/ou uma ação de conversão do Google. O relatório mostra cada plataforma em linha própria, com o nome do evento. O número é "conversões" (não pessoas únicas).
- **Google:** ação primária usa `metrics.conversions`; ação secundária usa `metrics.all_conversions`.
- **Post turbinado (Meta):** `boosted_object_id` preenchido e campanha que não é cópia de outra (`source_campaign_id` = 0). Ajustável por campanha na configuração.
- **Instagram:** usa os mesmos tokens Meta já cadastrados (precisam de `instagram_basic` e `instagram_manage_insights`). Sem acesso, a aba Posts some e Seguidores mostra "—" com o motivo.
- **Plataforma com erro:** se alguma conta não responder, os números daquela plataforma viram "—" e um aviso no topo diz qual conta falhou (total parcial não é exibido).
- **Formato do anúncio:** não exibido (decisão do usuário).
- **Visual:** segue o site consorciomarket.com.br (azul-marinho #14183F, roxo #6A44FF, verde-água #13D3B9, fundo #F1F3F8, Inter, botões em pílula, cards de 20px, faixa do topo com o degradê do site). O bloco "Como ler" foi removido de todas as abas.
- **Hoje:** atalho "Hoje" (e qualquer período que termine hoje) busca de novo a cada 5 min e mostra um aviso do que ainda é parcial: comparação com o dia anterior completo, atraso do Meta, atraso do Google e parcela de impressões vazia até o dia seguinte, seguidores do Instagram só amanhã.
- **Filtro de plataforma:** Todas / Meta / Google (`?plataforma=`), aparece quando o relatório tem as duas. A plataforma não escolhida sai de totais, funis, campanhas e abas (Leilão some no Meta; Seguidores e Posts somem no Google).
- **Seguidores — novas métricas:** visitas ao perfil (`profile_views`) e cliques no link da bio (`website_clicks`) vêm do Instagram (total_value, lidas uma a uma; se a API recusar, aparece “—” com o motivo). Conversas iniciadas = `onsite_conversion.messaging_conversation_started_7d` dos anúncios Meta, com custo por conversa.
- **Funis separados por campanha:** cada funil (Comprador/Vendedor) usa só as campanhas ligadas a ele na configuração — gasto, cliques, conversões e custo por conversão não se misturam, na Visão geral e na aba Campanhas (o seletor filtra a árvore inteira). Campanhas sem funil ficam de fora e aparecem num aviso com quantidade e gasto. Sem públicos configurados (funil único), vale a conta inteira.
- **Campanhas — alcance, frequência e página de destino:** alcance lido da API por campanha/anúncio e, para as linhas Meta e Total, por grupo de campanhas (`filtering campaign.id IN`), sem somar pessoas; com mais de uma conta Meta o alcance do grupo fica “—”. Frequência = impressões do Meta ÷ alcance. Visualizações da página de destino = `landing_page_view`. Google não mede essas três (“—”).
- **Campanhas — seletor de plataforma:** Ambas / Meta / Google na própria aba, ligado ao mesmo filtro `?plataforma=`; plataforma sem conta no relatório fica desabilitada.
- **Funis:** desenhados como funil (etapas em trapézio, cada uma 20% mais estreita), com taxa de passagem entre etapas e taxa da 1ª à última.

## Refatoração em 3 abas (21/12/2026)

Painel simples para reunião ao vivo com a cliente. As abas Visão geral, Campanhas, Leilão Google, Seguidores (antiga) e Posts saíram; ficaram **Seguidores**, **Google Ads** e **Meta Ads**. O link (`/consorcio-market`, `shared_reports` id `5xnzki9amqmu`) e o cache (5 min recente / 1 h fechado) continuam iguais. Só APIs da Meta e do Google Ads (o PostHog não é consultado por este modelo).

- **API:** `GET /api/traffic-report?shareId=…&secao=seguidores|google|meta` com `inicio=&fim=` ou `periodo=inicio` ("desde o início até ontem", só Seguidores e Meta). Cada aba consulta só a própria plataforma.
- **Período:** atalhos "Desde o início até ontem" (padrão em Seguidores e Meta), "Última semana (seg–dom)" (padrão no Google), "Últimos 7 dias" e calendário. Na URL: `?aba=&periodo=inicio` ou `?aba=&inicio=&fim=`.
- **Seguidores:** campanhas ativas de post turbinado ("Post do Instagram: …", ou `LINK_CLICKS`/`OUTCOME_TRAFFIC` otimizada para `VISIT_INSTAGRAM_PROFILE`, ou marcada na config). Tabela transposta, uma coluna por post. Seguidores = `instagram_profile_follow` dos insights por anúncio (se a API recusar o campo, aparece "—" com o motivo).
- **Google Ads:** campanhas marcadas na config ("Aba Google Ads"); sem nenhuma marcada, soma todas com veiculação. Quantidade arredondada; custo = investimento ÷ quantidade arredondada; ação primária usa `conversions`, secundária `all_conversions`, ação fora da lista de `conversion_action` usa `conversions` e, se zerada, `all_conversions`. Até 5 palavras-chave ativas (`keyword_view`) com menor custo por conversão (custo da palavra ÷ quantidade dela, mínimo 1 conversão arredondada).
- **Meta Ads:** anúncios fora dos posts turbinados, de campanhas ligadas a Comprador/Vendedor. Anúncios com o mesmo nome em conjuntos diferentes viram uma linha (criativo).
- **Cores dos cabeçalhos (paleta do site, 21/12):** topo verde-água `#13D3B9`, meio roxo `#6A44FF`, fundo azul-marinho `#14183F`, demais lavanda `#EBE3FF`. Os nomes das etapas não aparecem.
- **Seguidores (21/12):** mostra todo post turbinado com veiculação no período (ativo ou não); selo "Ativo" só nos ativos hoje, que vêm primeiro. Na visão "desde o início", post encerrado vai do 1º ao último dia com gasto.
- **Meta Ads (21/12):** mostra criativos com veiculação no período ou ativos hoje; selo "Ativo" nos ativos, que vêm primeiro.
- **Google (21/12):** "Leitura de extrato" saiu dos eventos padrão do vendedor.
- **Config:** `liveEvents` (`{ meta|google: { [público]: [{ label, key, stage }] } }`) e `googleCampaigns` (`["google:ID"]`) em `traffic_report_configs`. Sem `liveEvents` salvo, valem os eventos padrão da Consórcio Market (`src/shared/utils/trafficLive.js`). Funis e PostHog antigos ficam gravados, sem uso neste modelo.
- **Removido:** exportar PDF, filtro de plataforma, comparação com o período anterior, aviso de "Hoje".
- **Falta conferir ao vivo:** o token Meta local está inválido e as credenciais do Google ficam no servidor; conferir `instagram_profile_follow` e as ações `PH -` no primeiro acesso.

Arquivos: `api/traffic-report.js`, `api/_traffic-report-data.js`, `src/shared/utils/trafficLive.js` (novo), `src/modules/public-report/traffic/` (`TrafficReport.jsx`, `period.js`, `FollowersTab.jsx`, `GoogleTab.jsx`, `MetaTab.jsx`, `ui.jsx`, `traffic-report.css`), `src/modules/report-full/TrafficReportConfig.jsx`, `tests/traffic-live.test.js` (novo).

## Acceptance Criteria

- [x] Formato "Relatório completo" no seletor de Relatórios, com visualização no painel e botão "Copiar link do relatório"
- [x] Configuração por cliente: contas Meta e Google, Instagram, públicos (ou nenhum), funis de até 3 etapas, público por campanha, ajuste de post turbinado
- [x] Atalhos (7 dias, 30 dias, mês passado, este mês), calendário de intervalo (dias futuros desabilitados), texto de comparação, selo de atualização
- [x] Período na URL (`?inicio=&fim=`) mantido ao trocar de aba (`&aba=`)
- [x] Abas Visão geral, Campanhas (árvore), Leilão Google, Seguidores, Posts (se houver Instagram), cada uma com "Como ler"
- [x] Derivadas recalculadas dos totais; variação em % e p.p.; cores pela direção boa de cada métrica; cinza para "novo" / "sem comparação"
- [x] Meta "cliques" = `inline_link_clicks`
- [x] Exportar PDF (impressão do navegador com todas as abas)
- [x] Formatação pt-BR (R$ 1.234,56 · 8,1% · DD/MM)
- [x] Visual da Consórcio Market, sem "Como ler"
- [x] Atalho "Hoje" com aviso do que é parcial e atualização a cada 5 min
- [x] Filtro de plataforma (Todas / Meta / Google) mantido na URL
- [x] Funis Comprador e Vendedor em formato de funil
- [x] Seguidores: visitas ao perfil, cliques no link da bio, conversas iniciadas e custo por conversa
- [ ] Conferência manual com Gerenciador de Anúncios e Google Ads no mesmo intervalo

## Verificação feita

- Meta, Consórcio Market, 06/10–19/10: soma do relatório = insights da conta (R$ 1.255,21 · 40.032 impressões · 866 cliques no link).
- A conta Meta do Consórcio Market só tem veiculação a partir de 06/10/2026; 17/09–03/10 retorna vazio na própria API.
- Meta, hoje (20/10, parcial): R$ 133,12 contra R$ 124,74 em 19/10; a API devolve o dia corrente normalmente.
- Google não pôde ser testado localmente (as credenciais ficam no registro do servidor).

## File List

- `api/traffic-report.js` (novo)
- `api/_traffic-report-data.js` (novo)
- `api/_meta-graph.js` (novo, extraído de `api/public-report.js`)
- `api/public-report.js` (usa `_meta-graph.js`)
- `src/shared/utils/trafficMetrics.js` (novo)
- `src/modules/public-report/index.jsx` (escolhe o layout pelo template)
- `src/modules/public-report/traffic/` (novo: `TrafficReport.jsx`, `DateRangePicker.jsx`, `OverviewTab.jsx`, `CampaignsTab.jsx`, `AuctionTab.jsx`, `FollowersTab.jsx`, `PostsTab.jsx`, `ui.jsx`, `traffic-report.css`)
- `src/modules/report-full/` (novo: `index.jsx`, `TrafficReportConfig.jsx`, `trafficReportApi.js`)
- `src/modules/reports/index.jsx` e `src/shared/components/ReportFormatSelector.jsx` (formato "Relatório completo")
- `src/modules/report-visual/index.jsx` (lista de links ignora os de Tráfego Pago)
- `index.html` (Inter 800/900)
- `tests/traffic-metrics.test.js` (novo)
