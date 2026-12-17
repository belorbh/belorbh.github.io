/* =====================================================================
   Belor — Painel da Loja (PWA)
   Lê a planilha "Vendas Phibo (Belor)" pelo receptor do Google Apps Script.
   Sem dependências externas. Só totais da loja — nenhum dado de cliente.
   ===================================================================== */
(function () {
'use strict';

/* ---------------- configuração ---------------- */
const API_PADRAO = 'https://script.google.com/macros/s/AKfycbxFQNB4wuxtckpDnNt5r-sI3SCfRQaziS-YdbQNqi49h70cER5xYG6PzPYjoy8RCQncJg/exec';
const BOLETIM_URL = 'https://claude.ai/artifact/ToAKhvVxycLAc4N1jP56du';
const TZ = 'America/Sao_Paulo';
const VERSAO = '1.8.3';
const METAS_PADRAO = {
  meta_mes: 100000,     // faturamento do mês (R$)
  ticket: 200,          // ticket médio alvo (R$)
  pa: 2.6,              // peças por atendimento
  cadastro: 0.90,       // % das vendas com cliente cadastrado
  desconto_max: 0.06,   // desconto máximo sobre o valor cheio
  cpf_max: 0.80,        // custo por seguidor (anúncio BH)
  venda_por_real: 40,   // R$ de venda da loja por R$ 1 de anúncio
  seg_ig_dia: 60        // seguidores novos por dia no Instagram
};
// Feriados nacionais (loja fechada): só afetam o cálculo da meta por dia.
const FERIADOS = new Set(['2026-10-12','2026-11-02','2026-11-20','2026-12-25','2027-01-01','2027-04-02','2027-04-21','2027-05-01','2027-09-07','2027-10-12','2027-11-02','2027-11-15','2027-11-20','2027-12-25']);

/* ---------------- estado ---------------- */
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const qs = new URLSearchParams(location.search);
const S = {
  api: qs.get('api') || ls.get('belor_api', API_PADRAO),
  pin: qs.get('pin') || ls.get('belor_pin', null),
  data: ls.get('belor_cache', null),
  tab: qs.get('tab') || ls.get('belor_tab', 'hoje'),
  periodo: ls.get('belor_periodo', 'mes'),
  funilTipo: ls.get('belor_ftipo', 'geral'),
  redeSel: ls.get('belor_rede', 'tt'),
  funilCustom: ls.get('belor_fcustom', false), fDe: ls.get('belor_fde', ''), fAte: ls.get('belor_fate', ''),
  cliPer: ls.get('belor_cliper', '30'), cliDe: ls.get('belor_clide', ''), cliAte: ls.get('belor_cliate', ''),
  funilOrient: ls.get('belor_forient', 'h'),
  metasLocais: ls.get('belor_metas', {}),
  oculto: ls.get('belor_oculto', false),
  somOn: ls.get('belor_som', true),
  loading: false, erro: null, ultimaBusca: 0, abertos: {}
};
if (qs.get('pin')) ls.set('belor_pin', qs.get('pin'));

/* ---------------- utilidades ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;
const nf0 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const OCULTO = () => !!S.oculto, MASK = '••••';
const brl = v => v == null ? '—' : 'R$ ' + (OCULTO() ? MASK : nf2.format(v));
const brl0 = v => v == null ? '—' : 'R$ ' + (OCULTO() ? MASK : nf0.format(Math.round(v)));
const brlK = v => { if (v == null) return '—'; if (OCULTO()) return 'R$ ' + MASK; const a = Math.abs(v); if (a >= 1e6) return 'R$ ' + nf1.format(v / 1e6) + ' mi'; if (a >= 1e4) return 'R$ ' + nf1.format(v / 1e3) + ' mil'; return brl0(v); };
const pct = (v, d = 0) => v == null ? '—' : (OCULTO() ? '••' : d ? nf1.format(v * 100) : nf0.format(Math.round(v * 100))) + '%';
const dec1 = v => v == null ? '—' : OCULTO() ? '••' : nf1.format(v);
const dec2 = v => v == null ? '—' : OCULTO() ? '••' : nf2.format(v);
const qtd = v => v == null ? '—' : OCULTO() ? '••' : nf0.format(v);
// texto livre (boletim, diagnóstico): troca os números por •• sem estragar entidades HTML
const mascara = t => (t == null || !OCULTO()) ? t : String(t).replace(/&#?\w+;|R\$\s?\d[\d.,]*|\d[\d.,]*/g, m => m[0] === '&' ? m : m.startsWith('R$') ? 'R$ ••' : '••');
const sum = (a, f) => a.reduce((s, x) => s + (num(f(x)) || 0), 0);
const MES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const DSEM = ['dom','seg','ter','qua','qui','sex','sáb'];
const DSEML = ['domingo','segunda','terça','quarta','quinta','sexta','sábado'];
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

function hojeISO() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function agoraSP() {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' }).formatToParts(new Date());
  const h = +p.find(x => x.type === 'hour').value % 24, m = +p.find(x => x.type === 'minute').value;
  return { min: h * 60 + m, dow: new Date(hojeISO() + 'T12:00:00Z').getUTCDay() };
}
const ymd = iso => { const [y, m, d] = iso.split('-').map(Number); return { y, m, d }; };
const dowOf = iso => new Date(iso + 'T12:00:00Z').getUTCDay();
const addDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const diasNoMes = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const isoDe = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const lojaAbre = iso => dowOf(iso) !== 0 && !FERIADOS.has(iso);
const ddmm = iso => iso.slice(8, 10) + '/' + iso.slice(5, 7);
function horaDe(isoTs) {
  if (!isoTs) return null;
  const d = new Date(String(isoTs).split(' ')[0]);
  if (isNaN(d)) return null;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(d);
}
function minutosDesde(isoTs) {
  if (!isoTs) return null;
  const d = new Date(String(isoTs).split(' ')[0]);
  return isNaN(d) ? null : Math.round((Date.now() - d.getTime()) / 60000);
}
const durTxt = m => m == null ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;

/* ---------------- dados ---------------- */
const BIO_COLS = ['ig_visitas', 'ig_whats', 'ig_vip', 'ig_site', 'ig_loja', 'tt_visitas', 'tt_whats', 'tt_vip', 'tt_site', 'tt_loja'];
function normalizar(j) {
  const linhas = (j.vendas || j.linhas || []).map(r => {
    const o = { data: String(r.data).slice(0, 10) };
    for (const k of ['faturamento','vendas','pecas','ticket','pa','sem_cad_vendas','sem_cad_valor','descontos','pix','dinheiro','credito','debito','outras_formas','mes_faturamento','mes_vendas','online_vendas','online_valor','entradas','volta_vendas','volta_valor','volta_clientes']) o[k] = num(r[k]);
    o.detalhe = r.detalhe === 'completo';
    o.vend = {};
    if (r.vend && typeof r.vend === 'object') for (const nome in r.vend) { const v = num(r.vend[nome]); if (v != null) o.vend[nome] = v; }
    return o;
  }).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.data)).sort((a, b) => a.data < b.data ? -1 : 1);
  return {
    recebido: new Date().toISOString(),
    ultimo_envio: j.ultimo_envio || null,
    vendas: linhas,
    config: Object.assign({}, j.config || {}),
    boletim: j.boletim || null,
    boletins: j.boletins || [],
    anuncios: (j.anuncios || []).map(a => ({ data: String(a.data).slice(0, 10), gasto: num(a.gasto), seguidores: num(a.seguidores), visitas: num(a.visitas), conversas: num(a.conversas), cliques: num(a.cliques), impressoes: num(a.impressoes) })),
    instagram: (j.instagram || []).map(a => ({ data: String(a.data).slice(0, 10), saldo: num(a.saldo), ganhos: num(a.ganhos), alcance: num(a.alcance), total: num(a.total) })),
    clientes: (j.clientes || []).map(r => {
      let o = {}; try { o = JSON.parse(r.cad_origens || '{}') || {}; } catch (e) { o = {}; }
      return { data: String(r.data).slice(0, 10), novos: num(r.cad_novos), origens: o, voltaram: num(r.voltaram_mes), compraram: num(r.compraram_mes), base: num(r.base_total), vendasMes: num(r.vendas_mes), semCadMes: num(r.sem_cad_mes),
        ltv: num(r.ltv), ltvCli: num(r.ltv_clientes), ltvValor: num(r.ltv_valor), ltvVendas: num(r.ltv_vendas), ltvTicketSem: num(r.ltv_ticket_sem), ltvRecompra: num(r.ltv_recompra), ltvTop10: num(r.ltv_top10) };
    }).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.data)).sort((a, b) => a.data < b.data ? -1 : 1),
    organico: (j.organico || []).map(r => ({ data: String(r.data).slice(0, 10), igViews: num(r.ig_views), igInter: num(r.ig_interacoes), igCont: num(r.ig_conteudos), igStories: num(r.ig_stories), igAlcance: num(r.ig_alcance), igGanhos: num(r.ig_ganhos), igPerdidos: num(r.ig_perdidos), igTotal: num(r.ig_total), ttViews: num(r.tt_views), ttInter: num(r.tt_interacoes), ttVideos: num(r.tt_videos), ttPerfil: num(r.tt_perfil), ttTotal: num(r.tt_total) })).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.data)).sort((a, b) => a.data < b.data ? -1 : 1),
    bio: (j.bio || []).map(r => { const o = { data: String(r.data).slice(0, 10) }; for (const k of BIO_COLS) o[k] = num(r[k]); return o; }).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.data)),
    push: j.push || null,
    dre: j.dre || [],
    diagnostico: j.diagnostico || null,
    fatos: (j.textos && j.textos.fatos) || {},
    versao_servidor: j.versao || 1
  };
}
function metas() {
  const M = Object.assign({}, METAS_PADRAO, (S.data && S.data.config) || {});
  const L = S.metasLocais || {};
  if (L.mes === hojeISO().slice(0, 7)) Object.assign(M, L.valores || {}); // ajuste feito aqui e ainda não confirmado pelo servidor
  return M;
}
const fato = id => (S.data && S.data.fatos && S.data.fatos[id]) ? `<div class="fato">${mascara(S.data.fatos[id])}</div>` : '';

async function buscar(pin, silencioso) {
  if (S.loading) return;
  S.loading = true; if (!silencioso) atualizarBotaoSync();
  try {
    const url = `${S.api}${S.api.includes('?') ? '&' : '?'}k=${encodeURIComponent(pin)}&acao=app&dias=95&t=${Date.now()}`;
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 25000);
    const r = await fetch(url, { signal: ctl.signal, cache: 'no-store', redirect: 'follow' });
    clearTimeout(to);
    const j = await r.json();
    if (!j.ok) throw new Error(j.erro === 'chave' ? 'chave' : (j.erro || 'erro'));
    S.data = normalizar(j); S.erro = null; S.ultimaBusca = Date.now();
    ls.set('belor_cache', S.data);
    checarVendaNova();
    return true;
  } catch (e) {
    S.erro = e.message === 'chave' ? 'chave' : 'rede';
    return false;
  } finally {
    S.loading = false; atualizarBotaoSync();
  }
}

/* ---------------- motor de métricas ---------------- */
function linhaDe(iso) { return (S.data && S.data.vendas.find(r => r.data === iso)) || null; }
function diasAbertosMes(y, m) { let n = 0; for (let d = 1; d <= diasNoMes(y, m); d++) if (lojaAbre(isoDe(y, m, d))) n++; return n; }

function agregar(rows) {
  const det = rows.filter(r => r.detalhe);                                   // dias com o painel completo
  const comPecas = rows.filter(r => r.pecas != null && (r.vendas || 0) > 0);  // dias com peças (painel ou varredura)
  const a = {
    n: rows.length,
    fat: sum(rows, r => r.faturamento), vendas: sum(rows.filter(r => r.vendas != null), r => r.vendas),
    vendasConhecidas: rows.filter(r => (r.faturamento || 0) > 0).every(r => r.vendas != null),
    fatComVendas: sum(rows.filter(r => r.vendas != null), r => r.faturamento),
    detFat: sum(det, r => r.faturamento), detVendas: sum(det, r => r.vendas),
    pecas: sum(comPecas, r => r.pecas), pecasVendas: sum(comPecas, r => r.vendas), pecasFat: sum(comPecas, r => r.faturamento),
    semcadV: sum(det, r => r.sem_cad_vendas), semcadValor: sum(det, r => r.sem_cad_valor), descontos: sum(det, r => r.descontos),
    pix: sum(det, r => r.pix), dinheiro: sum(det, r => r.dinheiro), credito: sum(det, r => r.credito), debito: sum(det, r => r.debito), outras: sum(det, r => r.outras_formas),
    vend: det.reduce((o, r) => { for (const k in (r.vend || {})) o[k] = (o[k] || 0) + (r.vend[k] || 0); return o; }, {}),
    temDet: det.length > 0 && sum(det, r => r.vendas) > 0, nDet: det.length, diasDet: det.filter(r => (r.vendas || 0) > 0).length,
    temPecas: comPecas.length > 0, diasPecas: comPecas.length,
    diasVenda: rows.filter(r => (r.faturamento || 0) > 0).length
  };
  a.ticket = a.vendas ? a.fatComVendas / a.vendas : null;
  a.pa = a.pecasVendas ? a.pecas / a.pecasVendas : null;
  a.precoPeca = a.pecas ? a.pecasFat / a.pecas : null;
  a.cadastro = a.detVendas ? 1 - a.semcadV / a.detVendas : null;
  a.descPct = (a.detFat + a.descontos) > 0 && a.temDet ? a.descontos / (a.detFat + a.descontos) : null;
  return a;
}

function contexto(periodo) {
  const hoje = hojeISO(), { y, m, d } = ymd(hoje), M = metas();
  const vendas = (S.data && S.data.vendas) || [];
  const abMes = diasAbertosMes(y, m);
  const metaDia = M.meta_mes / abMes;
  let ini;
  if (periodo === 'hoje') ini = hoje;
  else if (periodo === '7d') ini = addDias(hoje, -6);
  else ini = isoDe(y, m, 1);
  const rows = vendas.filter(r => r.data >= ini && r.data <= hoje);
  const completos = rows.filter(r => r.data < hoje);
  let diasCompletos = 0; for (let i = ini; i < hoje; i = addDias(i, 1)) if (lojaAbre(i)) diasCompletos++;
  const hojeAbre = lojaAbre(hoje);
  const ag = agregar(rows), agC = agregar(completos);
  const porDia = periodo === 'hoje'
    ? { fat: ag.fat, vendas: ag.vendas }
    : { fat: diasCompletos ? agC.fat / diasCompletos : null, vendas: diasCompletos ? agC.vendas / diasCompletos : null };
  // anúncios (campanhas da loja BH)
  const ads = ((S.data && S.data.anuncios) || []).filter(r => r.data >= ini && r.data <= hoje);
  const adsG = sum(ads, r => r.gasto), adsS = sum(ads, r => r.seguidores);
  const fatComAds = sum(rows.filter(r => ads.some(a => a.data === r.data)), r => r.faturamento);
  const ig = ((S.data && S.data.instagram) || []).filter(r => r.data >= ini && r.data <= hoje && r.saldo != null);
  return {
    periodo, hoje, y, m, d, M, abMes, metaDia, rows, ag, agC, porDia, diasCompletos, hojeAbre, ini,
    ads: { n: ads.length, gasto: adsG, seguidores: adsS, cpf: adsS ? adsG / adsS : null, porDia: ads.length ? adsG / ads.length : null, vendaPorReal: adsG ? fatComAds / adsG : null, conversas: sum(ads, r => r.conversas) },
    ig: { n: ig.length, porDia: ig.length ? sum(ig, r => r.saldo) / ig.length : null }
  };
}

function status(v, meta, dir) {
  if (v == null || meta == null) return 'na';
  const r = dir === 'down' ? (v > 0 ? meta / v : 9) : v / meta;
  return r >= 1 ? 'good' : r >= 0.85 ? 'warn' : 'bad';
}

/* definição dos microdados */
function microdados(c) {
  const M = c.M, a = c.ag, p = c.porDia;
  const ticketMeta = M.ticket, vendasMeta = c.metaDia / ticketMeta;
  const per = c.periodo === 'hoje' ? 'hoje' : c.periodo === '7d' ? 'nos últimos 7 dias' : 'no mês';
  const baseDe = n => c.periodo !== 'hoje' && n && n < a.diasVenda ? ` · base: ${n} ${n === 1 ? 'dia' : 'dias'} com detalhe` : '';
  const base = baseDe(a.diasDet), baseP = baseDe(a.diasPecas);
  const L = [];
  L.push({ g: 'Resultado', id: 'fatdia', nome: c.periodo === 'hoje' ? 'Faturamento de hoje' : 'Faturamento por dia', desc: c.periodo === 'hoje' ? 'Vendido hoje x meta do dia' : 'Média dos dias de loja já fechados', v: p.fat, meta: c.metaDia, fmt: brl0, dir: 'up',
    dica: `A meta de <b>${brl0(M.meta_mes)}</b> no mês pede <b>${brl0(c.metaDia)} por dia</b> de loja aberta (${c.abMes} dias). Quem puxa esse número: mais vendas por dia, mais peças por cliente e ticket maior — veja os itens abaixo pra saber qual está travando.` });
  if (c.periodo === 'mes') {
    let ate = 0; for (let i = c.ini; i <= c.hoje; i = addDias(i, 1)) if (lojaAbre(i)) ate++;
    L.push({ g: 'Resultado', id: 'fatmes', nome: 'Faturamento do mês', desc: `Até hoje x meta acumulada (${ate} dias de loja)`, v: a.fat, meta: c.metaDia * ate, fmt: brl0, dir: 'up',
      dica: `Pra fechar o mês na meta faltam <b>${brl0(Math.max(0, M.meta_mes - a.fat))}</b> em <b>${Math.max(0, c.abMes - c.diasCompletos)} dias</b> de loja: <b>${brl0(Math.max(0, M.meta_mes - a.fat) / Math.max(1, c.abMes - c.diasCompletos))} por dia</b>.` });
  }
  L.push({ g: 'Movimento', id: 'vendasdia', nome: c.periodo === 'hoje' ? 'Vendas de hoje' : 'Vendas por dia', desc: 'Quantidade de atendimentos que viraram venda', v: p.vendas, meta: vendasMeta, fmt: v => v == null ? '—' : dec1(v).replace(',0', ''), dir: 'up',
    dica: `Com ticket de ${brl0(ticketMeta)}, a meta pede <b>${dec1(vendasMeta)} vendas por dia</b>. Venda vem de gente entrando ou chamando no WhatsApp: anúncio forte do <b>dia 1 ao 13</b> (salário), oferta no grupo VIP no fim do mês e chamar de volta quem já comprou.` });
  L.push({ g: 'Ticket', id: 'ticket', nome: 'Ticket médio', desc: 'Valor médio de cada venda', v: a.ticket, meta: ticketMeta, fmt: brl0, dir: 'up',
    dica: `Ticket = <b>peças por cliente × preço por peça</b>. O caminho mais rápido é a 2ª peça: "leva a bermuda que combina?" em todo atendimento e kits (leve 3).` });
  L.push({ g: 'Ticket', id: 'pa', nome: 'Peças por atendimento (PA)', desc: 'Quantas peças cada cliente leva' + baseP, v: a.pa, meta: M.pa, fmt: dec2, dir: 'up', semDados: !a.temPecas,
    dica: `Regra no caixa: toda venda oferece <b>1 complemento</b> (cueca, meia, cinto, boné) e kits "leve 3". ${a.pa && a.pa < M.pa ? `Subir de ${dec1(a.pa)} pra ${dec1(M.pa)} peças é <b>+${pct(M.pa / a.pa - 1)} de faturamento</b> sem 1 cliente a mais.` : 'Cada peça a mais por cliente é faturamento sem precisar de cliente novo.'}${fato('pa')}` });
  L.push({ g: 'Ticket', id: 'precopeca', nome: 'Preço médio por peça', desc: 'Faturamento ÷ peças' + baseP, v: a.precoPeca, meta: ticketMeta / M.pa, fmt: brl0, dir: 'up', semDados: !a.temPecas,
    dica: `Mostre primeiro as peças de maior valor e deixe as básicas como complemento.${fato('precopeca')}` });
  L.push({ g: 'Cliente', id: 'cadastro', nome: 'Vendas com cadastro', desc: 'Cliente com nome e WhatsApp na Phibo' + base, v: a.cadastro, meta: M.cadastro, fmt: v => pct(v), dir: 'up', semDados: !a.temDet,
    dica: `Cliente sem cadastro <b>não dá pra chamar de volta</b>. Pegue nome + WhatsApp em toda venda (vale um brinde ou cashback).${fato('cadastro')}` });
  L.push({ g: 'Margem', id: 'desconto', nome: 'Desconto dado', desc: '% sobre o valor cheio das peças' + base, v: a.descPct, meta: M.desconto_max, fmt: v => pct(v, 1), dir: 'down', semDados: !a.temDet,
    dica: `Desconto só em promoção combinada (leve 3, kit), nunca pra arredondar o valor.${fato('desconto')}` });
  const vTot = Object.values(a.vend).reduce((s, v) => s + v, 0);
  if (a.temDet && vTot > 0) {
    L.push({ g: 'Equipe', id: 'equipe', nome: 'Divisão das vendas', desc: 'Quanto cada um vendeu no período', info: true, v: null,
      txt: Object.entries(a.vend).filter(e => e[1] > 0).sort((x, y) => y[1] - x[1]).map(([n, v]) => `${esc(n)} <b>${brl0(v)}</b> (${pct(v / vTot)})`).join(' · '),
      dica: `Meta de PA e de cadastro <b>por vendedor</b> ajuda a equipe a puxar junto.${fato('equipe')}` });
  }
  if (a.temDet && (a.pix + a.dinheiro + a.credito + a.debito) > 0) {
    const tot = a.pix + a.dinheiro + a.credito + a.debito + a.outras;
    L.push({ g: 'Pagamento', id: 'pix', nome: 'Pago no Pix', desc: 'Pix e dinheiro não pagam taxa de maquininha', info: true, v: null,
      txt: `Pix <b>${pct(a.pix / tot)}</b> · Dinheiro ${pct(a.dinheiro / tot)} · Crédito ${pct(a.credito / tot)} · Débito ${pct(a.debito / tot)}`,
      dica: `Cartão de crédito em 5x custa ~7% de taxa. Parcelar ajuda a vender peça cara — use a favor do ticket, não como desconto escondido.` });
  }
  const A = c.ads;
  L.push({ g: 'Anúncios', id: 'cpf', nome: 'Custo por seguidor (BH)', desc: 'Gasto ÷ seguidores trazidos pelo anúncio', v: A.cpf, meta: M.cpf_max, fmt: brl, dir: 'down', semDados: !A.n, semTxt: 'Chega com o boletim da manhã.',
    dica: `Quando o custo sobe, o vídeo cansou: refaça só os primeiros segundos do criativo campeão e volte com ele.${fato('cpf')}` });
  L.push({ g: 'Anúncios', id: 'vpr', nome: 'Venda por R$ 1 de anúncio', desc: 'Faturamento da loja ÷ gasto do anúncio BH', v: A.vendaPorReal, meta: M.venda_por_real, fmt: brl0, dir: 'up', semDados: !A.n, semTxt: 'Chega com o boletim da manhã.',
    dica: `Concentre a verba nos dias de salário (1 ao 13) e segure do 14 em diante: o mesmo real vende muito mais no começo do mês.${fato('vpr')}` });
  L.push({ g: 'Anúncios', id: 'gasto', nome: 'Gasto por dia (BH)', desc: c.d <= 13 ? 'Janela do salário: hora de acelerar' : 'Fim do mês: hora de segurar', info: true, v: null,
    txt: A.n ? `<b>${brl(A.porDia)}</b> por dia · ${qtd(A.seguidores)} seguidores · ${qtd(A.conversas)} conversas` : 'Aguardando os dados dos anúncios',
    dica: `Mais verba do dia 1 ao 13, menos do 14 ao fim. O total do mês fica parecido, mas o dinheiro vai pra quando o cliente tem salário.${fato('gasto')}` });
  L.push({ g: 'Instagram', id: 'segig', nome: 'Seguidores novos por dia', desc: 'Saldo do Instagram (ganhos − perdidos)', v: c.ig.porDia, meta: M.seg_ig_dia, fmt: v => v == null ? '—' : qtd(Math.round(v)), dir: 'up', semDados: !c.ig.n, semTxt: 'Chega com o boletim da manhã.',
    dica: `Vídeo com cliente real ("trajado da Belor") e mais de 10s de tempo assistido rende mais que repetir a mesma legenda.${fato('segig')}` });
  L.forEach(x => { x.st = x.info ? 'info' : x.semDados || x.v == null ? 'na' : status(x.v, x.meta, x.dir); x.per = per; });
  return L;
}

/* ---------------- gráficos (SVG à mão, sem bibliotecas) ---------------- */
let chartSeq = 0;
function escala(v) { if (!(v > 0)) v = 1; const alvo = v / 5, p = Math.pow(10, Math.floor(Math.log10(alvo))); const step = [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= alvo); const n = Math.max(1, Math.ceil(v / step - 1e-9)); return { max: n * step, step, n }; }
const tkFmt = v => OCULTO() ? '' : v >= 1000 ? nf1.format(v / 1000).replace(',0', '') + 'k' : nf0.format(v);

/* barras por dia: itens {x, v, sub, cls}, opções {meta, zona:[i0,i1,label], h} */
function barras(itens, o = {}) {
  const id = 'c' + (++chartSeq), W = 340, H = o.h || 168, pl = 30, pr = 6, pt = 14, pb = 22;
  const iw = W - pl - pr, ih = H - pt - pb;
  const E = escala(Math.max(o.meta || 0, ...itens.map(i => i.v || 0)) * 1.06), mx = E.max;
  const step = iw / Math.max(1, itens.length), bw = Math.max(2, Math.min(18, step - 2));
  const Y = v => pt + ih - (v / mx) * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || 'gráfico de barras')}">`;
  if (o.zona) { const [a, b, lb] = o.zona; s += `<rect class="zone" x="${pl + a * step}" y="${pt - 2}" width="${(b - a + 1) * step}" height="${ih + 2}" rx="6"/><text class="zlabel" x="${pl + a * step + 6}" y="${pt + 9}">${esc(lb)}</text>`; }
  for (let k = 0; k <= E.n; k++) { const v = E.step * k, y = Y(v); s += `<line class="${k ? 'gl' : 'ax'}" x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text class="tk" x="${pl - 5}" y="${y + 3}" text-anchor="end">${tkFmt(v)}</text>`; }
  itens.forEach((it, i) => {
    const x = pl + i * step + (step - bw) / 2, v = it.v || 0, y = Y(v), h = pt + ih - y, r = Math.min(4, bw / 2, h);
    if (v > 0) s += `<path class="bar ${it.cls || ''}" d="M${x},${pt + ih} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${pt + ih} Z"/>`;
    if (it.tick) s += `<text class="tk" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(it.tick)}</text>`;
  });
  if (o.meta) s += `<line class="tgt" x1="${pl}" x2="${W - pr}" y1="${Y(o.meta)}" y2="${Y(o.meta)}"/>`;
  itens.forEach((it, i) => { s += `<rect class="hit" data-i="${i}" x="${pl + i * step}" y="${pt}" width="${step}" height="${ih}"/>`; });
  s += `</svg>`;
  registrarTip(id, itens.map((it, i) => ({ x: (pl + i * step + step / 2) / W, y: Y(it.v || 0) / H, t1: it.t1, t2: it.t2, t3: it.t3 })));
  return `<div class="chart" id="${id}">${s}<div class="tip"></div></div>`;
}

/* linhas acumuladas: series [{nome, cls, pts:[valor por dia ou null]}], n = dias no mês */
function linhas(series, n, o = {}) {
  const id = 'c' + (++chartSeq), W = 340, H = o.h || 176, pl = 34, pr = 10, pt = 12, pb = 22;
  const iw = W - pl - pr, ih = H - pt - pb;
  const all = series.flatMap(s => s.pts.filter(v => v != null));
  const E = escala(Math.max(1, ...all) * 1.04), mx = E.max;
  const X = i => pl + (i / Math.max(1, n - 1)) * iw, Y = v => pt + ih - (v / mx) * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || 'gráfico de linhas')}">`;
  for (let k = 0; k <= E.n; k++) { const v = E.step * k, y = Y(v); s += `<line class="${k ? 'gl' : 'ax'}" x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text class="tk" x="${pl - 5}" y="${y + 3}" text-anchor="end">${tkFmt(v)}</text>`; }
  [1, 5, 10, 15, 20, 25, n].forEach(dd => { if (dd <= n) s += `<text class="tk" x="${X(dd - 1)}" y="${H - 6}" text-anchor="middle">${dd}</text>`; });
  series.forEach(se => {
    let d = '', pen = false;
    se.pts.forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1); pen = true; });
    if (se.area && d) { const pts = se.pts.map((v, i) => v == null ? null : [X(i), Y(v)]).filter(Boolean); s += `<path class="area" d="M${pts[0][0]},${Y(0)} ${pts.map(p => 'L' + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')} L${pts[pts.length - 1][0]},${Y(0)} Z"/>`; }
    s += `<path class="ln ${se.cls}" d="${d}"/>`;
    const li = se.pts.map((v, i) => v == null ? -1 : i).filter(i => i >= 0).pop();
    if (se.cls === 'cur' && li != null && li >= 0) s += `<circle cx="${X(li)}" cy="${Y(se.pts[li])}" r="4.5" fill="var(--gold)" stroke="var(--surface)" stroke-width="2"/>`;
  });
  s += `<line class="cross" x1="0" x2="0" y1="${pt}" y2="${pt + ih}" style="display:none"/>`;
  for (let i = 0; i < n; i++) s += `<rect class="hit" data-i="${i}" x="${X(i) - iw / n / 2}" y="${pt}" width="${iw / n}" height="${ih}"/>`;
  s += `</svg>`;
  registrarTip(id, Array.from({ length: n }, (_, i) => {
    const vals = series.map(se => se.pts[i]).filter(v => v != null);
    return { x: X(i) / W, y: (vals.length ? Y(Math.max(...vals)) : pt + ih) / H, cx: X(i), t1: `Dia ${i + 1}`, t2: series.map(se => se.pts[i] == null ? '' : `<div>${esc(se.nome)}: <b>${brl0(se.pts[i])}</b></div>`).join('') };
  }), true);
  return `<div class="chart" id="${id}">${s}<div class="tip"></div></div>`;
}

function spark(vals) {
  const v = vals.map(x => x || 0); if (v.length < 2) return '';
  const W = 120, H = 28, mx = Math.max(1, ...v), X = i => (i / (v.length - 1)) * (W - 4) + 2, Y = x => H - 3 - (x / mx) * (H - 7);
  const d = v.map((x, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(x).toFixed(1)).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" fill="none" stroke="var(--gold)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><circle cx="${X(v.length - 1)}" cy="${Y(v[v.length - 1])}" r="2.6" fill="var(--gold)"/></svg>`;
}

const TIPS = {};
function registrarTip(id, pts, cross) { TIPS[id] = { pts, cross }; }
function ligarTips() {
  document.querySelectorAll('.chart').forEach(ch => {
    const reg = TIPS[ch.id]; if (!reg) return;
    const tip = $('.tip', ch), svg = $('svg', ch), cr = $('.cross', ch);
    const show = i => {
      const p = reg.pts[i]; if (!p) return;
      tip.innerHTML = `<div class="t1">${esc(p.t1 || '')}</div><div class="t2">${p.t2 || ''}</div>${p.t3 ? `<div class="t1" style="margin:3px 0 0">${esc(p.t3)}</div>` : ''}`;
      const w = ch.clientWidth, x = Math.min(Math.max(p.x * w, 70), w - 70);
      tip.style.left = x + 'px'; tip.style.top = (p.y * svg.clientHeight - 8) + 'px'; tip.classList.add('on');
      if (cr && reg.cross) { cr.setAttribute('x1', p.cx); cr.setAttribute('x2', p.cx); cr.style.display = ''; }
      ch.querySelectorAll('.bar.hl').forEach(b => b.classList.remove('hl'));
    };
    const hide = () => { tip.classList.remove('on'); if (cr) cr.style.display = 'none'; };
    ch.addEventListener('pointermove', e => { const t = e.target.closest('.hit'); if (t) show(+t.dataset.i); });
    ch.addEventListener('pointerdown', e => { const t = e.target.closest('.hit'); if (t) show(+t.dataset.i); });
    ch.addEventListener('pointerleave', hide);
  });
}

/* ---------------- ícones ---------------- */
const IC = {
  hoje: '<svg viewBox="0 0 24 24"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>',
  dre: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 8h8M8 12h2M14 12h2M8 16h2M14 16h2"/></svg>',
  mes: '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/></svg>',
  funil: '<svg viewBox="0 0 24 24"><path d="M3 4h18l-7 8.5V19l-4 2v-8.5z"/></svg>',
  clientes: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c1.9.7 3.2 2.4 3.5 5.2"/></svg>',
  micro: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m20.5 20.5-4.8-4.8M8.5 11h5M11 8.5v5"/></svg>',
  boletim: '<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/></svg>',
  ajustes: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  olho: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  olhoX: '<svg viewBox="0 0 24 24"><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.9 3.9M6.6 6.6A17.4 17.4 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/></svg>',
  sync: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16m0 4v-4h-4"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  bulb: '<svg viewBox="0 0 24 24"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  crown: '<svg viewBox="0 0 640 420" aria-hidden="true"><path d="M70 330 L40 110 L190 220 L320 40 L450 220 L600 110 L570 330 Z"/><rect x="70" y="350" width="500" height="44" rx="10"/><circle cx="40" cy="98" r="30"/><circle cx="320" cy="34" r="32"/><circle cx="600" cy="98" r="30"/></svg>'
};
const ST_ICON = {
  good: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>',
  warn: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 3.5v5.5M8 12.2v.1"/></svg>',
  bad: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg>',
  info: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M8 7.3v3.2M8 5.2v.1"/></svg>',
  na: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5"/></svg>'
};
const ST_TXT = { good: 'Bom', warn: 'Atenção', bad: 'Ruim', info: 'Info', na: 'Sem dado' };
const chip = st => `<span class="chip ${st}">${ST_ICON[st]}${ST_TXT[st]}</span>`;

/* ---------------- telas ---------------- */
function topo() {
  const d = S.data, m = d ? minutosDesde(d.ultimo_envio) : null;
  const vivo = m != null && m < 30, h = d && horaDe(d.ultimo_envio);
  const quando = m != null && m >= 20 * 60 ? new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(new Date(String(d.ultimo_envio).split(' ')[0])) + ' ' : '';
  return `<header class="top"><div class="brand">${IC.crown}BELOR</div>
    <div class="sync"><span class="dot ${vivo ? 'live' : m != null && m > 150 ? 'stale' : ''}"></span>${h ? 'Loja ' + quando + 'às ' + h : 'Sem dados'}
    <button class="iconbtn" id="btnOlho" aria-pressed="${OCULTO()}" aria-label="${OCULTO() ? 'Mostrar valores' : 'Esconder valores'}">${OCULTO() ? IC.olhoX : IC.olho}</button>
    <button class="iconbtn ${S.loading ? 'spin' : ''}" id="btnSync" aria-label="Atualizar">${IC.sync}</button></div></header>`;
}
function atualizarBotaoSync() { const b = $('#btnSync'); if (b) b.classList.toggle('spin', !!S.loading); }

function alertaLeitor() {
  const d = S.data; if (!d || !d.ultimo_envio) return '';
  const m = minutosDesde(d.ultimo_envio), t = agoraSP();
  const lojaAberta = (t.dow >= 1 && t.dow <= 5 && t.min >= 9 * 60 && t.min <= 19 * 60 + 30) || (t.dow === 6 && t.min >= 8 * 60 + 30 && t.min <= 17 * 60);
  if (!lojaAberta || m == null || m < 150) return '';
  return `<div class="alert warn">${IC.warn}<div>A loja mandou o último número às <b>${horaDe(d.ultimo_envio)}</b> (há ${durTxt(m)}). Se teve venda depois disso, confira se a <b>Phibo está aberta e logada no Chrome do PC da loja</b>.</div></div>`;
}

function telaHoje() {
  const hoje = hojeISO(), M = metas(), { y, m } = ymd(hoje);
  const r = linhaDe(hoje) || { faturamento: 0, vendas: 0 }, ontemISO = (() => { let i = addDias(hoje, -1); while (!lojaAbre(i) && i > addDias(hoje, -8)) i = addDias(i, -1); return i; })();
  const o = linhaDe(ontemISO), metaDia = M.meta_mes / diasAbertosMes(y, m);
  const fat = r.faturamento || 0, v = r.vendas || 0, ticket = v ? fat / v : null;
  const totPg = (r.pix || 0) + (r.dinheiro || 0) + (r.credito || 0) + (r.debito || 0) + (r.outras_formas || 0), parc0 = fat > 0 && totPg < fat * 0.97;
  const pa = parc0 ? null : (r.pecas && v ? r.pecas / v : r.pa);
  const prog = metaDia ? fat / metaDia : 0, falta = Math.max(0, metaDia - fat);
  const aberta = lojaAbre(hoje);
  const ult7v = []; for (let i = 6; i >= 0; i--) { const ri = linhaDe(addDias(hoje, -i)); ult7v.push(ri ? ri.vendas : 0); }
  const ult7t = []; for (let i = 13; i >= 0; i--) { const ri = linhaDe(addDias(hoje, -i)); if (ri && ri.vendas > 0) ult7t.push(ri.faturamento / ri.vendas); }
  const semcad = r.sem_cad_vendas, semcadPct = v && semcad != null ? semcad / v : null;
  const tot = (r.pix || 0) + (r.dinheiro || 0) + (r.credito || 0) + (r.debito || 0) + (r.outras_formas || 0);
  const parcial = fat > 0 && tot < fat * 0.97;
  const vendE = Object.entries(r.vend || {}), totV = vendE.reduce((s, e) => s + (e[1] || 0), 0);
  let corI = 0; const corVend = vendE.map(([n]) => /^outros$/i.test(n) ? 'var(--ghost)' : ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'][Math.min(3, corI++)]);
  const comp = (a, b) => { if (a == null || b == null || !b) return ''; const dlt = (a - b) / b; return `<span class="${dlt >= 0 ? 'up' : 'down'}">${dlt >= 0 ? '▲' : '▼'} ${pct(Math.abs(dlt))}</span> vs ${ddmm(ontemISO)}`; };
  let h = alertaLeitor();
  h += `<div class="card hero fade-in"><div class="hero-l">${aberta ? 'Vendido hoje · ' + DSEML[dowOf(hoje)] + ', ' + ddmm(hoje) : 'Loja fechada hoje (' + DSEML[dowOf(hoje)] + ')'}</div>
    <div class="hero-v num"><small>R$</small>${OCULTO() ? MASK : nf2.format(fat)}</div>
    <div class="hero-s"><b>${qtd(v)}</b> ${v === 1 ? 'venda' : 'vendas'}${ticket ? ` · ticket <b>${brl0(ticket)}</b>` : ''}${pa ? ` · PA <b>${dec1(pa)}</b>` : ''}</div>
    ${aberta ? `<div class="meter"><div class="meter-row"><span>Meta do dia <b>${brl0(metaDia)}</b></span><span><b>${pct(prog)}</b></span></div>
      <div class="track"><div class="fill ${prog >= 1 ? 'over' : ''}" style="width:${Math.min(100, prog * 100)}%"></div></div>
      <div class="meter-foot">${prog >= 1 ? `${chip('good')} Meta do dia batida! <b>+${brl0(fat - metaDia)}</b>` : `Faltam <b>${brl0(falta)}</b> pra meta do dia${M.ticket ? ` — umas <b>${qtd(Math.ceil(falta / (ticket || M.ticket)))}</b> vendas` : ''}`}</div></div>` : ''}
  </div>`;
  h += `<div class="tiles">
    <div class="tile"><div class="tile-l">Vendas</div><div class="tile-v num">${qtd(v)}</div><div class="tile-d">${o ? comp(v, o.vendas) : 'últimos 7 dias'}</div>${spark(ult7v)}</div>
    <div class="tile"><div class="tile-l">Ticket médio</div><div class="tile-v num">${ticket ? brl0(ticket) : '—'}</div><div class="tile-d">meta ${brl0(M.ticket)}</div>${spark(ult7t.slice(-7))}</div>
    <div class="tile"><div class="tile-l">Peças por cliente</div><div class="tile-v num">${pa ? dec1(pa) : '—'}</div><div class="tile-d">${parc0 ? 'aguardando o detalhe do dia' : `meta ${dec1(M.pa)}${r.pecas != null ? ` · ${qtd(r.pecas)} peças` : ''}`}</div></div>
    <div class="tile"><div class="tile-l">Cadastros</div><div class="tile-v num">${semcad != null && v ? qtd(v - semcad) + '<small> de ' + qtd(v) + '</small>' : '—'}</div><div class="tile-d">${semcadPct != null ? `<span class="${(1 - semcadPct) >= M.cadastro ? 'up' : 'down'}">${pct(1 - semcadPct)}</span> das vendas com cadastro` : 'sem vendas ainda'}</div></div>
  </div>`;
  if (parcial) h += `<div class="alert warn">${IC.warn}<div><b>Detalhe do dia incompleto.</b> Vendedor e forma de pagamento somam ${brl0(totV || tot)} dos ${brl0(fat)} vendidos. O total vendido está certo; o resto aparece quando a leitora da loja mandar o detalhe de novo.</div></div>`;
  const cliHoje = (S.data.clientes || []).find(c => c.data === hoje);
  if (cliHoje && cliHoje.novos > 0) h += `<div class="card"><div class="card-h"><div class="card-t">Clientes novos hoje</div><div class="card-a">${qtd(cliHoje.novos)} ${cliHoje.novos === 1 ? 'cadastrado' : 'cadastrados'}</div></div>${origemBars(cliHoje.origens) || '<div class="hint">De onde vieram: ainda lendo na Phibo.</div>'}${semcad != null && v && (v - semcad) > cliHoje.novos ? `<div class="hint mt8">Aqui só entram os cadastros feitos hoje. Os outros ${qtd(v - semcad - cliHoje.novos)} com cadastro já eram clientes da loja.</div>` : ''}</div>`;
  if (totV > 0) h += `<div class="card"><div class="card-h"><div class="card-t">Por vendedor</div><div class="card-a">hoje</div></div><div class="hbars">
    ${vendE.map((e, i) => [esc(e[0]), e[1], corVend[i]]).filter(x => x[1]).map(x => `<div><div class="hb-top"><span><i class="sw" style="background:${x[2]}"></i>${x[0]}</span><span>${brl0(x[1])} <i>· ${pct(x[1] / totV)}</i></span></div><div class="hb-track"><div class="hb-fill" style="width:${x[1] / totV * 100}%;background:${x[2]}"></div></div></div>`).join('')}</div></div>`;
  if (tot > 0) h += `<div class="card"><div class="card-h"><div class="card-t">Formas de pagamento</div><div class="card-a">hoje</div></div><div class="hbars">
    ${[['Pix', r.pix, 'var(--s1)'], ['Dinheiro', r.dinheiro, 'var(--s2)'], ['Crédito', r.credito, 'var(--s3)'], ['Débito', r.debito, 'var(--s4)'], ['Outras', r.outras_formas, 'var(--ghost)']].filter(x => x[1]).map(x => `<div><div class="hb-top"><span><i class="sw" style="background:${x[2]}"></i>${x[0]}</span><span>${brl0(x[1])} <i>· ${pct(x[1] / tot)}</i></span></div><div class="hb-track"><div class="hb-fill" style="width:${x[1] / tot * 100}%;background:${x[2]}"></div></div></div>`).join('')}</div></div>`;
  // últimos 7 dias
  const it7 = []; for (let i = 6; i >= 0; i--) { const di = addDias(hoje, -i), ri = linhaDe(di); it7.push({ v: ri ? ri.faturamento : 0, tick: DSEM[dowOf(di)], cls: di === hoje ? 'today' : '', t1: `${cap(DSEML[dowOf(di)])}, ${ddmm(di)}`, t2: brl0(ri ? ri.faturamento : 0), t3: ri && ri.vendas ? `${qtd(ri.vendas)} vendas` : ri && ri.faturamento ? '' : (lojaAbre(di) ? 'sem venda' : 'loja fechada') }); }
  h += `<div class="card"><div class="card-h"><div class="card-t">Últimos 7 dias</div><div class="card-a">meta/dia ${brlK(metaDia)}</div></div>${barras(it7, { meta: metaDia, h: 150, aria: 'Faturamento dos últimos 7 dias' })}
    <div class="legend"><span class="k"><i style="background:var(--gold)"></i>Faturamento</span><span class="k"><i class="dash"></i>Meta do dia</span></div></div>`;
  if (o) h += `<div class="card"><div class="card-h"><div class="card-t">Último dia de loja</div><div class="card-a">${cap(DSEML[dowOf(ontemISO)])}, ${ddmm(ontemISO)}</div></div>
    <div class="row"><span>Faturamento</span><span class="num">${brl(o.faturamento)}</span></div>
    <div class="row"><span>Vendas</span><span class="num">${o.vendas != null ? qtd(o.vendas) : '—'}</span></div>
    <div class="row"><span>Ticket médio</span><span class="num">${o.vendas ? brl0(o.faturamento / o.vendas) : '—'}</span></div>
    ${o.pecas != null && o.detalhe ? `<div class="row"><span>Peças por cliente</span><span class="num">${o.vendas ? dec1(o.pecas / o.vendas) : '—'}</span></div>` : ''}
    <div class="row"><span>x meta do dia</span><span>${chip(status(o.faturamento, metaDia, 'up'))}</span></div></div>`;
  return h;
}

/* ---------------- clientes ---------------- */
function origemBars(o, dica) {
  const itens = Object.entries(o || {}).filter(e => e[1] > 0).sort((a, b) => b[1] - a[1]), tot = itens.reduce((t, e) => t + e[1], 0);
  if (!tot) return '';
  let i = 0; const cor = n => /não informado|já cadastrado|outros/i.test(n) ? 'var(--ghost)' : ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5, var(--gold))'][Math.min(4, i++)];
  return `<div class="hbars">${itens.map(([n, q]) => { const c = cor(n); return `<div><div class="hb-top"><span><i class="sw" style="background:${c}"></i>${esc(n)}</span><span>${qtd(q)} <i>· ${pct(q / tot)}</i></span></div><div class="hb-track"><div class="hb-fill" style="width:${q / tot * 100}%;background:${c}"></div></div></div>`; }).join('')}</div>`;
}
const somaOrigens = rows => { const o = {}; rows.forEach(r => { for (const k in (r.origens || {})) o[k] = (o[k] || 0) + (r.origens[k] || 0); }); return o; };

/* ---------------- clientes por período (7, 30, 90 dias ou datas escolhidas) ---------------- */
const COR_ORIGEM = { 'Instagram': 'var(--ig)', 'TikTok': 'var(--tt)', 'Viu a loja na rua': 'var(--gold)', 'Indicação': 'var(--s3)', 'Site': 'var(--s1)', 'Google': 'var(--s4)', 'Já cadastrado': 'var(--ghost)', 'Não informado': 'var(--ghost)', 'Sem origem': 'var(--grid)' };
const ORDEM_ORIGEM = ['Instagram', 'TikTok', 'Viu a loja na rua', 'Indicação', 'Site', 'Google'];
const corOrigem = n => COR_ORIGEM[n] || 'var(--s2)';
function janelaCli(hoje) {
  const p = S.cliPer || '30';
  if (p === 'custom' && S.cliDe && S.cliAte) { const n = Math.round((Date.parse(S.cliAte) - Date.parse(S.cliDe)) / 864e5) + 1; return { ini: S.cliDe, fim: S.cliAte, n, nome: `${ddmm(S.cliDe)} a ${ddmm(S.cliAte)}` }; }
  if (p === 'mes') {
    const ini = hoje.slice(0, 8) + '01', n = +hoje.slice(8, 10), fimA = addDias(ini, -1), iniA = fimA.slice(0, 8) + '01';
    const fimB = addDias(iniA, Math.min(n, +fimA.slice(8, 10)) - 1);
    return { ini, fim: hoje, n, nome: MES[+hoje.slice(5, 7) - 1] + ' até ' + ddmm(hoje), iniB: iniA, fimB, nomeB: MES[+fimA.slice(5, 7) - 1].slice(0, 3) + ' até dia ' + (+fimB.slice(8, 10)) };
  }
  const n = p === '7' ? 7 : p === '90' ? 90 : 30;
  return { ini: addDias(hoje, -(n - 1)), fim: hoje, n, nome: `últimos ${n} dias` };
}
function resumoCli(ini, fim) {
  const cli = (S.data.clientes || []).filter(r => r.data >= ini && r.data <= fim);
  const novos = sum(cli, r => r.novos) || 0, o = somaOrigens(cli), comOrig = Object.values(o).reduce((t, v) => t + v, 0);
  if (novos > comOrig) o['Sem origem'] = novos - comOrig;
  const det = (S.data.vendas || []).filter(r => r.data >= ini && r.data <= fim && r.detalhe && r.vendas != null && r.sem_cad_vendas != null);
  const vendas = sum(det, r => r.vendas), sem = sum(det, r => r.sem_cad_vendas);
  const vr = (S.data.vendas || []).filter(r => r.data >= ini && r.data <= fim), vv = vr.filter(r => r.volta_valor != null);
  return { cli, novos, o, vendas, sem, pc: vendas ? (vendas - sem) / vendas : null, diasDet: det.length, voltaDias: vv.length, voltaValor: sum(vv, r => r.volta_valor), voltaVendas: sum(vv, r => r.volta_vendas), fat: sum(vv, r => r.faturamento) };
}
function cardCliPeriodo() {
  const hoje = hojeISO(), J = janelaCli(hoje), primeiro = ((S.data.clientes || [])[0] || {}).data;
  const fimB = J.fimB || addDias(J.ini, -1), iniB = J.iniB || addDias(fimB, -(J.n - 1)), nomeB = J.nomeB || `${J.n} dias antes`;
  const a = resumoCli(J.ini, J.fim), b = resumoCli(iniB, fimB);
  const temB = primeiro && primeiro <= iniB;
  const dl = temB && b.novos ? a.novos / b.novos - 1 : null;
  const p = S.cliPer || '30';
  let h = `<div class="seg" role="group" aria-label="Período dos clientes">${[['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias'], ['mes', 'Mês'], ['custom', 'Escolher']].map(([k, t]) => `<button data-act="cliPer" data-v="${k}" aria-pressed="${p === k}">${t}</button>`).join('')}</div>`;
  if (p === 'custom') h += `<div class="card cli-datas"><label>De<input type="date" id="cliDe" value="${esc(S.cliDe || addDias(hoje, -29))}" max="${hoje}"></label><label>Até<input type="date" id="cliAte" value="${esc(S.cliAte || hoje)}" max="${hoje}"></label><button class="btn" data-act="cliAplicar">Ver</button></div>`;
  h += `<div class="card hero fade-in"><div class="hero-l">Clientes novos · ${esc(J.nome)}</div>
    <div class="hero-v num">${qtd(a.novos)}<small> ${a.novos === 1 ? 'cadastro' : 'cadastros'}</small></div>
    <div class="hero-s"><b>${dec1(a.novos / J.n)}</b> por dia${dl != null && isFinite(dl) ? ` · <span class="${dl >= 0 ? 'up' : 'down'}">${dl >= 0 ? '▲' : '▼'} ${pct(Math.abs(dl))}</span> vs ${esc(nomeB)} (${qtd(b.novos)})` : ''}</div>
    <div class="cli-mini"><div><span>Vendas com cadastro</span><b class="num">${a.pc != null ? pct(a.pc) : '—'}</b><i>${a.vendas ? qtd(a.vendas - a.sem) + ' de ' + qtd(a.vendas) + ' vendas' + (a.diasDet < sum(((S.data.vendas || []).filter(r => r.data >= J.ini && r.data <= J.fim && r.vendas)), () => 1) ? ' (dias com detalhe)' : '') : 'sem detalhe'}</i></div>
      <div><span>Sem cadastro</span><b class="num">${a.vendas ? qtd(a.sem) : '—'}</b><i>clientes que não dá pra chamar de volta</i></div>
      ${a.voltaDias ? `<div class="cli-volta"><span>Voltaram a comprar</span><b class="num">${brl0(a.voltaValor)}</b><i>${qtd(a.voltaVendas)} ${a.voltaVendas === 1 ? 'compra' : 'compras'} de quem já era cliente${a.fat ? ' · ' + pct(a.voltaValor / a.fat) + ' do faturamento' : ''}${b.voltaDias && b.voltaValor ? ` · <span class="${a.voltaValor >= b.voltaValor ? 'up' : 'down'}">${a.voltaValor >= b.voltaValor ? '▲' : '▼'} ${pct(Math.abs(a.voltaValor / b.voltaValor - 1))}</span>` : ''}</i></div>` : ''}</div>`;
  if (primeiro && J.ini < primeiro) h += `<div class="hint">Os cadastros começam em ${ddmm(primeiro)}: antes disso não há dado.</div>`;
  h += `</div>`;
  // de onde vieram: barras com variação contra o período anterior
  const tot = Object.values(a.o).reduce((t, v) => t + v, 0);
  if (tot) {
    const nomes = Object.keys(a.o).filter(k => a.o[k] > 0).sort((x, y) => (x === 'Sem origem') - (y === 'Sem origem') || a.o[y] - a.o[x]);
    const top = nomes[0], mudou = temB ? nomes.filter(n => n !== 'Sem origem').map(n => [n, (a.o[n] || 0) - (b.o[n] || 0)]).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))[0] : null;
    h += `<div class="card"><div class="card-h"><div class="card-t">De onde vieram</div><div class="card-a">${qtd(tot)} clientes</div></div>
      <div class="cli-stack" aria-hidden="true">${nomes.map(n => `<span style="width:${a.o[n] / tot * 100}%;background:${corOrigem(n)}"></span>`).join('')}</div>
      <div class="cli-orig">${nomes.map(n => { const q = a.o[n], d = temB ? q - (b.o[n] || 0) : null; return `<div class="co-row"><i class="sw" style="background:${corOrigem(n)}"></i><span class="co-n">${esc(n)}</span><span class="co-q num">${qtd(q)}</span><span class="co-p">${pct(q / tot)}</span><span class="co-d ${d == null || n === 'Sem origem' ? '' : d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d == null || n === 'Sem origem' ? '' : d > 0 ? '▲ ' + d : d < 0 ? '▼ ' + Math.abs(d) : '='}</span></div>`; }).join('')}</div>
      <div class="rd-ins">${top ? `<b>${esc(top)}</b> trouxe ${pct(a.o[top] / tot)} dos clientes novos.` : ''}${mudou && mudou[1] ? ` Maior mudança contra ${esc(nomeB)}: <b>${esc(mudou[0])}</b> ${mudou[1] > 0 ? '+' : '−'}${Math.abs(mudou[1])}.` : ''}</div>
      ${a.o['Sem origem'] ? `<div class="hint">"Sem origem": cadastros cuja resposta de "Como nos conheceu" ainda não foi lida da Phibo.</div>` : ''}</div>`;
    // cadastros por dia (ou por semana em período longo), coloridos pela origem
    const porSemana = J.n > 35, grupos = [];
    for (let d = J.ini; d <= J.fim; d = addDias(d, porSemana ? 7 : 1)) { const fimG = porSemana ? (addDias(d, 6) < J.fim ? addDias(d, 6) : J.fim) : d; grupos.push({ ini: d, fim: fimG }); }
    grupos.forEach(g => { const rs = a.cli.filter(r => r.data >= g.ini && r.data <= g.fim); g.o = somaOrigens(rs); g.n = sum(rs, r => r.novos) || 0; const c = Object.values(g.o).reduce((t, v) => t + v, 0); if (g.n > c) g.o['Sem origem'] = g.n - c; });
    const mx = Math.max(1, ...grupos.map(g => g.n)), W = 320, H = 130, base = 104, top0 = 10, bw = W / grupos.length, f1 = v => v.toFixed(1);
    let svg = `<svg class="cli-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cadastros novos por ${porSemana ? 'semana' : 'dia'}">`;
    grupos.forEach((g, i) => {
      let y = base; const x = i * bw + bw * 0.15, w = Math.max(1.5, bw * 0.7);
      nomes.forEach(n => { const q = g.o[n] || 0; if (!q) return; const hh = q / mx * (base - top0); y -= hh; svg += `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(Math.max(0.8, hh - 0.6))}" style="fill:${corOrigem(n)}"><title>${porSemana ? 'Semana de ' : ''}${ddmm(g.ini)}: ${n} ${q}</title></rect>`; });
      if (!g.n) svg += `<rect x="${f1(x)}" y="${base - 1.5}" width="${f1(w)}" height="1.5" style="fill:var(--grid)"/>`;
      if (grupos.length <= 10 && g.n) svg += `<text class="cli-num" x="${f1(x + w / 2)}" y="${f1(y - 3)}" text-anchor="middle">${g.n}</text>`;
    });
    const marcas = grupos.length <= 8 ? grupos.map((g, i) => i) : [0, Math.floor(grupos.length / 3), Math.floor(grupos.length * 2 / 3), grupos.length - 1];
    marcas.forEach((i, k) => { const an = k === 0 ? 'start' : k === marcas.length - 1 && grupos.length > 8 ? 'end' : 'middle'; const x = an === 'start' ? i * bw + 1 : an === 'end' ? W - 1 : i * bw + bw / 2; svg += `<text class="rd-x" x="${f1(x)}" y="${H - 6}" text-anchor="${an}">${ddmm(grupos[i].ini)}</text>`; });
    svg += '</svg>';
    h += `<div class="card"><div class="card-h"><div class="card-t">Cadastros por ${porSemana ? 'semana' : 'dia'}</div><div class="card-a">${esc(J.nome)}</div></div>${svg}
      <div class="rd-leg">${nomes.map(n => `<span><i class="lg" style="background:${corOrigem(n)}"></i>${esc(n)}</span>`).join('')}</div></div>`;
  }
  return h;
}

function telaClientes() {
  const hoje = hojeISO(), M = metas(), { y, m } = ymd(hoje), ini = isoDe(y, m, 1);
  const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y, iniAnt = isoDe(py, pm, 1), fimAnt = isoDe(py, pm, diasNoMes(py, pm));
  const cli = S.data.clientes || [], doMes = cli.filter(r => r.data >= ini && r.data <= hoje), doAnt = cli.filter(r => r.data >= iniAnt && r.data <= fimAnt);
  const novosMes = sum(doMes, r => r.novos), novosAnt = sum(doAnt, r => r.novos);
  const snaps = doMes.filter(r => r.voltaram != null), snap = snaps[snaps.length - 1] || null;
  // vendas com / sem cadastro no mês: o painel do mês da Phibo (exato); se faltar, soma dos dias com detalhe
  let vM = snap && snap.vendasMes != null ? snap.vendasMes : null, sM = snap && snap.semCadMes != null ? snap.semCadMes : null, base = '';
  if (vM == null || sM == null) {
    const det = S.data.vendas.filter(r => r.data >= ini && r.data <= hoje && r.detalhe && r.vendas != null && r.sem_cad_vendas != null);
    vM = sum(det, r => r.vendas); sM = sum(det, r => r.sem_cad_vendas); base = det.length ? `<div class="hint">Só dos ${det.length} dias com detalhe.</div>` : '';
  }
  const com = vM != null && sM != null ? vM - sM : null, pc = vM ? com / vM : null, st = status(pc, M.cadastro, 'up');
  const falta = vM && pc != null && pc < M.cadastro ? Math.max(0, Math.ceil(M.cadastro * vM - com)) : 0;
  let h = cardCliPeriodo() + `<div class="sec-t">Este mês · ${MES[m - 1]}</div>`;
  // 1) cadastros no mês
  h += `<div class="card hero fade-in"><div class="hero-l">Vendas com cadastro · ${MES[m - 1]}</div>
    <div class="hero-v num">${com != null && vM ? qtd(com) : '—'}<small> de ${vM ? qtd(vM) : '—'} vendas</small></div>
    <div class="hero-s">${pc != null ? `<b>${pct(pc)}</b> com cadastro ${chip(st)} · meta <b>${pct(M.cadastro)}</b>` : 'Sem dados do mês ainda'}</div>
    ${pc != null ? `<div class="meter"><div class="track"><div class="fill ${pc >= M.cadastro ? 'over' : ''}" style="width:${Math.min(100, pc / M.cadastro * 100)}%"></div></div>
      <div class="meter-foot">${falta ? `Faltam <b>${qtd(falta)}</b> ${falta === 1 ? 'cadastro' : 'cadastros'} nas vendas do mês pra chegar na meta` : 'Meta de cadastro batida!'}</div></div>` : ''}${base}
    <div class="row"><span>Vendas sem cadastro</span><span class="num">${sM != null ? qtd(sM) : '—'}${vM && sM != null ? ' <i style="font-style:normal;color:var(--muted)">(' + pct(sM / vM) + ')</i>' : ''}</span></div>
    <div class="row"><span>Clientes novos cadastrados</span><span class="num">${doMes.length ? qtd(novosMes) : '—'}${novosAnt ? ' <i style="font-style:normal;color:var(--muted)">(' + MES[pm - 1].slice(0, 3).toLowerCase() + ': ' + qtd(novosAnt) + ')</i>' : ''}</span></div>
  </div>`;
  // 2) quem voltou
  if (snap) {
    const serie = snaps.map(r => r.voltaram), ant = snaps.length > 1 ? snaps[snaps.length - 2] : null, dif = ant ? snap.voltaram - ant.voltaram : null;
    const pv = snap.compraram ? snap.voltaram / snap.compraram : null;
    h += `<div class="card"><div class="card-h"><div class="card-t">Clientes que voltaram a comprar</div><div class="card-a">${MES[m - 1].toLowerCase()}</div></div>
      <div class="hero-v num" style="font-size:44px">${qtd(snap.voltaram)}<small> ${snap.voltaram === 1 ? 'cliente' : 'clientes'}</small></div>
      <div class="hero-s">de <b>${qtd(snap.compraram)}</b> que compraram no mês${pv != null ? ` · <b>${pct(pv)}</b>` : ''}${dif ? ` · <span class="${dif > 0 ? 'up' : 'down'}">${dif > 0 ? '▲ +' : '▼ '}${qtd(dif)}</span> desde ${ddmm(ant.data)}` : ''}</div>
      ${(() => {
        const vm = (S.data.vendas || []).filter(r => r.data.slice(0, 7) === snap.data.slice(0, 7) && r.volta_valor != null);
        if (!vm.length) return '';
        const val = sum(vm, r => r.volta_valor), vend = sum(vm, r => r.volta_vendas), fat = sum((S.data.vendas || []).filter(r => r.data.slice(0, 7) === snap.data.slice(0, 7)), r => r.faturamento);
        return `<div class="cli-mini"><div><span>Gastaram no mês</span><b class="num">${brl0(val)}</b><i>${qtd(vend)} ${vend === 1 ? 'compra' : 'compras'}${fat ? ' · ' + pct(val / fat) + ' do faturamento' : ''}</i></div>
          <div><span>Por cliente</span><b class="num">${snap.voltaram ? brl0(val / snap.voltaram) : '—'}</b><i>média de quem voltou</i></div></div>`;
      })()}
      ${serie.length > 1 ? `<div class="sparkbox">${spark(serie)}</div>` : ''}
      <div class="hint">Voltou = cliente cadastrado que comprou de novo em outro dia. Base total: ${snap.base != null ? qtd(snap.base) : '—'} clientes cadastrados.</div></div>`;
  }
  // 2b) LTV: quanto um cliente cadastrado já gastou na loja, em média
  const lv = cli.filter(r => r.ltv != null && r.ltvCli), L = lv[lv.length - 1];
  if (L) {
    const freq = L.ltvVendas && L.ltvCli ? L.ltvVendas / L.ltvCli : null, tkt = L.ltvVendas ? L.ltvValor / L.ltvVendas : null;
    const d2 = v => v == null ? '—' : OCULTO() ? '••' : v.toFixed(2).replace('.', ',');
    const vsSem = tkt != null && L.ltvTicketSem ? tkt / L.ltvTicketSem - 1 : null;
    const n10 = Math.max(1, Math.ceil(L.ltvCli * 0.1)), seVoltar = tkt != null && freq != null ? tkt * (freq + 1) : null;
    const ser = lv.map(r => r.ltv), antL = lv.length > 1 ? lv[lv.length - 2] : null, difL = antL ? L.ltv - antL.ltv : null;
    h += `<div class="card"><div class="card-h"><div class="card-t">LTV · quanto vale um cliente</div><div class="card-a">desde o início</div></div>
      <div class="hero-v num" style="font-size:44px">${brl0(L.ltv)}<small> por cliente</small></div>
      <div class="hero-s">É o que cada cliente cadastrado já gastou na loja, em média · <b>${qtd(L.ltvCli)}</b> clientes, <b>${brlK(L.ltvValor)}</b> no total${difL ? ` · <span class="${difL > 0 ? 'up' : 'down'}">${difL > 0 ? '▲ +' : '▼ '}${brl0(Math.abs(difL))}</span> desde ${ddmm(antL.data)}` : ''}</div>
      ${ser.length > 1 ? `<div class="sparkbox">${spark(ser)}</div>` : ''}
      <div class="row"><span>Ticket médio do cliente cadastrado</span><span class="num">${brl0(tkt)}</span></div>
      <div class="row"><span>× compras por cliente</span><span class="num">${d2(freq)}</span></div>
      <div class="row"><span>= LTV</span><span class="num"><b>${brl0(L.ltv)}</b></span></div>
      ${L.ltvTicketSem ? `<div class="row"><span>Ticket sem cadastro</span><span class="num">${brl0(L.ltvTicketSem)}${vsSem != null ? ` <i style="font-style:normal;color:var(--muted)">(cadastrado ${vsSem >= 0 ? '+' : ''}${pct(vsSem)})</i>` : ''}</span></div>` : ''}
      ${L.ltvRecompra != null ? `<div class="row"><span>Compraram 2 vezes ou mais</span><span class="num">${qtd(L.ltvRecompra)} <i style="font-style:normal;color:var(--muted)">(${pct(L.ltvRecompra / L.ltvCli)})</i></span></div>` : ''}
      ${L.ltvTop10 ? `<div class="row"><span>Top 10% (${qtd(n10)} clientes)</span><span class="num">${brlK(L.ltvTop10)} <i style="font-style:normal;color:var(--muted)">(${pct(L.ltvTop10 / L.ltvValor)} do total)</i></span></div>` : ''}
      ${seVoltar ? `<div class="hint">Alavanca: se cada cliente voltar <b>mais 1 vez</b>, o LTV vai para cerca de <b>${brl0(seVoltar)}</b>. Venda sem cadastro não entra na conta, porque esse cliente não dá pra chamar de volta.</div>` : ''}</div>`;
  }
  if (!cli.length) h += `<div class="card"><div class="hint">Os números de clientes aparecem aqui assim que o leitor da loja for atualizado (versão 2.1). Os de cadastro das vendas já vêm da Phibo.</div></div>`;
  return h;
}

/* ---------------- funil (Geral / Tráfego pago / Orgânico) ---------------- */
const FUNIL_TIPOS = [['geral', 'Geral'], ['pago', 'Pago'], ['organico', 'Orgânico']];
const FUNIL_VENDAS = [['loja', 'Loja física'], ['online', 'Online']];
const ehVenda = t => t === 'loja' || t === 'online';
let funilSeq = 0;

// Período atual e o anterior do mesmo tamanho (pra comparar)
function janelaFunil(per, hoje) {
  const { y, m, d } = ymd(hoje);
  if (per === 'custom' && S.fDe && S.fAte) {
    const n = Math.round((Date.parse(S.fAte) - Date.parse(S.fDe)) / 864e5), fimA = addDias(S.fDe, -1);
    return { ini: S.fDe, fim: S.fAte, iniA: addDias(fimA, -n), fimA, nome: ddmm(S.fDe) + ' a ' + ddmm(S.fAte), nomeA: (n + 1) + ' dias antes', custom: true };
  }
  if (per === 'hoje') return { ini: hoje, fim: hoje, iniA: addDias(hoje, -1), fimA: addDias(hoje, -1), nome: 'hoje', nomeA: 'ontem' };
  if (per === '7d') return { ini: addDias(hoje, -6), fim: hoje, iniA: addDias(hoje, -13), fimA: addDias(hoje, -7), nome: 'últimos 7 dias', nomeA: '7 dias antes' };
  const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y;
  return { ini: isoDe(y, m, 1), fim: hoje, iniA: isoDe(py, pm, 1), fimA: isoDe(py, pm, Math.min(d, diasNoMes(py, pm))), nome: MES[m - 1], nomeA: MES[pm - 1] };
}

// Soma tudo que o funil usa num intervalo de datas. null = sem dado (diferente de zero).
function somaFunil(ini, fim) {
  const D = S.data || {}, den = r => r.data >= ini && r.data <= fim;
  const dias = {};
  const soma = (arr, f, k) => { let t = 0, n = 0; arr.forEach(r => { const v = num(f(r)); if (v != null) { t += v; n++; } }); if (k) dias[k] = n; return n ? t : null; };
  const ads = (D.anuncios || []).filter(den), org = (D.organico || []).filter(den);
  const ven = (D.vendas || []).filter(den), cli = (D.clientes || []).filter(den);
  const o = {};
  o.imp = soma(ads, r => r.impressoes, 'ads'); o.cliques = soma(ads, r => r.cliques); o.visitas = soma(ads, r => r.visitas);
  o.segAds = soma(ads, r => r.seguidores); o.gasto = soma(ads, r => r.gasto, 'gasto');
  o.igViews = soma(org, r => r.igViews, 'igViews'); o.ttViews = soma(org, r => r.ttViews, 'ttViews');
  o.igInter = soma(org, r => r.igInter, 'igInter'); o.ttInter = soma(org, r => r.ttInter);
  o.igCont = soma(org, r => r.igCont, 'igCont'); o.ttVideos = soma(org, r => r.ttVideos, 'ttVideos'); o.ttPerfil = soma(org, r => r.ttPerfil, 'ttPerfil');
  o.igGanhos = soma(org, r => r.igGanhos, 'igGanhos'); o.igPerdidos = soma(org, r => r.igPerdidos);
  // seguidores dos anúncios só nos dias em que o Instagram já informou os ganhos (pra separar pago de orgânico)
  const diasIg = new Set(org.filter(r => r.igGanhos != null).map(r => r.data));
  o.segAdsDiasIg = soma(ads.filter(r => diasIg.has(r.data)), r => r.seguidores);
  // totais de seguidores no fim e crescimento do TikTok (o total vem salteado)
  const tudoOrg = (D.organico || []);
  const ultimo = (k, ate) => { let x = null; tudoOrg.forEach(r => { if (r.data <= ate && r[k] != null) x = r[k]; }); return x; };
  const antes = k => { let x = null; tudoOrg.forEach(r => { if (r.data < ini && r[k] != null) x = r[k]; }); return x; };
  const primeiro = k => { const r = org.find(z => z[k] != null); return r ? r[k] : null; };
  o.igTotal = ultimo('igTotal', fim); o.ttTotal = ultimo('ttTotal', fim);
  const ttA = antes('ttTotal') != null ? antes('ttTotal') : primeiro('ttTotal'), ttB = org.filter(r => r.ttTotal != null).map(r => r.ttTotal).pop();
  o.ttCresc = ttA != null && ttB != null ? Math.max(0, ttB - ttA) : null;
  o.vendas = soma(ven, r => r.vendas, 'vendas'); o.fat = soma(ven, r => r.faturamento, 'fat');
  o.online = soma(ven, r => r.online_vendas, 'online'); o.onlineValor = soma(ven, r => r.online_valor); o.entradas = soma(ven, r => r.entradas);
  const comP = ven.filter(r => r.pecas != null && r.vendas); o.pecas = soma(comP, r => r.pecas, 'pecas'); o.vendasP = soma(comP, r => r.vendas);
  const det = ven.filter(r => r.detalhe && r.vendas != null && r.sem_cad_vendas != null);
  o.semcadDet = soma(det, r => r.sem_cad_vendas); o.vendasDet = soma(det, r => r.vendas);
  const snaps = cli.filter(r => r.voltaram != null); o.snap = snaps[snaps.length - 1] || null;
  o.novos = soma(cli, r => r.novos, 'novos'); o.origens = somaOrigens(cli);
  o.dias = dias;
  return o;
}

// Clientes que disseram "Instagram": divididos entre anúncio e orgânico pela proporção de seguidores que cada um trouxe
function clientesEst(a) {
  const og = a.origens || {}, nIg = og.Instagram || 0, nTk = og.TikTok || 0;
  const share = a.igGanhos ? Math.min(1, Math.max(0, (a.segAdsDiasIg || 0) / a.igGanhos)) : (a.segAds ? 0.5 : 0);
  const pago = Math.round(nIg * share);
  return { pago, org: nTk + (nIg - pago) };
}
// % das vendas com cadastro no período (painel do mês quando dá; senão os dias com detalhe)
function pCadFunil(a, per) {
  const s = a.snap;
  if (per === 'mes' && s && s.vendasMes && s.semCadMes != null) return 1 - s.semCadMes / s.vendasMes;
  return a.vendasDet ? 1 - a.semcadDet / a.vendasDet : null;
}

// Monta as etapas de cada funil
function etapasFunil(tipo, a, per) {
  const M = metas(), og = a.origens || {}, nIg = og.Instagram || 0, nTk = og.TikTok || 0;
  // clientes que disseram "Instagram": divididos entre anúncio e orgânico pela proporção de seguidores que cada um trouxe
  const share = a.igGanhos ? Math.min(1, Math.max(0, (a.segAdsDiasIg || 0) / a.igGanhos)) : (a.segAds ? 0.5 : 0);
  const cliPago = Math.round(nIg * share), cliOrg = nTk + (nIg - cliPago);
  const add = (...v) => v.some(x => x != null) ? v.reduce((t, x) => t + (x || 0), 0) : null;
  const temClientes = (S.data.clientes || []).length > 0;
  if (tipo === 'pago') return [
    { nome: 'Impressões', curto: 'Impressões', sub: 'anúncios da loja', v: a.imp },
    { nome: 'Cliques', curto: 'Cliques', sub: 'no anúncio', v: a.cliques, meta: 0.02, metaNome: 'CTR' },
    { nome: 'Visitas', curto: 'Visitas', sub: 'no perfil', v: a.visitas, meta: 0.70 },
    { nome: 'Seguidores', curto: 'Seguiram', sub: 'pelos anúncios', v: a.segAds, meta: 0.12 },
    { nome: 'Clientes', curto: 'Clientes', sub: 'estimado', v: temClientes && a.imp != null ? cliPago : null, falta: 'sem dado de clientes' },
  ];
  if (tipo === 'organico') return [
    { nome: 'Visualizações', curto: 'Views', sub: 'posts e vídeos', v: add(a.igViews, a.ttViews) },
    { nome: 'Interações', curto: 'Interações', sub: 'curtiu, comentou…', v: add(a.igInter, a.ttInter), meta: 0.02 },
    { nome: 'Seguidores', curto: 'Seguiram', sub: 'sem anúncios', v: a.igGanhos != null || a.ttCresc != null ? Math.max(0, (a.igGanhos || 0) - (a.segAdsDiasIg || 0)) + (a.ttCresc || 0) : null },
    { nome: 'Clientes', curto: 'Clientes', sub: 'estimado', v: temClientes ? cliOrg : null, falta: 'sem dado de clientes' },
  ];
  if (tipo === 'loja' || tipo === 'online') {
    const pc = pCadFunil(a, per), s2 = a.snap, vOn = a.online, vLoja = a.vendas != null ? a.vendas - (vOn || 0) : null;
    const volta = { nome: 'Voltaram', curto: 'Voltaram', sub: 'loja + online · mês', v: s2 ? s2.voltaram : null, taxaFixa: s2 && s2.compraram ? s2.voltaram / s2.compraram : null, meta: 0.20, falta: 'chega com o leitor' };
    if (tipo === 'loja') return [
      { nome: 'Entraram', curto: 'Entraram', sub: 'câmera da porta', v: a.entradas, falta: 'aguardando câmera' },
      { nome: 'Vendas', curto: 'Vendas', sub: 'no balcão', v: vLoja, meta: a.entradas != null ? 0.25 : null },
      { nome: 'Com cadastro', curto: 'Cadastro', sub: 'dá pra chamar', v: vLoja != null && pc != null ? Math.round(vLoja * pc) : null, meta: M.cadastro },
      volta,
    ];
    return [
      { nome: 'Visitas', curto: 'Visitas', sub: 'perfil IG (anúncio) + TikTok', v: (a.visitas != null || a.ttPerfil != null) ? (a.visitas || 0) + (a.ttPerfil || 0) : null },
      { nome: 'Conversas', curto: 'Conversas', sub: 'WhatsApp e Direct', v: null, falta: 'precisa de sistema no WhatsApp' },
      { nome: 'Vendas online', curto: 'Vendas', sub: 'com frete', v: vOn, falta: 'chega com o leitor 2.3' },
      { nome: 'Com cadastro', curto: 'Cadastro', sub: 'estimado', v: vOn != null && pc != null ? Math.round(vOn * pc) : null, meta: M.cadastro, falta: 'chega com o leitor 2.3' },
    ];
  }
  const s = a.snap, mesSnap = per === 'mes';
  const comCad = mesSnap && s && s.vendasMes && s.semCadMes != null ? s.vendasMes - s.semCadMes
    : a.vendasDet ? Math.round((a.vendas || 0) * (1 - a.semcadDet / a.vendasDet)) : null;
  return [
    { nome: 'Visualizações', curto: 'Views', sub: 'pago + orgânico', v: add(a.imp, a.igViews, a.ttViews) },
    { nome: 'Seguidores', curto: 'Seguiram', sub: 'Instagram + TikTok', v: add(a.igGanhos, a.ttCresc) },
    { nome: 'Na loja', curto: 'Na loja', sub: 'câmera da porta', v: a.entradas, falta: 'aguardando câmera' },
    { nome: 'Vendas', curto: 'Vendas', sub: a.online ? `${qtd(a.vendas - a.online)} loja · ${qtd(a.online)} online` : 'loja + online', v: a.vendas, meta: a.entradas != null ? 0.25 : null },
    { nome: 'Com cadastro', curto: 'Cadastro', sub: 'dá pra chamar', v: comCad, meta: M.cadastro },
    { nome: 'Voltaram', curto: 'Voltaram', sub: 'no mês', v: s ? s.voltaram : null, taxaFixa: s && s.compraram ? s.voltaram / s.compraram : null, meta: 0.20, falta: 'chega com o leitor' },
  ];
}

// Taxa de passagem de cada etapa (da anterior que tem dado) e o status contra a meta
function taxasFunil(E) {
  let ant = null;
  E.forEach((e, i) => {
    if (e.v != null && ant && ant.v) {
      e.pulou = i - E.indexOf(ant) > 1; e.de = ant.nome;
      e.taxa = e.taxaFixa != null ? e.taxaFixa : e.pulou ? null : e.v / ant.v;
      e.st = e.meta != null && e.taxa != null ? status(e.taxa, e.meta, 'up') : 'info';
    }
    if (e.v != null) ant = e;
  });
  const ruins = E.filter(e => e.st === 'bad' || e.st === 'warn').sort((x, y) => x.taxa / x.meta - y.taxa / y.meta);
  return ruins[0] || null;
}

const nCompacto = v => v == null ? '—' : OCULTO() ? '••' : v >= 1e6 ? nf1.format(v / 1e6) + ' mi' : v >= 1e4 ? nf0.format(v / 1e3) + ' mil' : v >= 1e3 ? nf1.format(v / 1e3) + ' mil' : nf0.format(v);
const pctF = v => v == null ? '—' : pct(v, v < 0.1 ? 1 : 0);

// A fita: largura de cada etapa em escala log (as etapas vão de milhões a dezenas), curvas suaves entre elas
function fitaSVG(E, orient, pior) {
  const id = 'fn' + (++funilSeq), N = E.length, vert = orient !== 'h';
  const conhecidos = E.map(e => e.v).filter(v => v != null && v > 0);
  const lmax = Math.log10(1 + Math.max(1, ...conhecidos)), lmin = Math.log10(1 + Math.min(...(conhecidos.length ? conhecidos : [1])));
  let t = E.map(e => e.v != null && e.v > 0 ? (lmax === lmin ? 1 : (Math.log10(1 + e.v) - lmin) / (lmax - lmin)) : null);
  t = t.map((x, i) => {
    if (x != null) return x;
    let a = null, b = null;
    for (let j = i - 1; j >= 0; j--) if (t[j] != null) { a = t[j]; break; }
    for (let j = i + 1; j < N; j++) if (t[j] != null) { b = t[j]; break; }
    return a != null && b != null ? (a + b) / 2 : a != null ? a * 0.8 : b != null ? b : 0.5;
  });
  const W = 340, f2 = n => Math.round(n * 10) / 10;
  let s = '';
  if (vert) {
    const rowH = 66, pad = 4, H = pad * 2 + N * rowH, cx = 176, hMin = 22, hMax = 66;
    const hw = t.map(x => hMin + (hMax - hMin) * x), yc = E.map((_, i) => pad + rowH * (i + 0.5)), k = rowH * 0.5;
    let L = `M${f2(cx - hw[0])},${pad} L${f2(cx - hw[0])},${f2(yc[0])}`, R = '';
    for (let i = 1; i < N; i++) L += ` C${f2(cx - hw[i - 1])},${f2(yc[i - 1] + k)} ${f2(cx - hw[i])},${f2(yc[i] - k)} ${f2(cx - hw[i])},${f2(yc[i])}`;
    L += ` L${f2(cx - hw[N - 1])},${H - pad} L${f2(cx + hw[N - 1])},${H - pad} L${f2(cx + hw[N - 1])},${f2(yc[N - 1])}`;
    for (let i = N - 1; i > 0; i--) R += ` C${f2(cx + hw[i])},${f2(yc[i] - k)} ${f2(cx + hw[i - 1])},${f2(yc[i - 1] + k)} ${f2(cx + hw[i - 1])},${f2(yc[i - 1])}`;
    const d = L + R + ` L${f2(cx + hw[0])},${pad} Z`;
    s += `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Funil: ${esc(E.map(e => e.nome + ' ' + (e.v == null ? 'sem dado' : e.v)).join(', '))}">
      <defs><linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4b3df0"/><stop offset=".5" stop-color="#8b3fe0"/><stop offset="1" stop-color="#e2467f"/></linearGradient>
      <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".30"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <pattern id="${id}h" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#12162b" fill-opacity=".55"/><line x1="0" y1="0" x2="0" y2="8" stroke="#fff" stroke-opacity=".22" stroke-width="3"/></pattern>
      <clipPath id="${id}c"><path d="${d}"/></clipPath></defs>`;
    for (let i = 1; i < N; i++) s += `<line class="fn-sep" x1="0" x2="${W}" y1="${pad + rowH * i}" y2="${pad + rowH * i}"/>`;
    s += `<path d="${d}" fill="url(#${id}g)"/>`;
    s += `<g clip-path="url(#${id}c)">`;
    E.forEach((e, i) => { if (e.v == null) s += `<rect x="0" y="${pad + rowH * i}" width="${W}" height="${rowH}" fill="url(#${id}h)"/>`; });
    s += `<rect class="fn-shine fn-shine-v" x="0" y="-120" width="${W}" height="120" fill="url(#${id}s)"/></g>`;
    E.forEach((e, i) => {
      const y = yc[i];
      s += `<text class="fn-lbl" x="2" y="${f2(y - 3)}">${esc(e.nome)}</text><text class="fn-sub" x="2" y="${f2(y + 13)}">${esc(e.sub || '')}</text>`;
      const p = e.v == null ? '—' : i === 0 ? '100%' : e.taxa != null ? pctF(e.taxa) : '';
      s += `<text class="fn-pct" x="${cx}" y="${f2(y + 4.5)}" text-anchor="middle">${p}</text>`;
      if (e.v == null) s += `<text class="fn-falta" x="${W - 2}" y="${f2(y + 4)}" text-anchor="end">${esc(e.falta || 'sem dado')}</text>`;
      else {
        s += `<text class="fn-num" x="${W - 2}" y="${f2(y + 1)}" text-anchor="end">${OCULTO() ? '••' : nf0.format(e.v)}</text>`;
        if (i && e.meta != null && e.taxa != null) s += `<text class="fn-meta fn-${e.st}" x="${W - 2}" y="${f2(y + 16)}" text-anchor="end">${e.st === 'good' ? '▲' : '▼'} meta ${pctF(e.meta)}</text>`;
      }
      if (pior && e === pior) s += `<circle class="fn-pulse" cx="${f2(cx + hw[i] + 9)}" cy="${f2(y)}" r="5" fill="#f87171"/><circle cx="${f2(cx + hw[i] + 9)}" cy="${f2(y)}" r="3.5" fill="#f87171"/>`;
    });
    return s + `</svg>`;
  }
  // horizontal (como a inspiração)
  const H = 236, cy = 116, hMin = 13, hMax = 64, cw = W / N;
  const hh = t.map(x => hMin + (hMax - hMin) * x), xc = E.map((_, i) => cw * (i + 0.5)), k = cw * 0.5;
  let T = `M0,${f2(cy - hh[0])} L${f2(xc[0])},${f2(cy - hh[0])}`, B = '';
  for (let i = 1; i < N; i++) T += ` C${f2(xc[i - 1] + k)},${f2(cy - hh[i - 1])} ${f2(xc[i] - k)},${f2(cy - hh[i])} ${f2(xc[i])},${f2(cy - hh[i])}`;
  T += ` L${W},${f2(cy - hh[N - 1])} L${W},${f2(cy + hh[N - 1])} L${f2(xc[N - 1])},${f2(cy + hh[N - 1])}`;
  for (let i = N - 1; i > 0; i--) B += ` C${f2(xc[i] - k)},${f2(cy + hh[i])} ${f2(xc[i - 1] + k)},${f2(cy + hh[i - 1])} ${f2(xc[i - 1])},${f2(cy + hh[i - 1])}`;
  const d = T + B + ` L0,${f2(cy + hh[0])} Z`;
  s += `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Funil: ${esc(E.map(e => e.nome + ' ' + (e.v == null ? 'sem dado' : e.v)).join(', '))}">
    <defs><linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4b3df0"/><stop offset=".5" stop-color="#8b3fe0"/><stop offset="1" stop-color="#e2467f"/></linearGradient>
    <linearGradient id="${id}s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".30"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <pattern id="${id}h" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#12162b" fill-opacity=".55"/><line x1="0" y1="0" x2="0" y2="8" stroke="#fff" stroke-opacity=".22" stroke-width="3"/></pattern>
    <clipPath id="${id}c"><path d="${d}"/></clipPath></defs>`;
  for (let i = 1; i < N; i++) s += `<line class="fn-sep" x1="${f2(cw * i)}" x2="${f2(cw * i)}" y1="36" y2="196"/>`;
  s += `<path d="${d}" fill="url(#${id}g)"/><g clip-path="url(#${id}c)">`;
  E.forEach((e, i) => { if (e.v == null) s += `<rect x="${f2(cw * i)}" y="0" width="${f2(cw)}" height="${H}" fill="url(#${id}h)"/>`; });
  s += `<rect class="fn-shine fn-shine-h" x="-120" y="0" width="120" height="${H}" fill="url(#${id}s)"/></g>`;
  E.forEach((e, i) => {
    const x = xc[i];
    s += `<text class="fn-lbl fn-sm" x="${f2(x)}" y="18" text-anchor="middle">${esc(e.curto || e.nome)}</text>`;
    const p = e.v == null ? '—' : i === 0 ? '100%' : e.taxa != null ? pctF(e.taxa) : '';
    s += `<text class="fn-pct" x="${f2(x)}" y="${cy + 4.5}" text-anchor="middle">${p}</text>`;
    if (e.v == null) s += `<text class="fn-falta fn-xs" x="${f2(x)}" y="214" text-anchor="middle">sem dado</text>`;
    else {
      s += `<text class="fn-num fn-sm" x="${f2(x)}" y="214" text-anchor="middle">${nCompacto(e.v)}</text>`;
      if (i && e.meta != null && e.taxa != null) s += `<text class="fn-meta fn-xs fn-${e.st}" x="${f2(x)}" y="230" text-anchor="middle">${e.st === 'good' ? '▲' : '▼'} meta ${pctF(e.meta)}</text>`;
    }
    if (pior && e === pior) s += `<circle class="fn-pulse" cx="${f2(x)}" cy="${f2(cy - hh[i] - 9)}" r="5" fill="#f87171"/><circle cx="${f2(x)}" cy="${f2(cy - hh[i] - 9)}" r="3.5" fill="#f87171"/>`;
  });
  return s + `</svg>`;
}

// Números do período (estilo painel de anúncios), com comparação ao período anterior
const brlMil = v => v == null ? '—' : OCULTO() ? 'R$ ' + MASK : Math.abs(v) >= 1e4 ? 'R$ ' + nf0.format(v / 1e3) + ' mil' : brl0(v);
function ltvAtual() { const l = ((S.data && S.data.clientes) || []).filter(r => r.ltv != null && r.ltvCli); return l.length ? l[l.length - 1].ltv : null; }
function tilesFunil(tipo, a, b) {
  const div = (x, y) => x != null && y ? x / y : null;
  const add = (...v) => v.some(x => x != null) ? v.reduce((t, x) => t + (x || 0), 0) : null;
  const og = x => (x.origens || {});
  const T = tipo === 'pago' ? [
    { cob: ['gasto'], n: 'Investimento', f: x => x.gasto, fmt: brlMil, dir: 'neutro' },
    { cob: ['ads'], n: 'CPM', f: x => div(x.gasto, x.imp) != null ? div(x.gasto, x.imp) * 1000 : null, fmt: brl, dir: 'down' },
    { cob: ['ads'], n: 'CPC', f: x => div(x.gasto, x.cliques), fmt: brl, dir: 'down' },
    { cob: ['ads'], n: 'CTR', f: x => div(x.cliques, x.imp), fmt: v => pct(v, 1), dir: 'up' },
    { cob: ['ads'], n: 'Custo/seguidor', f: x => div(x.gasto, x.segAds), fmt: brl, dir: 'down' },
    { cob: ['ads'], n: 'Custo/visita', f: x => div(x.gasto, x.visitas), fmt: brl, dir: 'down' },
    { cob: ['ads', 'novos'], n: 'CAC', f: x => div(x.gasto, clientesEst(x).pago), fmt: brl0, dir: 'down', sub: 'estimado' },
    { cob: ['ads', 'novos'], n: 'Clientes', f: x => (x.origens && (x.origens.Instagram || x.origens.TikTok)) ? clientesEst(x).pago : null, fmt: qtd, dir: 'up', sub: 'estimado' },
    { cob: ['ads'], n: 'Seguidores', f: x => x.segAds, fmt: qtd, dir: 'up', sub: 'pelos anúncios' },
  ] : tipo === 'loja' ? [
    { cob: ['fat'], n: 'Faturamento', f: x => x.fat != null ? x.fat - (x.onlineValor || 0) : null, fmt: brlMil, dir: 'up' },
    { cob: ['vendas'], n: 'Vendas', f: x => x.vendas != null ? x.vendas - (x.online || 0) : null, fmt: qtd, dir: 'up' },
    { cob: ['vendas'], n: 'Ticket médio', f: x => div(x.fat != null ? x.fat - (x.onlineValor || 0) : null, x.vendas != null ? x.vendas - (x.online || 0) : null), fmt: brl0, dir: 'up' },
    { cob: ['pecas'], n: 'Peças/venda', f: x => div(x.pecas, x.vendasP), fmt: dec1, dir: 'up' },
    { n: 'Com cadastro', f: x => x._pc, fmt: v => pct(v), dir: 'up', semDelta: true, sub: 'meta 90%' },
    { cob: ['gasto', 'novos'], n: 'CAC', f: x => div(x.gasto, x.novos), fmt: brl0, dir: 'down', sub: 'por cliente' },
  ] : tipo === 'online' ? [
    { cob: ['online'], n: 'Vendas online', f: x => x.online, fmt: qtd, dir: 'up', sub: 'com frete' },
    { cob: ['online'], n: 'Faturamento', f: x => x.onlineValor, fmt: brlMil, dir: 'up', sub: 'online' },
    { cob: ['online'], n: 'Ticket online', f: x => div(x.onlineValor, x.online), fmt: brl0, dir: 'up' },
    { cob: ['online', 'fat'], n: '% do total', f: x => div(x.onlineValor, x.fat), fmt: v => pct(v, 1), dir: 'up', sub: 'do faturamento' },
    { cob: ['ads'], n: 'Visitas perfil', f: x => x.visitas, fmt: qtd, dir: 'up', sub: 'anúncios' },
    { cob: ['gasto', 'novos'], n: 'CAC', f: x => div(x.gasto, x.novos), fmt: brl0, dir: 'down', sub: 'por cliente' },
  ] : tipo === 'organico' ? [
    { cob: ['igCont','ttVideos'], n: 'Conteúdos', f: x => add(x.igCont, x.ttVideos), fmt: qtd, dir: 'up' },
    { cob: ['igViews','ttViews'], n: 'Views/post', f: x => div(add(x.igViews, x.ttViews), add(x.igCont, x.ttVideos)), fmt: v => nCompacto(v == null ? null : Math.round(v)), dir: 'up' },
    { cob: ['igInter','igViews'], n: 'Engajamento', f: x => div(add(x.igInter, x.ttInter), add(x.igViews, x.ttViews)), fmt: v => pct(v, 1), dir: 'up' },
    { cob: ['ttPerfil'], n: 'Perfil TikTok', f: x => x.ttPerfil, fmt: qtd, dir: 'up', sub: 'visitas' },
    { n: 'Instagram', f: x => x.igTotal, fmt: nCompacto, dir: 'up', sub: 'seguidores', semDelta: true },
    { n: 'TikTok', f: x => x.ttTotal, fmt: nCompacto, dir: 'up', sub: 'seguidores', semDelta: true },
  ] : [
    { cob: ['fat'], n: 'Faturamento', f: x => x.fat, fmt: brlMil, dir: 'up' },
    { cob: ['vendas'], n: 'Ticket médio', f: x => div(x.fat, x.vendas), fmt: brl0, dir: 'up' },
    { cob: ['novos'], n: 'Clientes novos', f: x => x.novos, fmt: qtd, dir: 'up' },
    { cob: ['gasto'], n: 'Investido', f: x => x.gasto, fmt: brlMil, dir: 'neutro', sub: 'anúncios' },
    { cob: ['gasto','fat'], n: 'Venda por R$ 1', f: x => div(x.fat, x.gasto), fmt: v => v == null ? '—' : OCULTO() ? '••' : 'R$ ' + nf0.format(v), dir: 'up', sub: 'por R$ 1 em anúncio' },
    { cob: ['igCont','ttVideos'], n: 'Conteúdos', f: x => add(x.igCont, x.ttVideos), fmt: qtd, dir: 'up', sub: 'publicados' },
    { cob: ['gasto', 'novos'], n: 'CAC', f: x => div(x.gasto, x.novos), fmt: brl0, dir: 'down', sub: 'por cliente' },
    { n: 'LTV', f: () => ltvAtual(), fmt: brl0, dir: 'up', semDelta: true, sub: 'por cliente' },
    { n: 'LTV ÷ CAC', f: x => div(ltvAtual(), div(x.gasto, x.novos)), fmt: v => v == null ? '—' : OCULTO() ? '••' : nf1.format(v) + 'x', dir: 'up', semDelta: true, sub: 'bom: acima de 3x' },
  ];
  return `<div class="ktiles">${T.map(t => {
    const cobre = !t.cob || t.cob.every(k => (b.dias[k] || 0) >= 0.7 * (a.dias[k] || 0));
    const v = t.f(a), w = t.f(b), dl = !t.semDelta && cobre && v != null && w ? v / w - 1 : null;
    const bom = dl == null || t.dir === 'neutro' ? '' : (t.dir === 'up' ? dl >= 0 : dl <= 0) ? 'up' : 'down';
    return `<div class="kt"><div class="kt-l">${esc(t.n)}</div><div class="kt-v num">${t.fmt(v)}</div><div class="kt-d">${dl != null && isFinite(dl) ? `<span class="${bom}">${dl >= 0 ? '▲' : '▼'} ${pct(Math.abs(dl), Math.abs(dl) < 0.1 ? 1 : 0)}</span>` : t.sub ? esc(t.sub) : '&nbsp;'}</div></div>`;
  }).join('')}</div>`;
}

function telaFunil() {
  const hoje = hojeISO(), tipo = S.funilTipo || 'geral', perF = S.funilCustom && S.fDe && S.fAte ? 'custom' : S.periodo, J = janelaFunil(perF, hoje);
  // anúncios e redes chegam com o boletim da manhã: compara períodos do mesmo tamanho até o último dia com dado
  const D = S.data || {}, fonte = tipo === 'pago' ? (D.anuncios || []) : (D.organico || []), ultimoDado = fonte.map(r => r.data).filter(x => x <= hoje).sort().pop();
  const fimRedes = (tipo === 'pago' || tipo === 'organico') && ultimoDado && ultimoDado < J.fim && ultimoDado >= J.ini ? ultimoDado : J.fim;
  const dias = Math.round((Date.parse(fimRedes) - Date.parse(J.ini)) / 864e5);
  const a = somaFunil(J.ini, fimRedes), b = somaFunil(J.iniA, (tipo === 'pago' || tipo === 'organico') ? addDias(J.iniA, dias) : J.fimA);
  const E = etapasFunil(tipo, a, perF), pior = taxasFunil(E), orient = S.funilOrient || 'h';
  a._pc = pCadFunil(a, perF);
  const titulo = { geral: 'Funil geral', pago: 'Tráfego pago · Meta Ads', organico: 'Orgânico · Instagram + TikTok', loja: 'Vendas · Loja física', online: 'Vendas · Online' }[tipo];
  let h = `<div class="seg seg-tit" role="group" aria-label="Funil de tráfego"><span class="seg-l">Tráfego</span>${FUNIL_TIPOS.map(([k, t]) => `<button data-act="ftipo" data-v="${k}" aria-pressed="${tipo === k}">${t}</button>`).join('')}</div>`;
  h += `<div class="seg seg-tit" role="group" aria-label="Funil de vendas"><span class="seg-l">Vendas</span>${FUNIL_VENDAS.map(([k, t]) => `<button data-act="ftipo" data-v="${k}" aria-pressed="${tipo === k}">${t}</button>`).join('')}</div>`;
  h += `<div class="seg" role="group" aria-label="Período">${[['hoje', 'Hoje'], ['7d', '7 dias'], ['mes', 'Mês']].map(([k, t]) => `<button data-per="${k}" aria-pressed="${perF === k}">${t}</button>`).join('')}<button data-act="fCustom" aria-pressed="${!!S.funilCustom}">Escolher</button></div>`;
  if (S.funilCustom) h += `<div class="card cli-datas"><label>De<input type="date" id="fDe" value="${esc(S.fDe || addDias(hoje, -29))}" max="${hoje}"></label><label>Até<input type="date" id="fAte" value="${esc(S.fAte || hoje)}" max="${hoje}"></label><button class="btn" data-act="fAplicar">Ver</button></div>`;
  if (S.funilCustom && !(S.fDe && S.fAte)) return h + `<div class="card"><div class="hint">Escolha as datas e toque em <b>Ver</b>.</div></div>`;
  h += `<div class="fpanel fade-in"><div class="fpanel-h"><div><div class="fpanel-t">${titulo}</div><div class="fpanel-a">${cap(J.nome)}${fimRedes !== J.fim ? ' · até ' + ddmm(fimRedes) : ''}</div></div>
    <button class="fpanel-b" data-act="forient" aria-label="Girar o funil">${orient === 'h' ? '↕' : '↔'}</button></div>
    ${fitaSVG(E, orient, pior)}`;
  const falta = E.filter(e => e.v == null);
  if (pior) h += `<div class="fpanel-ins"><span class="fn-dot"></span><div><div class="fi-l">Onde está perdendo mais</div><div class="fi-v">${esc(pior.de)} → ${esc(pior.nome)} <span>${pctF(pior.taxa)} · meta ${pctF(pior.meta)}</span></div></div></div>`;
  else if (E.some(e => e.st === 'good')) h += `<div class="fpanel-ins ok">Todas as passagens com meta estão no verde.</div>`;
  if (falta.length) h += `<div class="fpanel-ins dim">Sem dado ainda: ${falta.map(e => esc(e.nome) + ' (' + esc(e.falta || 'sem dado') + ')').join(' · ')}</div>`;
  if (perF === 'hoje' && (tipo === 'pago' || tipo === 'organico')) h += `<div class="fpanel-ins dim">Anúncios e redes chegam com o boletim da manhã. Veja 7 dias ou Mês.</div>`;
  if (tipo === 'pago' || tipo === 'organico') h += `<div class="fpanel-ins dim">Clientes: quem respondeu "Instagram" no cadastro, dividido entre anúncio e orgânico pela proporção de seguidores que cada um trouxe.</div>`;
  if (tipo === 'online') h += `<div class="fpanel-ins dim">Online = vendas com frete na Phibo. Pra separar WhatsApp e Direct, dá pra criar formas de pagamento por canal no Phibo.</div>`;
  h += `</div>`;
  h += `<div class="card"><div class="card-h"><div class="card-t">Números do período</div><div class="card-a">vs ${esc(J.nomeA)}</div></div>${tilesFunil(tipo, a, b)}</div>`;
  const rs = S.redeSel === 'ig' ? 'ig' : 'tt';
  h += `<div class="sec-t">Redes · dia a dia${J.custom ? ' · ' + esc(J.nome) : ''}</div><div class="seg" role="group" aria-label="Rede">${[['tt', 'TikTok'], ['ig', 'Instagram']].map(([k, n]) => `<button data-act="rede" data-v="${k}" aria-pressed="${rs === k}">${n}</button>`).join('')}</div>` + cardRede(rs, J.custom ? J : null);
  h += cardBio(J);
  return h;
}

/* ---------------- link da bio (belor-bh.github.io): visitas e cliques, Instagram x TikTok ---------------- */
function somaBio(ini, fim) {
  const t = {}; BIO_COLS.forEach(k => t[k] = 0); let tem = false;
  ((S.data && S.data.bio) || []).forEach(r => { if (r.data >= ini && r.data <= fim) { tem = true; BIO_COLS.forEach(k => t[k] += r[k] || 0); } });
  return tem ? t : null;
}
function cardBio(J) {
  const a = somaBio(J.ini, J.fim), b = somaBio(J.iniA, J.fimA);
  let h = `<div class="sec-t">Link da bio · ${esc(J.nome)}</div>`;
  if (!a) return h + `<div class="card"><div class="hint">Ainda sem visitas nesse período. A contagem do link da bio começou em 19/11.</div></div>`;
  const tile = (p, nome) => {
    const vis = a[p + '_visitas'], wa = a[p + '_whats'], taxa = vis ? wa / vis : null, ant = b ? b[p + '_whats'] : null;
    return `<div class="tile"><div class="tile-l">${nome} · WhatsApp</div><div class="tile-v num">${qtd(wa)}<small> de ${qtd(vis)} visitas</small></div>
      <div class="tile-d">${taxa != null ? pct(taxa) + ' clicaram' : '—'}${ant != null ? ' · antes ' + qtd(ant) : ''}</div>
      <div class="tile-d">VIP ${qtd(a[p + '_vip'])} · Site ${qtd(a[p + '_site'])} · Loja ${qtd(a[p + '_loja'])}</div></div>`;
  };
  return h + `<div class="tiles">${tile('ig', 'Instagram')}${tile('tt', 'TikTok')}</div>`;
}

/* ---------------- redes: TikTok e Instagram (mês a mês e dia a dia) ---------------- */
const REDES = {
  tt: { nome: 'TikTok', sigla: 'TT', conta: '@belo_estilobh', views: 'ttViews', cont: 'ttVideos', contNome: ['vídeo', 'vídeos'], extra: 'ttPerfil', extraNome: 'Visitas ao perfil', extraCurto: 'visitas', total: 'ttTotal' },
  ig: { nome: 'Instagram', sigla: 'IG', conta: '@belor_bh', views: 'igViews', cont: 'igCont', contNome: ['post', 'posts'], extra: 'igAlcance', extraNome: 'Alcance', extraCurto: 'alcance', total: 'igTotal', ganhos: 'igGanhos', perdidos: 'igPerdidos' },
};
const diaSem = iso => DSEM[new Date(iso + 'T12:00:00Z').getUTCDay()];
// saldo de seguidores de um dia: diferença do total com o dia anterior; no Instagram, se faltar, ganhos − perdidos
function saldoDia(R, org, iso) {
  const i = org.findIndex(r => r.data === iso); if (i < 0) return null;
  const r = org[i], ant = org.find(x => x.data === addDias(iso, -1));
  if (r[R.total] != null && ant && ant[R.total] != null) return r[R.total] - ant[R.total];
  if (R.ganhos && r[R.ganhos] != null && r[R.perdidos] != null) return r[R.ganhos] - r[R.perdidos];
  return null;
}
function redeMes(R, org, ini, fim, fimTotal) {
  const rs = org.filter(r => r.data >= ini && r.data <= fim);
  const nDias = Math.round((Date.parse(fim) - Date.parse(ini)) / 864e5) + 1;
  const soma = k => { const v = rs.filter(r => r[k] != null); return v.length ? v.reduce((t, r) => t + r[k], 0) : null; };
  const views = soma(R.views), cont = soma(R.cont);
  const ex = rs.filter(r => r[R.extra] != null);
  const tot = org.filter(r => r[R.total] != null && r.data <= (fimTotal || fim));
  const fimT = tot.filter(r => r.data >= ini).pop(), iniT = tot.filter(r => r.data < ini).pop() || tot.find(r => r.data >= ini);
  let segDia = null;
  if (fimT && iniT && fimT.data > iniT.data) segDia = (fimT[R.total] - iniT[R.total]) / ((Date.parse(fimT.data) - Date.parse(iniT.data)) / 864e5);
  else if (R.ganhos) { const g = rs.filter(r => r[R.ganhos] != null && r[R.perdidos] != null); if (g.length) segDia = g.reduce((t, r) => t + r[R.ganhos] - r[R.perdidos], 0) / g.length; }
  let melhor = null; rs.forEach(r => { if (r[R.views] != null && (!melhor || r[R.views] > melhor[R.views])) melhor = r; });
  return { temDado: rs.some(r => r[R.views] != null || r[R.extra] != null), viewsDia: views != null ? views / nDias : null, porCont: views != null && cont ? views / cont : null, cont, extraDia: ex.length ? ex.reduce((t, r) => t + r[R.extra], 0) / ex.length : null, segDia, melhor };
}
function graficoRede(R, org, fim, cls, N0) {
  const N = N0 || 30, dias = []; for (let i = N - 1; i >= 0; i--) dias.push(addDias(fim, -i));
  const val = dias.map(d => { const r = org.find(x => x.data === d); return r && r[R.views] != null ? r[R.views] : null; });
  const ok = val.filter(v => v != null); if (!ok.length) return '';
  const media = ok.reduce((t, v) => t + v, 0) / ok.length, max = Math.max(...ok, media) || 1;
  const W = 320, H = 112, top = 14, base = 92, bw = W / N, f1 = v => v.toFixed(1);
  let s = `<svg class="rd-svg ${cls}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(R.nome)}: visualizações por dia nos últimos 30 dias, média ${nf0.format(Math.round(media))}">`;
  val.forEach((v, i) => {
    const x = i * bw + bw * 0.16, w = bw * 0.68;
    if (v == null) { s += `<rect class="rd-vazio" x="${f1(x)}" y="${base - 2}" width="${f1(w)}" height="2" rx="1"/>`; return; }
    const hgt = Math.max(2, (v / max) * (base - top));
    s += `<rect class="rd-bar ${v >= media ? 'acima' : 'abaixo'}" x="${f1(x)}" y="${f1(base - hgt)}" width="${f1(w)}" height="${f1(hgt)}" rx="2"><title>${ddmm(dias[i])}: ${nf0.format(v)} visualizações</title></rect>`;
  });
  const ym = base - (media / max) * (base - top);
  s += `<line class="rd-media" x1="0" x2="${W}" y1="${f1(ym)}" y2="${f1(ym)}"/><text class="rd-mt" x="${W - 2}" y="${f1(ym - 4)}" text-anchor="end">média ${nCompacto(Math.round(media))}</text>`;
  [[0, 'start', 1], [Math.round((N - 1) / 3), 'middle'], [Math.round((N - 1) * 2 / 3), 'middle'], [N - 1, 'end', W - 1]].forEach(([i, an, x]) => { s += `<text class="rd-x" x="${f1(x != null ? x : i * bw + bw / 2)}" y="${H - 4}" text-anchor="${an}">${ddmm(dias[i])}</text>`; });
  return s + '</svg>';
}
function cardRede(k, JC) {
  const R = REDES[k], org = (S.data && S.data.organico) || [], hoje = hojeISO();
  const comDado = org.filter(r => r.data <= hoje && (r[R.views] != null || r[R.extra] != null));
  if (!comDado.length) return '';
  let ult = comDado[comDado.length - 1].data, ini = ult.slice(0, 8) + '01';
  let pFim = addDias(ini, -1), pIni = pFim.slice(0, 8) + '01';
  let mA = MES[+ult.slice(5, 7) - 1], mB = MES[+pFim.slice(5, 7) - 1], txtSub = null;
  if (JC) { ini = JC.ini; ult = JC.fim < ult ? JC.fim : ult; pIni = JC.iniA; pFim = JC.fimA; mA = JC.nome; mB = 'os ' + JC.nomeA; txtSub = `${JC.nome}, por dia, comparado com os ${JC.nomeA}`; }
  const a = redeMes(R, org, ini, ult, JC ? ult : hoje), b = redeMes(R, org, pIni, pFim);
  const tot = org.filter(r => r[R.total] != null && r.data <= (JC ? ult : hoje)).pop();
  const fN = v => nCompacto(v == null ? null : Math.round(v));
  const fS = v => v == null ? '—' : OCULTO() ? '••' : (v >= 0 ? '+' : '−') + nf0.format(Math.abs(Math.round(v)));
  const tile = (n, v, w, fmt, sub) => {
    const dl = b.temDado && v != null && w ? v / w - 1 : null;
    return `<div class="kt"><div class="kt-l">${esc(n)}</div><div class="kt-v num">${fmt(v)}</div><div class="kt-d">${dl != null && isFinite(dl) ? `<span class="${dl >= 0 ? 'up' : 'down'}">${dl >= 0 ? '▲' : '▼'} ${pct(Math.abs(dl))}</span> vs ${JC ? 'antes' : mB.slice(0, 3)}` : esc(sub || '')}</div></div>`;
  };
  let h = `<div class="card rede rede-${k} fade-in"><div class="rede-h"><span class="rede-logo" aria-hidden="true">${R.sigla}</span><div class="rede-n"><div class="rede-t">${R.nome}</div><div class="rede-c">${R.conta}</div></div>
    <div class="rede-tot"><b class="num">${tot ? fN(tot[R.total]) : '—'}</b><span>${tot ? 'seguidores · ' + ddmm(tot.data) : 'seguidores'}</span></div></div>`;
  h += `<div class="rede-sub">${txtSub || `${cap(mA)} até ${ddmm(ult)}, por dia, comparado com ${mB}`}</div>`;
  h += `<div class="ktiles k4">
    ${tile('Views dos posts/dia', a.viewsDia, b.viewsDia, fN, 'pela data do post')}
    ${tile('Média por ' + R.contNome[0], a.porCont, b.porCont, fN, (a.cont || 0) + ' ' + R.contNome[a.cont === 1 ? 0 : 1])}
    ${tile(R.extraNome + '/dia', a.extraDia, b.extraDia, fN, '')}
    ${tile('Seguidores/dia', a.segDia, b.segDia, fS, 'pelo total')}
  </div>`;
  const dlV = a.viewsDia != null && b.viewsDia ? a.viewsDia / b.viewsDia - 1 : null;
  const dlE = a.extraDia != null && b.extraDia ? a.extraDia / b.extraDia - 1 : null;
  if (dlV != null || a.melhor) h += `<div class="rd-ins ${dlV == null ? '' : dlV >= 0 ? 'bom' : 'ruim'}">${dlV != null ? `Views dos posts ${pct(Math.abs(dlV))} ${dlV >= 0 ? 'acima' : 'abaixo'} ${JC ? 'dos ' + JC.nomeA : 'de ' + mB}${JC ? '.' : ' (os do fim do mês ainda estão somando).'}` : ''}${dlE != null ? ` ${R.extraNome} ${pct(Math.abs(dlE))} ${dlE >= 0 ? 'acima' : 'abaixo'}.` : ''}${a.melhor ? ` Melhor dia ${JC ? 'do período' : 'do mês'}: <b>${diaSem(a.melhor.data)} ${ddmm(a.melhor.data)}</b> com ${nf0.format(a.melhor[R.views])} views.` : ''}</div>`;
  const nG = JC ? Math.min(92, Math.max(7, Math.round((Date.parse(ult) - Date.parse(ini)) / 864e5) + 1)) : 30;
  h += `<div class="rd-tit">${JC ? esc(JC.nome) : 'Últimos 30 dias'} · visualizações</div>${graficoRede(R, org, ult, 'rd-' + k, nG)}
    <div class="rd-leg"><span><i class="lg acima"></i>acima da média</span><span><i class="lg abaixo"></i>abaixo</span><span><i class="lg vazio"></i>sem post</span></div>`;
  const ult14 = []; for (let i = 0; i < 14; i++) ult14.push(addDias(ult, -i));
  const rs = ult14.map(d => org.find(r => r.data === d) || { data: d });
  const vs = rs.map(r => r[R.views]).filter(v => v != null), mx = Math.max(1, ...vs), md = vs.length ? vs.reduce((t, v) => t + v, 0) / vs.length : null;
  h += `<div class="rd-tit">Dia a dia</div><div class="rd-lista">`;
  rs.forEach(r => {
    const v = r[R.views], c = r[R.cont], e = r[R.extra], sd = saldoDia(R, org, r.data);
    const det = [c != null ? c + ' ' + R.contNome[c === 1 ? 0 : 1] : null, e != null ? nf0.format(e) + ' ' + R.extraCurto : null, sd != null ? fS(sd) + ' seg.' : null].filter(Boolean).join(' · ');
    h += `<div class="rd-row"><div class="rd-d"><b>${diaSem(r.data)}</b><span>${ddmm(r.data)}</span></div>
      <div class="rd-m"><div class="rd-top"><span class="rd-v num">${v != null ? nf0.format(v) + ' <i>views</i>' : '<i>sem post</i>'}</span>${v != null && md != null ? `<span class="rd-sel ${v >= md ? 'up' : 'down'}">${v >= md ? '▲' : '▼'}</span>` : ''}</div>
      <div class="rd-trilho"><span class="rd-fill ${v != null && md != null && v >= md ? 'acima' : 'abaixo'}" style="width:${v != null ? Math.max(2, Math.round(v / mx * 100)) : 0}%"></span></div>
      <div class="rd-det">${det || '&nbsp;'}</div></div></div>`;
  });
  h += `</div><div class="hint">Views contam no dia em que o ${R.contNome[0]} foi publicado. O Metricool fecha os números com 1 a 2 dias de atraso.${k === 'tt' ? ' Seguidores por dia só aparecem quando o Metricool registra o total nos dois dias.' : ''}</div></div>`;
  return h;
}

function telaMes() {
  const hoje = hojeISO(), { y, m, d } = ymd(hoje), M = metas(), c = contexto('mes'), a = c.ag;
  const n = diasNoMes(y, m), abMes = c.abMes, metaDia = c.metaDia;
  let ate = 0; for (let i = 1; i <= d; i++) if (lojaAbre(isoDe(y, m, i))) ate++;
  const restantes = abMes - c.diasCompletos;
  const precisa = Math.max(0, M.meta_mes - a.fat) / Math.max(1, restantes);
  const ritmo = c.diasCompletos ? c.agC.fat / c.diasCompletos : null;
  const proj = ritmo != null ? c.agC.fat + ritmo * restantes : null;
  const prog = a.fat / M.meta_mes, paceFrac = (ate - (lojaAbre(hoje) ? 0.5 : 0)) / abMes;
  // séries acumuladas
  const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y, nPrev = diasNoMes(py, pm);
  const cur = [], prev = [], meta = []; let ac = 0, ap = 0, am = 0;
  for (let i = 1; i <= n; i++) {
    const iso = isoDe(y, m, i);
    if (iso <= hoje) { const r = linhaDe(iso); ac += r ? (r.faturamento || 0) : 0; cur.push(ac); } else cur.push(null);
    if (i <= nPrev) { const r = linhaDe(isoDe(py, pm, i)); ap += r ? (r.faturamento || 0) : 0; prev.push(ap); } else prev.push(null);
    if (lojaAbre(iso)) am += metaDia; meta.push(am);
  }
  const temPrev = (S.data.vendas || []).some(r => r.data.startsWith(`${py}-${String(pm).padStart(2, '0')}`));
  const prevAte = temPrev ? prev[Math.min(d, nPrev) - 1] : null;
  // por dia
  const itens = []; let melhor = null;
  for (let i = 1; i <= n; i++) {
    const iso = isoDe(y, m, i), r = linhaDe(iso), v = r ? r.faturamento : 0;
    if (r && (!melhor || v > melhor.v)) melhor = { v, iso, vendas: r.vendas };
    itens.push({ v, tick: [1, 5, 10, 15, 20, 25, n].includes(i) ? String(i) : '', cls: iso === hoje ? 'today' : iso > hoje ? 'dim' : '', t1: `${cap(DSEML[dowOf(iso)])}, ${ddmm(iso)}`, t2: brl0(v), t3: r && r.vendas ? `${qtd(r.vendas)} vendas · ticket ${brl0(v / r.vendas)}` : r && r.faturamento ? '' : lojaAbre(iso) ? (iso > hoje ? 'ainda vai chegar' : 'sem venda') : 'loja fechada' });
  }
  // dia da semana
  const dsS = [0, 0, 0, 0, 0, 0, 0], dsN = [0, 0, 0, 0, 0, 0, 0];
  (S.data.vendas || []).filter(r => r.data >= addDias(hoje, -55) && r.data < hoje && lojaAbre(r.data)).forEach(r => { const w = dowOf(r.data); dsS[w] += r.faturamento || 0; dsN[w]++; });
  const dsIt = [1, 2, 3, 4, 5, 6].map(w => ({ v: dsN[w] ? dsS[w] / dsN[w] : 0, tick: DSEM[w], t1: cap(DSEML[w]), t2: brl0(dsN[w] ? dsS[w] / dsN[w] : 0), t3: `média de ${dsN[w]} ${dsN[w] === 1 ? 'dia' : 'dias'}` }));
  const piorDs = dsIt.reduce((p, x) => x.v && (!p || x.v < p.v) ? x : p, null);
  let h = `<div class="card hero fade-in"><div class="hero-l">${cap(MES[m - 1])} até agora</div>
    <div class="hero-v num"><small>R$</small>${OCULTO() ? MASK : nf0.format(Math.round(a.fat))}</div>
    <div class="hero-s">de <b>${brl0(M.meta_mes)}</b> · ${qtd(a.vendas)} vendas · ticket <b>${brl0(a.ticket)}</b></div>
    <div class="meter"><div class="meter-row"><span>Meta do mês</span><span><b>${pct(prog)}</b></span></div>
      <div class="track"><div class="fill ${prog >= 1 ? 'over' : ''}" style="width:${Math.min(100, prog * 100)}%"></div><div class="pace" style="left:${Math.min(100, paceFrac * 100)}%" data-l="hoje devia: ${pct(paceFrac)}"></div></div>
      <div class="meter-foot">${prog >= 1 ? `${chip('good')} Meta do mês batida!` : `Pra bater: <b>${brl0(precisa)}/dia</b> nos ${restantes} dias de loja que faltam${lojaAbre(hoje) ? ' (com hoje)' : ''}`}</div></div></div>`;
  h += `<div class="tiles">
    <div class="tile"><div class="tile-l">Projeção no ritmo</div><div class="tile-v num">${brlK(proj)}</div><div class="tile-d">${ritmo ? brl0(ritmo) + '/dia de média' : '—'}</div></div>
    <div class="tile"><div class="tile-l">Mês passado (até dia ${d})</div><div class="tile-v num">${prevAte != null ? brlK(prevAte) : '—'}</div><div class="tile-d">${prevAte ? `<span class="${a.fat >= prevAte ? 'up' : 'down'}">${a.fat >= prevAte ? '▲' : '▼'} ${pct(Math.abs(a.fat - prevAte) / prevAte)}</span> ${cap(MES[pm - 1]).slice(0, 3)}` : 'sem dado'}</div></div>
    <div class="tile"><div class="tile-l">Melhor dia</div><div class="tile-v num">${melhor ? brlK(melhor.v) : '—'}</div><div class="tile-d">${melhor ? `${ddmm(melhor.iso)} · ${qtd(melhor.vendas)} vendas` : ''}</div></div>
    <div class="tile"><div class="tile-l">Dias de loja</div><div class="tile-v num">${ate}<small>/${abMes}</small></div><div class="tile-d">${abMes - ate ? `faltam ${abMes - ate}${lojaAbre(hoje) ? ' depois de hoje' : ''}` : 'último dia do mês'}</div></div></div>`;
  h += `<div class="card"><div class="card-h"><div class="card-t">Acumulado do mês</div><div class="card-a">x meta e x mês passado</div></div>
    ${linhas([{ nome: cap(MES[m - 1]), cls: 'cur', pts: cur, area: true }, ...(temPrev ? [{ nome: cap(MES[pm - 1]), cls: 'prev', pts: prev.slice(0, n) }] : []), { nome: 'Meta', cls: 'meta', pts: meta }], n, { aria: 'Faturamento acumulado do mês' })}
    <div class="legend"><span class="k"><i style="background:var(--gold)"></i>${cap(MES[m - 1])}</span>${temPrev ? `<span class="k"><i style="background:var(--ghost)"></i>${cap(MES[pm - 1])}</span>` : ''}<span class="k"><i class="dash"></i>Meta ${brlK(M.meta_mes)}</span></div></div>`;
  h += `<div class="card"><div class="card-h"><div class="card-t">Faturamento por dia</div><div class="card-a">meta/dia ${brlK(metaDia)}</div></div>
    ${barras(itens, { meta: metaDia, zona: [0, 12, 'SALÁRIO (1–13)'], aria: 'Faturamento por dia do mês' })}
    <div class="legend"><span class="k"><i style="background:var(--gold)"></i>Faturamento</span><span class="k"><i class="dash"></i>Meta do dia</span><span class="k"><i style="background:var(--gold-soft);height:9px"></i>Janela do salário</span></div>
    <button class="tablelink" data-act="tabela">Ver em tabela</button>
    ${S.abertos.tabela ? `<table class="dt"><thead><tr><th>Dia</th><th>Faturamento</th><th>Vendas</th><th>Ticket</th></tr></thead><tbody>${(S.data.vendas || []).filter(r => r.data.startsWith(hoje.slice(0, 7)) && (r.vendas || 0) > 0).map(r => `<tr><td>${ddmm(r.data)} ${DSEM[dowOf(r.data)]}</td><td>${brl0(r.faturamento)}</td><td>${qtd(r.vendas)}</td><td>${brl0(r.faturamento / r.vendas)}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
  h += `<div class="card"><div class="card-h"><div class="card-t">Média por dia da semana</div><div class="card-a">últimas 8 semanas</div></div>${barras(dsIt, { h: 140, aria: 'Média de faturamento por dia da semana' })}
    ${piorDs ? `<div class="meter-foot mt8">Dia mais fraco: <b>${piorDs.t1}</b> (${piorDs.t2}). Bom dia pra oferta no grupo VIP ou live.</div>` : ''}</div>`;
  return h;
}

function telaMicro() {
  const c = contexto(S.periodo), L = microdados(c);
  const cnt = { good: 0, warn: 0, bad: 0 }; L.forEach(x => { if (cnt[x.st] != null) cnt[x.st]++; });
  const g = id => L.find(x => x.id === id) || {};
  const node = (x, lbl, sub, cls) => `<div class="node ${x.st || 'na'} ${cls || ''}"><div class="n1">${lbl}</div><div class="n2 num">${x.v == null ? '—' : x.fmt(x.v)}</div><div class="n3">${sub || (x.meta != null ? 'meta ' + x.fmt(x.meta) : '')}</div></div>`;
  let h = `<div class="seg" role="group" aria-label="Período">${[['hoje', 'Hoje'], ['7d', '7 dias'], ['mes', 'Mês']].map(([k, t]) => `<button data-per="${k}" aria-pressed="${S.periodo === k}">${t}</button>`).join('')}</div>`;
  h += `<div class="card fade-in"><div class="card-h"><div class="card-t">Saúde da loja</div><div class="card-a">${c.periodo === 'hoje' ? 'hoje' : c.periodo === '7d' ? 'últimos 7 dias' : cap(MES[c.m - 1])}</div></div>
    <div class="tree">
      ${node(g('fatdia'), c.periodo === 'hoje' ? 'FATURAMENTO DE HOJE' : 'FATURAMENTO POR DIA', '', 'root')}
      <div class="tree-eq">= vendas × ticket</div>
      <div class="tree-row">${node(g('vendasdia'), c.periodo === 'hoje' ? 'VENDAS HOJE' : 'VENDAS POR DIA')}<div class="op">×</div>${node(g('ticket'), 'TICKET MÉDIO')}</div>
      <div class="tree-eq">ticket = peças × preço da peça</div>
      <div class="tree-row">${node(g('pa'), 'PEÇAS POR CLIENTE')}<div class="op">×</div>${node(g('precopeca'), 'PREÇO POR PEÇA')}</div>
    </div>
    <div class="health">${cnt.good ? chip('good').replace('Bom', cnt.good + ' bom' + (cnt.good > 1 ? 's' : '')) : ''}${cnt.warn ? chip('warn').replace('Atenção', cnt.warn + ' atenção') : ''}${cnt.bad ? chip('bad').replace('Ruim', cnt.bad + ' ruim' + (cnt.bad > 1 ? 's' : '')) : ''}</div></div>`;
  // prioridades: piores primeiro
  const gap = x => x.dir === 'down' ? x.v / x.meta - 1 : 1 - x.v / x.meta;
  const pri = L.filter(x => x.g !== 'Resultado' && (x.st === 'bad' || x.st === 'warn')).sort((a, b) => gap(b) - gap(a)).slice(0, 3);
  if (pri.length) h += `<div class="card"><div class="card-h"><div class="card-t">Atacar primeiro</div></div>${pri.map((x, i) => `<div class="diag-i"><div class="diag-n r">${i + 1}</div><div><div class="diag-t">${esc(x.nome)}: ${x.fmt(x.v)} <span class="muted small">(meta ${x.fmt(x.meta)})</span></div><div class="diag-b">${x.dica}</div></div></div>`).join('')}</div>`;
  const grupos = [...new Set(L.map(x => x.g))];
  grupos.forEach(gr => {
    h += `<div class="sec">${gr}</div><div class="card flush">` + L.filter(x => x.g === gr).map(x => {
      let corpo = '';
      if (x.info) corpo = `<div class="m-gap">${x.txt}</div>`;
      else if (x.st === 'na') corpo = `<div class="m-gap">${x.semDados ? (x.semTxt || 'Ainda sem esse dado no período — começa a aparecer conforme o leitor da loja manda os detalhes.') : 'Sem dado no período.'}</div>`;
      else {
        const r = x.dir === 'down' ? x.v / x.meta : x.v / x.meta;
        const fillPct = x.dir === 'down' ? Math.min(100, r * 50) : Math.min(100, r / 1.25 * 100);
        const tgtPct = x.dir === 'down' ? 50 : 80;
        let gap;
        if (x.dir === 'up') gap = x.v >= x.meta ? `<b>${pct(x.v / x.meta - 1)} acima</b> da meta` : `Está <b>${pct(1 - x.v / x.meta)} abaixo</b> — devia estar em <b>${x.fmt(x.meta)}</b>`;
        else gap = x.v <= x.meta ? `Dentro do limite de <b>${x.fmt(x.meta)}</b>` : `Está <b>${x.fmt(x.v - x.meta)}</b> acima do limite de ${x.fmt(x.meta)}`;
        corpo = `<div class="m-vals"><span class="m-v num">${x.fmt(x.v)}</span><span class="m-t">meta ${x.dir === 'down' ? 'até ' : ''}${x.fmt(x.meta)}</span></div>
          <div class="bullet"><div class="bf ${x.st}" style="width:${fillPct}%"></div><div class="bt" style="left:${tgtPct}%"></div></div><div class="m-gap">${gap}</div>`;
      }
      return `<div class="metric"><div class="m-top"><div><div class="m-name">${esc(x.nome)}</div><div class="m-desc">${esc(x.desc)}</div></div>${chip(x.st)}</div>${corpo}
        <details class="tipbox"${S.abertos['d_' + x.id] ? ' open' : ''} data-id="${x.id}"><summary>${IC.bulb}O que fazer${IC.chev}</summary><div class="tb">${x.dica}</div></details></div>`;
    }).join('') + `</div>`;
  });
  // diagnóstico (vem do servidor, com o código de acesso)
  const D = S.data && S.data.diagnostico;
  if (!D || !D.travou) return h;
  h += `<div class="sec">Diagnóstico · por que travou</div><div class="card">${D.travou.map((t, i) => `<div class="diag-i"><div class="diag-n r">${i + 1}</div><div><div class="diag-t">${esc(t[0])}</div><div class="diag-b">${mascara(t[1])}</div></div></div>`).join('')}<div class="small muted mt8">Análise da Phibo e dos anúncios de set/out · ${esc(D.data)}</div></div>`;
  h += `<div class="sec">Plano pra destravar</div><div class="card">${D.plano.map((t, i) => `<div class="diag-i"><div class="diag-n">${i + 1}</div><div><div class="diag-t">${esc(t[0])}</div><div class="diag-b">${mascara(t[1])}</div>${t[2] ? `<span class="impact">${esc(mascara(t[2]))}</span>` : ''}</div></div>`).join('')}
    <div class="alert good mt12">${IC.ok}<div>${mascara(D.fecho)} <span class="muted">(estimativa)</span></div></div></div>`;
  return h;
}

function telaBoletim() {
  const d = S.data, b = d && d.boletim;
  let h = '';
  if (!b) {
    h += `<div class="card"><div class="empty">${IC.boletim.replace('<svg', '<svg style="width:34px;height:34px;stroke:var(--muted);fill:none;stroke-width:1.6"')}<br>O boletim aparece aqui todo dia às 7h47.<br>Enquanto isso, o completo está no link abaixo.</div>
      <a class="btn ghost" href="${BOLETIM_URL}" target="_blank" rel="noopener">${IC.ext}Abrir boletim completo</a></div>`;
    return h;
  }
  const tomTxt = { bom: 'good', normal: 'info', ruim: 'bad', ok: 'good', alerta: 'warn' };
  h += `<div class="card hero fade-in"><div class="hero-l">Boletim de ${b.data ? cap(DSEML[dowOf(b.data)]) + ', ' + ddmm(b.data) : 'ontem'}</div>
    <div class="manchete">${esc(mascara(b.manchete || ''))}</div>
    ${b.destaque_texto ? `<div class="alert ${b.destaque_tipo === 'atencao' ? 'bad' : 'good'}">${b.destaque_tipo === 'atencao' ? IC.warn : IC.ok}<div>${esc(mascara(b.destaque_texto))}</div></div>` : ''}
    <div class="sec" style="margin:14px 0 4px">Fazer hoje</div>
    ${[b.fazer_1, b.fazer_2].filter(Boolean).map((t, i) => `<div class="todo"><div class="tn">${i + 1}</div><div>${esc(mascara(t))}</div></div>`).join('')}</div>`;
  h += `<div class="card"><div class="card-h"><div class="card-t">Leitura do dia</div></div>
    ${[['Loja', b.leitura_loja, b.tom_loja], ['Anúncios', b.leitura_pago, b.tom_pago], ['Redes', b.leitura_organico, b.tom_organico]].filter(x => x[1]).map(x => `<div class="reading">${chip(tomTxt[x[2]] || 'info').replace(/>(Bom|Info|Ruim|Atenção)</, '>' + x[0] + '<')}<div class="rt">${esc(mascara(x[1]))}</div></div>`).join('')}</div>`;
  const rowsBH = (b.pago || []).filter(p => /\bBH\b/i.test(String(p.campanha || '')));
  if (rowsBH.length) {
    const rows = rowsBH;
    h += `<div class="card"><div class="card-h"><div class="card-t">Anúncios de ontem</div><div class="card-a">só loja BH</div></div>
      <table class="dt"><thead><tr><th>Campanha</th><th>Gasto</th><th>Seg.</th><th>R$/seg.</th><th>CTR</th></tr></thead><tbody>
      ${rows.map(p => `<tr><td>${esc(p.campanha)}</td><td>${brl(p.gasto)}</td><td>${p.seguidores != null ? qtd(p.seguidores) : '—'}</td><td>${p.custo_seguidor != null ? dec2(p.custo_seguidor) : '—'}</td><td>${p.ctr != null ? dec1(p.ctr) + '%' : '—'}</td></tr>`).join('')}
      </tbody></table></div>`;
  }
  if (b.organico && b.organico.length) {
    h += `<div class="card"><div class="card-h"><div class="card-t">Redes</div><div class="card-a">Metricool</div></div>
      ${b.organico.map(o => `<div class="row"><span>${esc(o.rede)}</span><span><b class="num">${o.seguidores_total != null ? qtd(o.seguidores_total) : '—'}</b> seguidores${o.seguidores_ganhos != null ? ` · <span class="up">+${qtd(o.seguidores_ganhos)}</span> <span class="down">−${qtd(o.seguidores_perdidos || 0)}</span> em ${o.dia_seguidores ? ddmm(o.dia_seguidores) : ''}` : ''}</span></div>`).join('')}</div>`;
  }
  if (b.videos && b.videos.length) {
    h += `<div class="card"><div class="card-h"><div class="card-t">Vídeos de ontem</div></div>
      ${b.videos.map(v => `<div class="row"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(v.legenda || v.rede)}</span><span class="num">${qtd(v.views || 0)} views${v.tempo_medio_s ? ' · ' + dec1(v.tempo_medio_s) + 's' : ''}</span></div>`).join('')}</div>`;
  }
  if (d.boletins && d.boletins.length > 1) {
    h += `<div class="sec">Boletins anteriores</div><div class="card">${d.boletins.slice(0, 10).map(x => `<div class="hist-i"><div class="hist-d">${ddmm(x.data)}</div><div>${esc(mascara(x.manchete || ''))}</div></div>`).join('')}</div>`;
  }
  h += `<a class="btn ghost" href="${BOLETIM_URL}" target="_blank" rel="noopener">${IC.ext}Abrir boletim completo</a>`;
  return h;
}

function telaAjustes() {
  const M = metas(), d = S.data, push = d && d.push;
  const standalone = window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
  const temPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  let notif = '';
  if (push && push.tipo === 'ntfy') {
    notif = `<div class="field"><div class="hint">As notificações chegam pelo app <b>ntfy</b> (grátis). Instale, toque em <b>+</b> e assine o tópico abaixo:</div>
      <input class="input" readonly value="${esc(push.topico)}" onclick="this.select()"></div>`;
  } else if (!push || !push.vapid) {
    notif = `<div class="hint field">As notificações de venda e do boletim vão ser ligadas aqui assim que o servidor estiver pronto.</div>`;
  } else if (!standalone && /iphone|ipad/i.test(navigator.userAgent)) {
    notif = `<div class="alert warn">${IC.warn}<div>No iPhone, notificação só funciona com o app <b>na tela inicial</b>: toque em <b>Compartilhar</b> → <b>Adicionar à Tela de Início</b>, abra pelo ícone da Belor e volte aqui.</div></div>`;
  } else if (!temPush) {
    notif = `<div class="hint field">Este navegador não aceita notificação. No iPhone, use o Safari e adicione à tela inicial.</div>`;
  } else {
    const ativo = ls.get('belor_push_ok', false) && perm === 'granted';
    notif = `<div class="row"><span>Venda nova e boletim do dia</span><span>${ativo ? chip('good').replace('Bom', 'Ligado') : perm === 'denied' ? chip('bad').replace('Ruim', 'Bloqueado') : chip('na').replace('Sem dado', 'Desligado')}</span></div>
      ${perm === 'denied' ? `<div class="hint">Libere em Ajustes do iPhone → Notificações → Belor.</div>` : `<button class="btn mt8" data-act="push">${IC.bell}${ativo ? 'Testar notificação' : 'Ativar notificações'}</button>`}`;
  }
  const cartaoMeta = OCULTO()
    ? `<div class="card fade-in"><div class="card-h"><div class="card-t">Meta</div></div><div class="hint">As metas estão escondidas. Toque no <b>olho</b> lá em cima pra ver e editar.</div></div>`
    : `<div class="card fade-in"><div class="card-h"><div class="card-t">Meta</div></div>
      <div class="field"><label for="fMeta">Meta de faturamento de ${MES[ymd(hojeISO()).m - 1]}</label><input class="input num" id="fMeta" inputmode="numeric" value="${nf0.format(M.meta_mes)}"><div class="hint">Todas as cores do app (verde, amarelo, vermelho) são calculadas a partir dela. Vale pra este mês e os próximos, até você mudar de novo.</div></div>
      <div class="field"><label for="fTicket">Ticket médio alvo (R$)</label><input class="input num" id="fTicket" inputmode="numeric" value="${nf0.format(M.ticket)}"></div>
      <div class="field"><label for="fPa">Peças por atendimento alvo</label><input class="input num" id="fPa" inputmode="decimal" value="${dec1(M.pa)}"></div>
      <button class="btn" data-act="salvarMetas">Salvar metas</button></div>`;
  return `${cartaoMeta}
    <div class="card"><div class="card-h"><div class="card-t">Notificações</div></div>${notif}
      ${push && push.vapid ? `<div class="row mt12"><span>Total do dia na notificação de venda</span><span>${d.config && d.config.push_total ? chip('good').replace('Bom', 'Ligado') : chip('na').replace('Sem dado', 'Desligado')}</span></div>
      <button class="btn ghost mt8" data-act="pushTotal">${d.config && d.config.push_total ? 'Tirar o total do dia' : 'Mostrar o total do dia'}</button>
      <div class="hint">Desligado: chega só "Venda aprovada! Valor: R$ X – Pix", bom pra postar nos stories. A meta do dia batida sempre avisa com o total.</div>` : ''}
      <div class="row mt12"><span>Som de venda (app aberto)</span><span>${S.somOn ? chip('good').replace('Bom', 'Ligado') : chip('na').replace('Sem dado', 'Desligado')}</span></div>
      <div class="btns"><button class="btn ghost mt8" data-act="somTestar">Testar som</button><button class="btn ghost mt8" data-act="somToggle">${S.somOn ? 'Desligar' : 'Ligar'} som</button></div>
      <div class="hint">Toca o "cha-ching" quando o app está aberto e entra uma venda. Com o app fechado, o iPhone usa o som padrão da notificação (o iOS não deixa trocar).</div></div>
    <div class="card"><div class="card-h"><div class="card-t">Conexão</div></div>
      <div class="row"><span>Último número da loja</span><span>${d && d.ultimo_envio ? horaDe(d.ultimo_envio) + ' (' + durTxt(minutosDesde(d.ultimo_envio)) + ')' : '—'}</span></div>
      <div class="row"><span>Dias na planilha</span><span>${d ? d.vendas.length : 0}</span></div>
      <div class="row"><span>App</span><span>v${VERSAO}${d && d.versao_servidor ? ' · servidor v' + d.versao_servidor : ''}</span></div>
      <button class="btn ghost mt12" data-act="sair">Sair (trocar código de acesso)</button></div>`;
}

function telaPin(erro) {
  return `<div class="pin fade-in">${IC.crown.replace('<svg', '<svg class="boot-crown" style="fill:var(--gold)"')}
    <h2>Painel da Belor</h2><p>Digite o código de acesso da loja.</p>
    <input class="input" id="fPin" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="código de acesso" style="text-align:center">
    <button class="btn mt12" data-act="entrar">Entrar</button><div class="err">${erro || ''}</div></div>`;
}

/* ---------------- render ---------------- */
const TABS = [['hoje', 'Hoje'], ['mes', 'Mês'], ['dre', 'DRE'], ['funil', 'Funil'], ['clientes', 'Clientes'], ['micro', 'Micro'], ['boletim', 'Boletim'], ['ajustes', 'Ajustes']];
function render() {
  const app = $('#app');
  if (!S.pin) { app.innerHTML = telaPin(); return; }
  if (!S.data) {
    app.innerHTML = S.erro ? telaPin(S.erro === 'chave' ? 'Código não confere.' : 'Sem conexão. Tente de novo.') : `<div class="boot">${IC.crown.replace('<svg', '<svg class="boot-crown"')}<div class="boot-word">BELOR</div></div>`;
    return;
  }
  chartSeq = 0; for (const k in TIPS) delete TIPS[k];
  const corpo = { hoje: telaHoje, mes: telaMes, dre: telaDRE, funil: telaFunil, clientes: telaClientes, micro: telaMicro, boletim: telaBoletim, ajustes: telaAjustes }[S.tab] || telaHoje;
  const titulos = { hoje: ['Hoje', ''], mes: ['Mês', ''], dre: ['DRE', 'Lucro de verdade, mês a mês'], funil: ['Funil de vendas', 'Da distribuição até o cliente voltar'], clientes: ['Clientes', 'Cadastro, retorno e de onde eles vêm'], micro: ['Microdados', 'Cada número da loja com a meta dele'], boletim: ['Boletim', ''], ajustes: ['Ajustes', ''] };
  const nRuins = (() => { try { return microdados(contexto('mes')).filter(x => x.st === 'bad').length; } catch (e) { return 0; } })();
  const y0 = window.scrollY;
  app.innerHTML = `<div class="shell">${topo()}
    ${S.erro === 'rede' ? `<div class="alert warn">${IC.warn}<div>Sem conexão agora — mostrando os últimos números salvos.</div></div>` : ''}
    <h1 class="page">${titulos[S.tab][0]}</h1>${titulos[S.tab][1] ? `<p class="page-sub">${titulos[S.tab][1]}</p>` : '<div style="height:10px"></div>'}
    ${corpo()}</div>
    <nav class="tabs" aria-label="Seções"><div class="tabs-in">${TABS.map(([k, t]) => `<button class="tab" data-tab="${k}" ${S.tab === k ? 'aria-current="page"' : ''}><span class="tab-ic">${IC[k]}${k === 'micro' && nRuins ? `<span class="badge">${nRuins}</span>` : ''}</span>${t}</button>`).join('')}</div></nav>`;
  if (S._mesmaTela) window.scrollTo(0, y0);
  S._mesmaTela = false;
  ligarTips();
}

function toast(t) { let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); } el.textContent = t; el.classList.add('on'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('on'), 2600); }

/* ---------------- som de venda (app aberto) ---------------- */
let _ac = null;
function audioCtx() { try { if (!_ac) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) _ac = new AC(); } return _ac; } catch (e) { return null; } }
function destravarSom() { const ac = audioCtx(); if (ac && ac.state !== 'running') ac.resume().catch(() => {}); }
['touchend', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, destravarSom, { passive: true }));
// "cha-ching" de caixa registradora, feito aqui mesmo (estalo + sino + moedas)
function somVenda() {
  const ac = audioCtx(); if (!ac) return false;
  if (ac.state !== 'running') ac.resume().catch(() => {});
  const t0 = ac.currentTime + 0.03, out = ac.createGain(); out.gain.value = 0.9; out.connect(ac.destination);
  const len = Math.floor(ac.sampleRate * 0.07), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
  const ns = ac.createBufferSource(); ns.buffer = buf;
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 0.9;
  const gn = ac.createGain(); gn.gain.setValueAtTime(0.7, t0); gn.gain.exponentialRampToValueAtTime(0.001, t0 + 0.08);
  ns.connect(bp); bp.connect(gn); gn.connect(out); ns.start(t0);
  const sino = (f, ini, vol, dur) => [[1, 1], [2.76, 0.5], [5.4, 0.25], [8.9, 0.12]].forEach(([m, a]) => {
    const o = ac.createOscillator(), g = ac.createGain(); o.type = 'sine'; o.frequency.value = f * m;
    g.gain.setValueAtTime(0.0001, t0 + ini); g.gain.exponentialRampToValueAtTime(vol * a, t0 + ini + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + ini + dur / Math.pow(m, 0.3));
    o.connect(g); g.connect(out); o.start(t0 + ini); o.stop(t0 + ini + dur + 0.1);
  });
  sino(2093, 0.09, 0.32, 1.1); sino(2637, 0.2, 0.28, 1.3);
  [0.5, 0.58, 0.69, 0.75, 0.88].forEach((ini, i) => sino(3520 + i * 310, ini, 0.07, 0.25));
  return true;
}
// Chamado depois de cada busca: se entrou venda nova hoje, toca.
function checarVendaNova() {
  const hoje = hojeISO(), r = linhaDe(hoje), n = r ? (r.vendas || 0) : 0;
  const ant = S.vendasVistas;
  S.vendasVistas = { dia: hoje, n };
  if (ant && ant.dia === hoje && n > ant.n && S.somOn && document.visibilityState === 'visible') somVenda();
}

/* ================= DRE (v1.7.0) ================= */
const DRE_ORIG = { phibo: 'Phibo', meta: 'Meta Ads', marcelo: 'Informado por Marcelo', calc: 'Calculado', est: 'Estimado' };
const DRE_META_ESCADA = { '2026-10': 100000, '2026-11': 150000, '2026-12': 200000, '2027-01': 120000 };
const DRE_HIST = { '2026-01': 9019, '2026-02': 11385, '2026-03': 20241, '2026-04': 13033, '2026-05': 15788, '2026-06': 30065, '2026-07': 24622, '2026-08': 34279, '2026-09': 50543, '2026-10': 39940 };
const DRE_PEND_BASE = [
  ['imposto', 'Imposto: outubro tem só R$ 164,10 (0,4% da receita) e novembro está sem imposto. De janeiro a outubro a loja vendeu cerca de R$ 249 mil e o limite do MEI é R$ 81 mil por ano. Perguntar ao contador o que será cobrado, inclusive de meses passados. Como ME no Simples, o imposto provavelmente fica em torno de 4% a 5% da receita (estimativa, confirmar com o contador).'],
  ['taxas', 'Taxas de maquininha: o valor é estimativa. Falta saber se o crédito foi à vista, 2–3x ou 4–5x, ou ler o extrato da maquininha.'],
  ['copa', 'Comida da equipe: confirmar se o vale alimentação de R$ 500 do Júlio está dentro do R$ 1.064,89 ou é pago por fora (se for por fora, a sobra cai R$ 500).'],
  ['faltando', 'Itens que podem estar faltando: editora de vídeo (R$ 10 por vídeo), motoboy/Correios, embalagens, limpeza, internet, manutenção, perdas de estoque.'],
  ['cmv', 'Custo das peças (CMV): usa o custo cadastrado no Phibo. Falta conferir peças com custo zero e a categoria "Sem categoria".']
];
const DRE_PEND_NOV = [
  ['fechar', 'Novembro: trocar as estimativas (água e luz, contador, copa, anúncios, maquininha) pelos valores reais quando fechar o mês e lançar o imposto.'],
  ['meta', 'Meta de novembro: confirmar qual é a oficial (R$ 150 mil da escada, cerca de R$ 50 mil no Phibo ou cerca de R$ 68 mil no painel da Belor).']
];
const dreL = (v, o, e, nota) => ({ v, o, e: e || 'ok', nota: nota || '' });
const dreFx = (id, n, v, o, e, nota) => Object.assign({ id, n, rep: ['sal', 'alu', 'agua', 'cont'].includes(id) }, dreL(v, o, e, nota));
const dreP = lista => lista.map(([id, t]) => ({ id, t, f: false }));
function dreSeed() {
  const out = {};
  out['2026-10'] = {
    mes: '2026-10', meta: 100000, ate: '', aviso: '', padrao: null, auto: false,
    L: { tabela: dreL(43729.86, 'phibo'), descontos: dreL(3790.12, 'phibo'), frete: dreL(121.39, 'phibo'), cmv: dreL(16511.37, 'phibo'), comissao: dreL(440.63, 'phibo'), taxas: dreL(330, 'est', 'est', 'Estimado: o Phibo não traz'), imposto: dreL(164.10, 'marcelo'), juros: dreL(500, 'marcelo') },
    fixas: [dreFx('sal', 'Salários', 4800, 'marcelo'), dreFx('alu', 'Aluguel', 3127, 'marcelo'), dreFx('anu', 'Anúncios Meta', 1524.15, 'meta', 'ok', 'Campanha BH'), dreFx('agua', 'Água e luz', 340.84, 'marcelo'), dreFx('cont', 'Contador, Phibo e Nuvemshop', 613, 'marcelo', 'ok', 'R$ 300 contador (3 primeiros meses) + R$ 149 Phibo + R$ 164 Nuvemshop'), dreFx('copa', 'Comida, aniversário e extensão', 1064.89, 'phibo', 'ok', 'Grupo de despesas do Phibo')],
    op: { vendas: 242, pecas: 515 },
    cats: [['Camiseta', 175, 4621.84, 14648.25], ['Calça', 44, 3517.20, 7634.56], ['Bermuda', 126, 3286.32, 6318.74], ['Sem categoria', 66, 1638.12, 5279.34], ['Kit dry fit', 36, 1440.00, 3599.64], ['Tênis', 5, 710.00, 2424.77], ['Papete', 13, 455.00, 1299.87], ['Boné', 19, 396.21, 1249.81], ['Cueca', 22, 274.00, 779.94], ['Óculos', 2, 98.14, 189.98], ['Corretinha', 3, 43.30, 159.97], ['Meia', 4, 31.24, 144.99]].map(a => ({ n: a[0], p: a[1], c: a[2], v: a[3] })),
    pag: [{ n: 'Pix', v: 21812.80 }, { n: 'Dinheiro', v: 6898.47 }, { n: 'Crédito', v: 6170.38 }, { n: 'Débito', v: 5179.48 }],
    vend: [{ n: 'Júlio', v: 25373.50, d: 2559.82, pa: 2.16 }, { n: 'Dyeniffer', v: 14687.63, d: 1230.30, pa: 2.08 }],
    pend: dreP(DRE_PEND_BASE), editado: ''
  };
  out['2026-11'] = {
    mes: '2026-11', meta: 150000, ate: '2026-11-25', padrao: 20,
    aviso: 'Novembro ainda não fechou. As vendas vão de 1 a 25/11. Salário e aluguel contam o mês inteiro, os anúncios vêm do painel da Belor, e água e luz, contador e copa repetem outubro. O imposto ainda não foi lançado.',
    L: { tabela: dreL(47466.67, 'phibo'), descontos: dreL(6148.81, 'phibo'), frete: dreL(179.46, 'phibo'), cmv: dreL(18574.27, 'phibo'), comissao: dreL(375.81, 'phibo'), taxas: dreL(434.12, 'est', 'est', 'Mesma taxa média de outubro (2,9% do cartão)'), imposto: dreL(0, 'est', 'falta'), juros: dreL(500, 'marcelo') },
    fixas: [dreFx('sal', 'Salários', 4800, 'marcelo', 'ok', 'Fixo, igual a outubro'), dreFx('alu', 'Aluguel', 3127, 'marcelo', 'ok', 'Fixo, igual a outubro'), dreFx('anu', 'Anúncios Meta', 2190, 'est', 'est', 'Painel da Belor'), dreFx('agua', 'Água e luz', 340.84, 'est', 'est', 'Igual a outubro'), dreFx('cont', 'Contador, Phibo e Nuvemshop', 613, 'est', 'est', 'Igual a outubro'), dreFx('copa', 'Comida, aniversário e extensão', 1064.89, 'est', 'est', 'Igual a outubro')],
    op: { vendas: 211, pecas: 522 },
    cats: [['Camiseta', 174, 5384.15, 14798.26], ['Calça', 43, 3742.80, 8069.57], ['Kit dry fit', 63, 2520.00, 6299.37], ['Sem categoria', 70, 1770.10, 5664.30], ['Bermuda', 96, 2585.44, 4939.04], ['Tênis', 4, 255.00, 1979.69], ['Papete', 17, 1010.00, 1684.84], ['Boné', 18, 325.76, 1239.82], ['Óculos', 6, 289.92, 694.94], ['Meia', 10, 135.40, 574.95], ['Bermuda jogador original', 4, 260.00, 479.96], ['Cueca', 9, 98.00, 284.98], ['Camisa Brasil', 3, 75.00, 267.00], ['Camisa Lacoste jersey', 1, 52.70, 249.99], ['Corretinha', 4, 70.00, 239.96]].map(a => ({ n: a[0], p: a[1], c: a[2], v: a[3] })),
    pag: [{ n: 'Pix', v: 21137.60 }, { n: 'Crédito', v: 9399.63 }, { n: 'Débito', v: 5530.46 }, { n: 'Dinheiro', v: 5429.63 }],
    vend: [{ n: 'Júlio', v: 28970.16, d: 4534.72, pa: 2.54 }, { n: 'Dyeniffer', v: 12527.16, d: 1614.09, pa: 2.33 }],
    pend: dreP(DRE_PEND_BASE.concat(DRE_PEND_NOV)), editado: ''
  };
  return out;
}

/* ---- dados: seed + servidor + o que ainda não subiu ---- */
const dreAutoOn = m => m.auto === true || (m.auto == null && m.mes >= '2026-11');
function dreAuto(m) {
  if (!m || !dreAutoOn(m) || !S.data) return m;
  const rows = (S.data.vendas || []).filter(r => r.data.slice(0, 7) === m.mes && r.faturamento != null);
  if (!rows.length) return m;
  const set = (k, v, o, e, nota) => { const L = m.L[k]; if (L && !L.man) Object.assign(L, { v: r2d(v), o, e: e || 'ok', nota: nota || '' }); };
  const fat = sum(rows, r => r.faturamento), des = sum(rows, r => r.descontos), tab = fat + des;
  const base = m.L.tabela.v > 0 && m.L.cmv.v > 0 ? m.L.cmv.v / m.L.tabela.v : null;
  if (m.cmvPct == null && base != null) m.cmvPct = base;
  m.auto = true;
  set('tabela', tab, 'phibo', 'ok', 'Soma das vendas do dia a dia · atualiza sozinho');
  set('descontos', des, 'phibo', 'ok', 'Atualiza sozinho');
  if (m.cmvPct != null) set('cmv', tab * m.cmvPct, 'est', 'est', 'Estimado: mesma proporção do custo já lido no Phibo (' + pct(m.cmvPct) + ' da tabela)');
  const dy = sum(rows, r => (r.vend || {})['Dyeniffer']);
  if (dy > 0) set('comissao', dy * 0.03, 'calc', 'ok', '3% das vendas da Dyeniffer · atualiza sozinho');
  const outrosVend = sum(rows, r => (r.vend || {})['Outros']);
  m.fixas.forEach(f => { if (f.comissaoPct > 0 && !f.man && outrosVend > 0) Object.assign(f, { v: r2d(outrosVend * f.comissaoPct / 100), o: 'calc', e: 'ok', nota: f.comissaoPct + '% das vendas de Outros vendedores · atualiza sozinho' }); });
  const cart = sum(rows, r => r.credito) + sum(rows, r => r.debito);
  if (cart > 0) set('taxas', cart * 0.029, 'est', 'est', '2,9% do cartão · estimado');
  const vd = sum(rows, r => r.vendas), pc = sum(rows, r => r.pecas);
  if (!m.opMan) { if (vd > 0) m.op.vendas = vd; if (pc > 0) m.op.pecas = pc; }
  const sc = sum(rows, r => r.sem_cad_vendas); if (vd > 0 && rows.some(r => r.sem_cad_vendas != null)) m.padrao = sc;
  const pg = [['Pix', 'pix'], ['Crédito', 'credito'], ['Débito', 'debito'], ['Dinheiro', 'dinheiro']].map(([n, k]) => ({ n, v: r2d(sum(rows, r => r[k])) })).filter(x => x.v > 0);
  if (pg.length) m.pag = pg;
  const nomes = {}; rows.forEach(r => { for (const n in (r.vend || {})) nomes[n] = (nomes[n] || 0) + r.vend[n]; });
  const vs = Object.keys(nomes).map(n => { const o = (m.vend || []).find(x => x.n === n) || {}; return { n, v: r2d(nomes[n]), d: o.d || 0, pa: o.pa || 0 }; }).sort((a, b) => b.v - a.v);
  if (vs.length) m.vend = vs;
  const ate = rows.map(r => r.data).sort().pop(); m.ate = ate;
  const fim = addMesISO(m.mes, 1) + '-01'; const ultimo = addDias(fim, -1);
  if (ate >= ultimo) m.ate = '';
  const an = (S.data.anuncios || []).filter(a => a.data.slice(0, 7) === m.mes && a.gasto != null);
  const fa = m.fixas.find(f => f.id === 'anu');
  if (fa && !fa.man && an.length) Object.assign(fa, { v: r2d(sum(an, a => a.gasto)), o: 'meta', e: 'ok', nota: 'Painel de anúncios · atualiza sozinho' });
  return m;
}
/** Monta o mês novo a partir do anterior: despesas fixas "todo mês" (sal, aluguel, água, contador etc.)
 * vêm copiadas; o resto (tabela, descontos, cmv...) fica em branco, "Falta informar". */
function dreNovoMesObj(st, novo) {
  const ant = dreMesesLista(st).filter(k => k < novo).pop() || dreMesesLista(st).pop(), b = st[ant];
  const zero = () => dreL(0, 'est', 'falta');
  // cmvPct: usa o já calculado do mês anterior; se ainda não foi calculado neste render
  // (ex.: mês virou antes do dreAuto rodar em cima do mês anterior), deriva na hora do
  // próprio custo/tabela do mês anterior, pra nunca nascer com CMV zerado (100% de margem).
  const cmvPctAnt = b.cmvPct != null ? b.cmvPct : (b.L.tabela.v > 0 && b.L.cmv.v > 0 ? b.L.cmv.v / b.L.tabela.v : null);
  return { mes: novo, meta: DRE_META_ESCADA[novo] || b.meta, ate: '', aviso: '', padrao: null, L: { tabela: zero(), descontos: zero(), frete: zero(), cmv: zero(), comissao: zero(), taxas: zero(), imposto: zero(), juros: Object.assign({}, b.L.juros, { nota: '' }) }, fixas: b.fixas.map(f => (f.rep != null ? f.rep : ['sal', 'alu', 'agua', 'cont'].includes(f.id)) ? Object.assign({}, f, { rep: true, man: false, nota: 'Copiado do mês anterior' }) : Object.assign({}, f, { v: 0, o: 'est', e: 'falta', nota: '', man: false })), op: { vendas: 0, pecas: 0 }, cats: [], pag: [], vend: [], pend: dreP(DRE_PEND_BASE), editado: '', auto: true, cmvPct: cmvPctAnt };
}
function dreStore() {
  const out = dreSeed();
  ((S.data && S.data.dre) || []).forEach(r => { try { const m = JSON.parse(r.json); if (m && /^\d{4}-\d{2}$/.test(m.mes)) out[m.mes] = m; } catch (e) {} });
  const pend = ls.get('belor_dre_pend', {});
  for (const k in pend) out[k] = pend[k];
  // vira o mês sozinho: assim que o calendário muda, o mês novo já aparece com as despesas fixas copiadas.
  const atual = hojeISO().slice(0, 7);
  if (!out[atual] && Object.keys(out).length && !S._dreAutoCriando) {
    const nm = dreNovoMesObj(out, atual);
    out[atual] = nm;
    S._dreAutoCriando = true;
    dreSalvar(nm, true).then(() => { S._dreAutoCriando = false; });
  }
  for (const k in out) dreAuto(out[k]);
  return out;
}
const dreMesesLista = st => Object.keys(st).sort();
const dreNomeMes = mes => { const { y, m } = ymd(mes + '-01'); return cap(MES[m - 1]) + (y !== 2026 ? ' ' + y : ''); };
const dreVal = (m, k) => (m.L[k] && m.L[k].v != null) ? +m.L[k].v : 0;
const r2d = v => Math.round(v * 100) / 100;
function dreCalc(m) {
  const tab = dreVal(m, 'tabela'), desc = dreVal(m, 'descontos'), fr = dreVal(m, 'frete');
  const rec = r2d(tab - desc + fr), cmv = dreVal(m, 'cmv'), lb = r2d(rec - cmv);
  const com = dreVal(m, 'comissao'), tx = dreVal(m, 'taxas'), imp = dreVal(m, 'imposto');
  const mc = r2d(lb - com - tx - imp);
  const fixas = r2d(sum(m.fixas, f => f.v)), op = r2d(mc - fixas), jur = dreVal(m, 'juros'), fin = r2d(op - jur);
  const pm = rec > 0 ? mc / rec : 0;
  return { tab, desc, fr, rec, cmv, lb, com, tx, imp, mc, fixas, op, jur, fin, pm, empate: pm > 0 ? fixas / pm : null, empateJ: pm > 0 ? (fixas + jur) / pm : null };
}
const dreFixaGrupo = f => ({ sal: 'sal', alu: 'alu', anu: 'anu', agua: 'cont', cont: 'cont' }[f.id] || 'copa');

/* ---- gravar ---- */
async function dreSalvar(m, quieto) {
  m.editado = new Date().toISOString();
  const pend = ls.get('belor_dre_pend', {}); pend[m.mes] = m; ls.set('belor_dre_pend', pend);
  let ok = false;
  try {
    const r = await postar({ acao: 'dre', salvar: [{ mes: m.mes, json: JSON.stringify(m) }] });
    ok = !!(r && r.ok);
    if (ok) { const p2 = ls.get('belor_dre_pend', {}); delete p2[m.mes]; ls.set('belor_dre_pend', p2); if (S.data) { S.data.dre = r.dre || S.data.dre; ls.set('belor_cache', S.data); } }
  } catch (e) {}
  if (!quieto) toast(ok ? 'Salvo' : 'Salvo só neste aparelho (sem conexão)');
  return ok;
}
async function dreSyncPendentes() {
  if (S._dreSync) return; const pend = ls.get('belor_dre_pend', {}); const ks = Object.keys(pend); if (!ks.length) return;
  S._dreSync = true;
  for (const k of ks) { if (!(await dreSalvar(pend[k], true))) break; }
  S._dreSync = false; S._mesmaTela = true; if (S.tab === 'dre' && !S.dreSheet) render();
}

/* ---- peças visuais ---- */
const dreTag = o => `<span class="dre-tag o-${o}">${esc(DRE_ORIG[o] || o)}</span>`;
const dreSt = (e, o) => e === 'est' ? (o === 'est' ? '' : '<span class="dre-st">Estimado</span>') : e === 'falta' ? '<span class="dre-st">Falta informar</span>' : '';
const dreBrlNeg = v => v == null ? '—' : (v > 0 ? '−' : '') + brl(Math.abs(v));
const drePct = (v, d) => v == null || !isFinite(v) ? '—' : pct(v, d == null ? 1 : d);
function dreAnel(p, cor) {
  const R = 22, C = 2 * Math.PI * R, f = Math.max(0, Math.min(1, p || 0));
  return `<svg class="dre-anel" viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="${R}" fill="none" stroke="var(--grid)" stroke-width="6"/><circle cx="28" cy="28" r="${R}" fill="none" stroke="${cor}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${(C * f).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 28 28)"/><text x="28" y="32" text-anchor="middle" font-size="12" font-weight="800" fill="currentColor">${OCULTO() ? '••' : nf0.format(Math.round((p || 0) * 100))}%</text></svg>`;
}

/* ---- cartões ---- */
function dreResumo(m, c) {
  const pM = m.meta > 0 ? c.rec / m.meta : 0;
  return `<div class="dre-tiles">
    <div class="dre-tile t-rec"><div class="dre-tl">Receita líquida</div><div class="dre-tv">${brl0(c.rec)}</div><div class="dre-ts">${dreAnel(pM, 'var(--s1)')}<span>da meta de ${brlK(m.meta)}</span></div></div>
    <div class="dre-tile t-lb"><div class="dre-tl">Lucro bruto</div><div class="dre-tv">${brl0(c.lb)}</div><div class="dre-ts"><b>${drePct(c.rec > 0 ? c.lb / c.rec : null)}</b> de margem</div></div>
    <div class="dre-tile t-op"><div class="dre-tl">Sobrou no mês</div><div class="dre-tv">${brl0(c.op)}</div><div class="dre-ts"><b>${drePct(c.rec > 0 ? c.op / c.rec : null)}</b> da receita</div></div>
    <div class="dre-tile t-eq"><div class="dre-tl">Ponto de empate</div><div class="dre-tv">${c.empateJ == null ? '—' : brl0(c.empateJ)}</div><div class="dre-ts">por mês, já com os juros</div></div></div>`;
}
function dreVendas(m, c) {
  const v = m.op.vendas, p = m.op.pecas, tk = v > 0 ? c.rec / v : null, pa = v > 0 ? p / v : null;
  return `<div class="card"><div class="card-h"><div class="card-t">Números de venda</div><button class="dre-lnk" data-dre="sheet" data-v="phibo">Atualizar</button></div>
    <div class="dre-mini"><div><span>Vendas feitas</span><b>${qtd(v)}</b></div><div><span>Peças vendidas</span><b>${qtd(p)}</b></div><div><span>Ticket médio</span><b>${brl(tk)}</b></div><div><span>Peças por venda</span><b>${dec2(pa)}</b></div></div>
    <div class="row"><span>Descontos dados</span><span>${brl(c.desc)} · ${drePct(c.tab > 0 ? c.desc / c.tab : null)} da tabela</span></div></div>`;
}
function dreGrupos(m, c) {
  const g = { sal: 0, alu: 0, anu: 0, cont: 0, copa: 0 };
  m.fixas.forEach(f => { g[dreFixaGrupo(f)] += +f.v || 0; });
  return [
    ['Peças (custo)', c.cmv, 'var(--s2)'], ['Equipe', g.sal + c.com, 'var(--s1)'], ['Aluguel', g.alu, 'var(--s4)'], ['Anúncios', g.anu, 'var(--ig)'],
    ['Contas e impostos', g.cont + c.tx + c.imp, 'var(--ghost)'], ['Copa e loja', g.copa, 'var(--s3)'], ['Sobrou', Math.max(0, c.op), 'var(--good)']
  ];
}
function dreCem(m, c) {
  const gr = dreGrupos(m, c), tot = gr.reduce((s, x) => s + x[1], 0) || 1;
  return `<div class="card"><div class="card-h"><div class="card-t">De cada R$ 100 que a loja vendeu</div></div>
    <div class="dre-stack" role="img" aria-label="Divisão de cada R$ 100">${gr.map(([n, v, cor]) => v > 0 ? `<i style="width:${(v / tot * 100).toFixed(2)}%;background:${cor}"></i>` : '').join('')}</div>
    <div class="dre-leg">${gr.map(([n, v, cor]) => `<div><i style="background:${cor}"></i><span>${n}</span><b>${OCULTO() ? '••' : nf2.format(v / tot * 100)}</b></div>`).join('')}</div>
    ${c.op < 0 ? `<div class="hint mt8">Neste mês as despesas passaram da margem: o resultado operacional é negativo (${brl(c.op)}).</div>` : ''}</div>`;
}
function dreMetaCard(m, c) {
  const alvo = Math.max(m.meta, c.empateJ || 0, c.rec) * 1.02 || 1;
  const w = v => Math.max(0, Math.min(100, v / alvo * 100)).toFixed(2);
  return `<div class="card"><div class="card-h"><div class="card-t">Meta do mês</div><button class="dre-lnk" data-dre="sheet" data-v="meta">Editar meta</button></div>
    <div class="dre-meta"><div class="dre-meta-b"><i class="f" style="width:${w(c.rec)}%"></i>${c.empateJ ? `<i class="m e" style="left:${w(c.empateJ)}%"></i>` : ''}<i class="m g" style="left:${w(m.meta)}%"></i></div></div>
    <div class="dre-leg two"><div><i style="background:var(--s1)"></i><span>Vendido</span><b>${brl0(c.rec)}</b></div><div><i style="background:var(--warn)"></i><span>Empate</span><b>${c.empateJ ? brl0(c.empateJ) : '—'}</b></div><div><i style="background:var(--gold)"></i><span>Meta</span><b>${brl0(m.meta)}</b></div></div></div>`;
}
function dreCascata(m, c) {
  const g = { sal: 0, alu: 0, anu: 0, cont: 0, copa: 0 };
  m.fixas.forEach(f => { g[dreFixaGrupo(f)] += +f.v || 0; });
  const passos = [['Peças', c.cmv], ['Comissão, taxas e imposto', c.com + c.tx + c.imp], ['Salários', g.sal], ['Aluguel', g.alu], ['Anúncios', g.anu], ['Contas e copa', g.cont + g.copa]];
  const T = c.rec > 0 ? c.rec : 1; let run = c.rec;
  let h = `<div class="dre-wf"><div class="dre-wr"><span>Receita</span><div class="tr"><i style="left:0;width:100%;background:var(--s1)"></i></div><b>${brl0(c.rec)}</b></div>`;
  passos.forEach(([n, v]) => { const ini = Math.max(0, (run - v) / T * 100), larg = Math.min(100 - ini, v / T * 100); h += `<div class="dre-wr"><span>${n}</span><div class="tr"><i style="left:${ini.toFixed(2)}%;width:${Math.max(larg, .4).toFixed(2)}%;background:var(--bad)"></i></div><b class="neg">−${brl0(v).replace('R$ ', '')}</b></div>`; run -= v; });
  h += `<div class="dre-wr fim"><span>Sobrou</span><div class="tr"><i style="left:0;width:${Math.max(0, Math.min(100, c.op / T * 100)).toFixed(2)}%;background:var(--good)"></i></div><b>${brl0(c.op)}</b></div></div>`;
  return `<div class="card"><div class="card-h"><div class="card-t">Da venda até a sobra</div></div>${h}</div>`;
}
function dreCategorias(m) {
  const cats = (m.cats || []).slice().sort((a, b) => b.v - a.v);
  const bt = `<button class="dre-lnk" data-dre="sheet" data-v="cats">Editar</button>`;
  if (!cats.length) return `<div class="card"><div class="card-h"><div class="card-t">O que mais vendeu e quanto sobra</div>${bt}</div><div class="hint">Sem categorias neste mês ainda.</div></div>`;
  const mx = cats[0].v || 1;
  return `<div class="card"><div class="card-h"><div class="card-t">O que mais vendeu e quanto sobra</div>${bt}</div>
    ${cats.map(k => { const mg = k.v > 0 ? 1 - k.c / k.v : 0, cor = mg >= .65 ? 'var(--good)' : mg >= .55 ? 'var(--s1)' : 'var(--s2)'; return `<div class="dre-cat"><div class="n"><span>${esc(k.n)}</span><em>${qtd(k.p)} pç</em></div><div class="tr"><i style="width:${(k.v / mx * 100).toFixed(1)}%;background:${cor}"></i></div><div class="v"><b>${brl0(k.v)}</b><em style="color:${cor}">${drePct(mg, 0)} sobra</em></div></div>`; }).join('')}
    <div class="dre-leg two mt8"><div><i style="background:var(--good)"></i><span>65% ou mais</span></div><div><i style="background:var(--s1)"></i><span>55% a 64%</span></div><div><i style="background:var(--s2)"></i><span>abaixo de 55%</span></div></div>
    <div class="hint">Sobra = 1 − custo ÷ venda a preço de tabela.</div></div>`;
}
function drePagto(m) {
  const pag = (m.pag || []).filter(p => p.v > 0), tot = sum(pag, p => p.v), cores = ['var(--s1)', 'var(--s3)', 'var(--s4)', 'var(--s2)', 'var(--ghost)'];
  const bt = `<button class="dre-lnk" data-dre="sheet" data-v="pag">Editar</button>`;
  if (!pag.length) return `<div class="card"><div class="card-h"><div class="card-t">Como o cliente paga</div>${bt}</div><div class="hint">Sem dados neste mês ainda.</div></div>`;
  let ac = 0; const fat = pag.map((p, i) => { const a = ac / tot * 100; ac += p.v; return `${cores[i % 5]} ${a.toFixed(2)}% ${(ac / tot * 100).toFixed(2)}%`; }).join(',');
  return `<div class="card"><div class="card-h"><div class="card-t">Como o cliente paga</div>${bt}</div>
    <div class="dre-pag"><div class="dre-rosca" style="background:conic-gradient(${fat})"><span>${brlK(tot)}</span></div>
    <div class="dre-leg col">${pag.map((p, i) => `<div><i style="background:${cores[i % 5]}"></i><span>${esc(p.n)}</span><b>${drePct(p.v / tot, 0)}</b></div>`).join('')}</div></div></div>`;
}
function dreVendedores(m) {
  const vd = m.vend || [], tot = sum(vd, x => x.v), bt = `<button class="dre-lnk" data-dre="sheet" data-v="vend">Editar</button>`;
  if (!vd.length) return `<div class="card"><div class="card-h"><div class="card-t">Vendedores</div>${bt}</div><div class="hint">Sem dados neste mês ainda.</div></div>`;
  return `<div class="card"><div class="card-h"><div class="card-t">Vendedores</div>${bt}</div>
    <div class="dre-stack">${vd.map((x, i) => `<i style="width:${(x.v / (tot || 1) * 100).toFixed(2)}%;background:${i ? 'var(--ig)' : 'var(--s1)'}"></i>`).join('')}</div>
    ${vd.map((x, i) => `<div class="dre-vd"><div class="top"><i style="background:${i ? 'var(--ig)' : 'var(--s1)'}"></i><b>${esc(x.n)}</b><span>${brl0(x.v)} · ${drePct(x.v / (tot || 1), 1)}</span></div>
      <div class="sub">Desconto ${brl0(x.d)} (${drePct(x.v + x.d > 0 ? x.d / (x.v + x.d) : null)} do preço de tabela) · ${dec2(x.pa)} peças por venda</div></div>`).join('')}</div>`;
}
function dreLinha(m, c, def, i) {
  const pr = c.rec > 0 ? 1 / c.rec : 0;
  if (def.r) {
    const v = c[def.r]; const cor = { rec: 's1', lb: 'gold', mc: 's3', op: 'good', fin: 'good2' }[def.r];
    return `<div class="dre-row res r-${cor}"><div class="nm"><b>= ${def.t}</b></div><div class="vl"><b>${brl(v)}</b></div><div class="pc"><em>${drePct(c.rec > 0 ? v * pr : null)} da receita</em></div></div>`;
  }
  const L = m.L[def.k], v = L.v || 0, neg = def.s === '-', est = L.e !== 'ok';
  return `<button class="dre-row ${est ? 'est' : ''}" data-dre="edit" data-k="${def.k}"><div class="nm"><span>${neg ? '−' : '+'} ${esc(def.t)}</span><div class="tg">${dreTag(L.o)}${dreSt(L.e, L.o)}</div></div>
    <div class="vl ${neg ? 'neg' : 'pos'}"><b>${neg && v ? '−' : ''}${brl(v)}</b></div><div class="pc"><i class="${neg ? 'neg' : 'pos'}" style="width:${Math.min(100, Math.abs(v) * pr * 100).toFixed(1)}%"></i><em>${drePct(c.rec > 0 ? v * pr : null)}</em></div>${L.nota ? `<div class="nt">${esc(L.nota)}</div>` : ''}</button>`;
}
function dreFixaRow(m, c, f) {
  const pr = c.rec > 0 ? 1 / c.rec : 0, est = f.e !== 'ok';
  return `<button class="dre-row ${est ? 'est' : ''}" data-dre="editfixa" data-id="${esc(f.id)}"><div class="nm"><span>− ${esc(f.n)}</span><div class="tg">${dreTag(f.o)}${dreSt(f.e, f.o)}</div></div>
    <div class="vl neg"><b>${f.v ? '−' : ''}${brl(f.v || 0)}</b></div><div class="pc"><i class="neg" style="width:${Math.min(100, (f.v || 0) * pr * 100).toFixed(1)}%"></i><em>${drePct(c.rec > 0 ? (f.v || 0) * pr : null)}</em></div>${f.nota ? `<div class="nt">${esc(f.nota)}</div>` : ''}</button>`;
}
function dreTabela(m, c) {
  const pre = [{ k: 'tabela', t: 'Vendas a preço de tabela', s: '+' }, { k: 'descontos', t: 'Descontos dados', s: '-' }, { k: 'frete', t: 'Frete cobrado', s: '+' }, { r: 'rec', t: 'Receita líquida' }, { k: 'cmv', t: 'CMV · custo das peças vendidas', s: '-' }, { r: 'lb', t: 'Lucro bruto' }, { k: 'comissao', t: 'Comissão da Dyeniffer (3%)', s: '-' }, { k: 'taxas', t: 'Taxas de maquininha', s: '-' }, { k: 'imposto', t: 'Imposto', s: '-' }, { r: 'mc', t: 'Margem de contribuição' }];
  let h = pre.map((d, i) => dreLinha(m, c, d, i)).join('');
  h += `<div class="dre-sub">Despesas fixas do mês</div>` + m.fixas.map(f => dreFixaRow(m, c, f)).join('') + `<div class="dre-tot"><span>Total das despesas fixas</span><b>${brl(c.fixas)}</b></div><button class="dre-add" data-dre="addfixa">+ Adicionar despesa</button>`;
  h += dreLinha(m, c, { r: 'op', t: 'Resultado operacional' }, 0) + dreLinha(m, c, { k: 'juros', t: 'Juros do empréstimo', s: '-' }, 0) + dreLinha(m, c, { r: 'fin', t: 'Resultado depois dos juros' }, 0);
  return `<div class="card dre-tab"><div class="card-h"><div class="card-t">DRE completo</div><span class="card-a">toque numa linha para editar</span></div>${h}</div>`;
}
function dreEvolucao(st, atual) {
  const meses = Object.keys(DRE_HIST).concat(dreMesesLista(st).filter(k => !DRE_HIST[k] || k === '2026-10')).filter((x, i, a) => a.indexOf(x) === i).sort();
  const val = k => { if (st[k] && k !== '2026-10') { const c = dreCalc(st[k]); return c.rec - c.fr; } return DRE_HIST[k] || 0; };
  const mx = Math.max.apply(null, meses.map(val)) || 1;
  return `<div class="card"><div class="card-h"><div class="card-t">Receita mês a mês</div><span class="card-a">sem frete</span></div>
    <div class="dre-evo">${meses.map(k => { const v = val(k), com = !!st[k]; return `<div class="${k === atual ? 'on' : ''}"><b>${OCULTO() ? '••' : nf0.format(Math.round(v / 1000))}</b><i class="${com ? 'ok' : ''}" style="height:${Math.max(3, v / mx * 100).toFixed(1)}%"></i><span>${cap(MES[+k.slice(5) - 1]).slice(0, 3)}</span></div>`; }).join('')}</div>
    <div class="hint">Valores em R$ mil. Dourado = mês com custos lançados (lucro real). Cinza = só a receita, sem custos lançados.</div></div>`;
}
function drePendencias(m) {
  const l = m.pend || [];
  return `<div class="sec-t">Falta confirmar</div><div class="card">
    ${l.length ? l.map((p, i) => `<div class="dre-pd ${p.f ? 'ok' : ''}"><button class="ck" data-dre="pendtoggle" data-i="${i}" aria-label="${p.f ? 'Marcar como pendente' : 'Marcar como resolvida'}">${p.f ? IC.ok : ''}</button><div class="tx">${esc(p.t)}</div><button class="x" data-dre="pendedit" data-i="${i}" aria-label="Editar">✎</button></div>`).join('') : '<div class="hint">Nada pendente.</div>'}
    <button class="dre-add" data-dre="pendadd">+ Adicionar pendência</button></div>`;
}
function dreAlertas(st, m, c) {
  const a = [], ms = dreMesesLista(st), ant = ms.filter(k => k < m.mes).pop();
  const pd = c.tab > 0 ? c.desc / c.tab : null;
  if (pd != null) {
    let t = `Desconto de ${dreNomeMes(m.mes).toLowerCase()}${m.ate ? ' até agora' : ''}: <b>${brl0(c.desc)}</b> (${drePct(pd, 2)} da tabela).`;
    let st2 = 'warn';
    if (ant) { const ca = dreCalc(st[ant]); if (ca.tab > 0) { const pa = ca.desc / ca.tab, dif = (pd - pa) * c.tab; t += ` Em ${dreNomeMes(ant).toLowerCase()} foi ${drePct(pa, 2)}. ${dif > 0 ? `Cerca de <b>${brl0(dif)}</b> a mais de margem perdida.` : 'Melhorou.'}`; if (dif <= 0) st2 = 'good'; } }
    const alu = m.fixas.find(f => f.id === 'alu'); if (alu && c.desc > alu.v) t += ' É maior que o aluguel.';
    a.push([st2, t]);
  }
  if (!m.ate) {
    const prev = ant ? (dreCalc(st[ant]).rec - dreCalc(st[ant]).fr) : DRE_HIST[addMesISO(m.mes, -1)];
    const atu = c.rec - c.fr;
    if (prev > 0) { const v = atu / prev - 1; a.push([v < 0 ? 'bad' : 'good', `A venda de ${dreNomeMes(m.mes).toLowerCase()} foi <b>${drePct(Math.abs(v), 0)} ${v < 0 ? 'menor' : 'maior'}</b> que a do mês anterior (${brl0(prev)}).`]); }
  }
  const top = (m.cats || []).slice().sort((x, y) => y.v - x.v).slice(0, 5).filter(k => k.v > 0);
  if (top.length) {
    const pior = top.slice().sort((x, y) => y.c / y.v - x.c / x.v)[0], melhor = top.filter(k => /camiseta/i.test(k.n))[0];
    a.push(['warn', `<b>${esc(pior.n)}</b> tem a pior relação de custo entre as 5 maiores categorias: o custo é ${drePct(pior.c / pior.v, 0)} do preço de tabela.${melhor ? ` A camiseta (${drePct(melhor.c / melhor.v, 0)}) paga as contas.` : ''}`]);
  }
  if (m.padrao > 0) a.push(['warn', `Neste mês, <b>${qtd(m.padrao)} vendas</b> foram para "Cliente Padrão" (sem cadastro).`]);
  const imp = m.L.imposto;
  if (imp && (imp.e === 'falta' || (c.rec > 0 && c.imp / c.rec < .01))) a.push(['bad', `Imposto: ${imp.e === 'falta' ? 'ainda não foi lançado' : 'está em ' + drePct(c.rec > 0 ? c.imp / c.rec : 0, 1) + ' da receita'}. Como ME no Simples, costuma ficar perto de 4% a 5% (aqui, ${brl0(c.rec * .04)} a ${brl0(c.rec * .05)}). Estimativa: confirme com o contador.`]);
  return a;
}
function addMesISO(mes, n) { const { y, m } = ymd(mes + '-01'); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); }
function dreAlertasCard(st, m, c) {
  const al = dreAlertas(st, m, c);
  return `<div class="sec-t">Alertas</div>` + al.map(([s, t]) => `<div class="alert ${s}">${IC.warn}<div>${t}</div></div>`).join('') +
    `<div class="card dre-metodo"><div class="card-h"><div class="card-t">Método do Lásaro do Carmo</div></div><ul>
      <li>O DRE é o "eletrocardiograma" da loja: olhe todo mês, não só o faturamento.</li>
      <li>Vender mais não é lucrar mais: acompanhe custos e descontos contra a receita.</li>
      <li>Só invista com fluxo de caixa livre, nunca com o capital de giro.</li>
      <li>A retirada dos sócios pesa na saúde financeira (hoje não há pró-labore) e não entra neste DRE.</li>
      <li>Reunião semanal de resultado e revisão mensal: resultado operacional, lucro líquido e variação dos custos.</li>
      <li>Dívida: empréstimo de R$ 50 mil, juros de 1% ao mês (R$ 500, já no DRE), vence entre abril e junho de 2027. O principal é dívida, não despesa: sai do caixa e não entra no DRE.</li></ul>
      <div class="hint">Leitura de gestão, não é aconselhamento contábil nem recomendação de investimento.</div></div>`;
}
function dreComoEsta(m, c) {
  const hoje = hojeISO(), ym = m.mes;
  let faltaMeta = Math.max(0, m.meta - c.rec), dias = null, media = null, linhaDias = '';
  if (m.ate) {
    const ini = addDias(m.ate, 1) > hoje ? addDias(m.ate, 1) : hoje;
    dias = 0; for (let d = ini; d.slice(0, 7) === ym; d = addDias(d, 1)) if (lojaAbre(d)) dias++;
    media = dias > 0 ? faltaMeta / dias : null;
    linhaDias = `<div class="row"><span>Dias que faltam no mês</span><span>${qtd(dias)}${media != null && faltaMeta > 0 ? ` · precisa de ${brl0(media)} por dia` : ''}</span></div>`;
  }
  const empate = c.empateJ, passou = empate != null && c.rec >= empate;
  const sit = empate == null ? { cor: 'warn', t: 'Ainda não dá para calcular o ponto de empate. Falta lançar as vendas e os custos do mês.' }
    : passou ? { cor: 'good', t: `Já passou do ponto de empate. Está dando <b>LUCRO de ${brl0(c.fin)}</b>${m.ate ? ' até agora' : ''}.` }
      : { cor: 'bad', t: `Faltam <b>${brl0(empate - c.rec)}</b> para empatar. Hoje está no <b>PREJUÍZO de ${brl0(Math.max(0, c.fixas + c.jur - c.mc))}</b>.` };
  const alvo = Math.max(m.meta, empate || 0, c.rec) * 1.02 || 1, w = v => Math.max(0, Math.min(100, v / alvo * 100)).toFixed(2);
  return `<div class="sec-t">Como está a loja</div><div class="card dre-como ${sit.cor}">
    <div class="dre-sit">${sit.t}</div>
    ${m.ate ? `<div class="hint">Números até o dia ${ddmm(m.ate)}. Os gastos estimados podem mudar.</div>` : ''}
    <div class="dre-meta"><div class="dre-meta-b"><i class="f" style="width:${w(c.rec)}%"></i>${empate ? `<i class="m e" style="left:${w(empate)}%"></i>` : ''}<i class="m g" style="left:${w(m.meta)}%"></i></div></div>
    <div class="row"><span>Já faturou</span><span><b>${brl0(c.rec)}</b></span></div>
    <div class="row"><span>Ponto de empate (com juros)</span><span><b>${empate ? brl0(empate) : '—'}</b>${c.empate ? `<br><small>sem juros: ${brl0(c.empate)}</small>` : ''}</span></div>
    <div class="row"><span>Falta para a meta de ${brl0(m.meta)}</span><span><b>${brl0(faltaMeta)}</b> · ${drePct(m.meta > 0 ? faltaMeta / m.meta : null, 0)}</span></div>
    ${linhaDias}
    <div class="row"><span>Lucro por R$ 100 vendidos</span><span><b>${c.rec > 0 ? (OCULTO() ? '••' : 'R$ ' + nf2.format(c.fin / c.rec * 100)) : '—'}</b></span></div>
    <div class="hint">Lucro = resultado depois dos juros. Não é aconselhamento contábil.</div></div>`;
}

/* ---- folha de edição ---- */
function dreSheetHtml(st, m) {
  const sh = S.dreSheet; if (!sh) return '';
  const inp = (id, rot, val, extra) => `<div class="field"><label for="${id}">${rot}</label><input class="input num" id="${id}" inputmode="decimal" value="${esc(val == null ? '' : val)}" ${extra || ''}></div>`;
  const fmt = v => v == null ? '' : String(v).replace('.', ',');
  const origSel = cur => `<div class="field"><label>Origem</label><div class="dre-opts">${Object.keys(DRE_ORIG).map(k => `<button type="button" data-dre="pick" data-g="o" data-v="${k}" aria-pressed="${cur === k}">${DRE_ORIG[k]}</button>`).join('')}</div></div>`;
  const stSel = cur => `<div class="field"><label>Situação</label><div class="seg"><button type="button" data-dre="pick" data-g="e" data-v="ok" aria-pressed="${cur === 'ok'}">Confirmado</button><button type="button" data-dre="pick" data-g="e" data-v="est" aria-pressed="${cur === 'est'}">Estimado</button><button type="button" data-dre="pick" data-g="e" data-v="falta" aria-pressed="${cur === 'falta'}">Falta informar</button></div></div>`;
  const repSel = cur => `<div class="field"><label>Repete todo mês?</label><div class="seg"><button type="button" data-dre="pick" data-g="r" data-v="sim" aria-pressed="${cur === 'sim'}">Sim, todo mês</button><button type="button" data-dre="pick" data-g="r" data-v="nao" aria-pressed="${cur === 'nao'}">Só este mês</button></div></div>`;
  let t = '', body = '', btn = 'Salvar';
  const P = S.drePick || {};
  if (sh.tipo === 'linha' || sh.tipo === 'fixa') {
    const L = sh.tipo === 'linha' ? m.L[sh.k] : m.fixas.find(f => f.id === sh.id); if (!L) return '';
    P.o = P.o || L.o; P.e = P.e || L.e; if (sh.tipo === 'fixa') P.r = P.r || (L.rep ? 'sim' : 'nao'); S.drePick = P;
    t = sh.tipo === 'linha' ? ({ tabela: 'Vendas a preço de tabela', descontos: 'Descontos dados', frete: 'Frete cobrado', cmv: 'CMV (custo das peças)', comissao: 'Comissão da Dyeniffer', taxas: 'Taxas de maquininha', imposto: 'Imposto', juros: 'Juros do empréstimo' }[sh.k]) : 'Despesa fixa';
    body = (sh.tipo === 'fixa' ? `<div class="field"><label for="dN">Nome</label><input class="input" id="dN" value="${esc(L.n)}" maxlength="40"></div>` : '') + inp('dV', 'Valor do mês (R$)', fmt(L.v)) + (sh.tipo === 'fixa' ? inp('dPct', '% de comissão sobre vendas de Outros vendedores (opcional)', fmt(L.comissaoPct)) : '') + (sh.tipo === 'fixa' ? repSel(P.r) : '') + origSel(P.o) + stSel(P.e) + `<div class="field"><label for="dNt">Observação (opcional)</label><input class="input" id="dNt" value="${esc(L.nota || '')}" maxlength="90"></div>`
      + (L.man ? `<button class="btn ghost" data-dre="voltaauto" data-k="${sh.tipo === 'fixa' ? 'f:' + esc(sh.id) : sh.k}">Voltar a atualizar sozinho</button>` : '') + (sh.tipo === 'fixa' ? `<button class="btn ghost bad" data-dre="rmfixa" data-id="${esc(sh.id)}">${S.dreRm === sh.id ? 'Toque de novo para remover' : 'Remover esta despesa'}</button>` : '');
  } else if (sh.tipo === 'addfixa') {
    P.o = P.o || 'marcelo'; P.e = P.e || 'ok'; P.r = P.r || 'nao'; S.drePick = P; t = 'Nova despesa';
    body = `<div class="field"><label for="dN">Nome</label><input class="input" id="dN" maxlength="40" placeholder="Ex.: Internet"></div>` + inp('dV', 'Valor do mês (R$)', '') + inp('dPct', '% de comissão sobre vendas de Outros vendedores (opcional)', '') + repSel(P.r) + origSel(P.o) + stSel(P.e);
  } else if (sh.tipo === 'phibo') {
    t = 'Números do Phibo';
    body = `<div class="hint">Digite ou cole os totais do mês que estão no Phibo. Tudo recalcula na hora.</div><div class="field"><label for="dAte">Vendas até o dia (deixe vazio se o mês fechou)</label><input class="input" type="date" id="dAte" value="${esc(m.ate || '')}"></div>`
      + inp('pVen', 'Vendas feitas', fmt(m.op.vendas)) + inp('pPec', 'Peças vendidas', fmt(m.op.pecas)) + inp('pTab', 'Vendas a preço de tabela (R$)', fmt(m.L.tabela.v)) + inp('pDes', 'Descontos dados (R$)', fmt(m.L.descontos.v)) + inp('pFre', 'Frete cobrado (R$)', fmt(m.L.frete.v)) + inp('pCmv', 'CMV, custo das peças (R$)', fmt(m.L.cmv.v)) + inp('pCom', 'Comissão da Dyeniffer (R$)', fmt(m.L.comissao.v)) + inp('pPad', 'Vendas para Cliente Padrão (opcional)', fmt(m.padrao));
  } else if (sh.tipo === 'meta') {
    t = 'Meta do mês'; body = inp('dV', 'Meta de receita líquida (R$)', fmt(m.meta)) + `<div class="hint">Escada: outubro R$ 100 mil, novembro R$ 150 mil, dezembro R$ 200 mil, janeiro R$ 120 mil.</div>`;
  } else if (sh.tipo === 'aviso') {
    t = 'Aviso do mês'; body = `<div class="field"><label for="dAv">Texto no topo do mês</label><textarea class="input" id="dAv" rows="4" maxlength="400">${esc(m.aviso || '')}</textarea></div>`;
  } else if (sh.tipo === 'novomes') {
    const ult = dreMesesLista(st).pop(); t = 'Novo mês';
    body = `<div class="field"><label for="dMes">Mês</label><input class="input" type="month" id="dMes" value="${addMesISO(ult, 1)}"></div><div class="hint">Copia do mês anterior os valores fixos (salários, aluguel, água e luz, contador e juros). O resto fica como "Falta informar".</div>`; btn = 'Criar mês';
  } else if (sh.tipo === 'cats') {
    t = 'Categorias'; body = `<div class="field"><label for="dTx">Uma por linha: categoria; peças; custo; venda a preço de tabela</label><textarea class="input" id="dTx" rows="10" style="font-size:13px">${esc((m.cats || []).map(k => [k.n, k.p, fmt(k.c), fmt(k.v)].join('; ')).join('\n'))}</textarea></div>`;
  } else if (sh.tipo === 'pag') {
    t = 'Formas de pagamento'; body = ['Pix', 'Crédito', 'Débito', 'Dinheiro'].map((n, i) => inp('pg' + i, n + ' (R$)', fmt(((m.pag || []).find(x => x.n === n) || {}).v))).join('');
  } else if (sh.tipo === 'vend') {
    t = 'Vendedores'; body = `<div class="field"><label for="dTx">Um por linha: nome; venda líquida; desconto em R$; peças por venda</label><textarea class="input" id="dTx" rows="5" style="font-size:13px">${esc((m.vend || []).map(k => [k.n, fmt(k.v), fmt(k.d), fmt(k.pa)].join('; ')).join('\n'))}</textarea></div>`;
  } else if (sh.tipo === 'pend') {
    const p = sh.i != null ? m.pend[sh.i] : null; t = p ? 'Editar pendência' : 'Nova pendência';
    body = `<div class="field"><label for="dTx">Texto</label><textarea class="input" id="dTx" rows="5" maxlength="500">${esc(p ? p.t : '')}</textarea></div>` + (p ? `<button class="btn ghost bad" data-dre="pendrm" data-i="${sh.i}">${S.dreRm === 'p' + sh.i ? 'Toque de novo para apagar' : 'Apagar pendência'}</button>` : '');
  }
  return `<div class="dre-bg" data-dre="fechar"></div><div class="dre-sheet" role="dialog" aria-label="${esc(t)}"><div class="dre-sh-h"><b>${esc(t)}</b><button data-dre="fechar" aria-label="Fechar">✕</button></div><div class="dre-sh-b">${body}</div><div class="dre-sh-f"><button class="btn" data-dre="salvar">${btn}</button></div></div>`;
}

/* ---- despesas ---- */
function dreDespesas(m, c) {
  const fx = m.fixas.slice().sort((a, b) => (b.v || 0) - (a.v || 0));
  const rows = fx.map(f => `<div class="dsp"><button class="dsp-b" data-dre="editfixa" data-id="${esc(f.id)}"><div class="nm"><b>${esc(f.n)}</b><div class="tg">${dreTag(f.o)}${dreSt(f.e, f.o)}${f.rep ? '<span class="dre-st rp">Todo mês</span>' : ''}${f.comissaoPct ? `<span class="dre-st rp">${f.comissaoPct}% de Outros</span>` : ''}</div>${f.nota ? `<div class="nt">${esc(f.nota)}</div>` : ''}</div><span class="vl">${brl(f.v || 0)}</span></button><button class="dsp-x" data-dre="rmfixa" data-id="${esc(f.id)}" aria-label="Remover ${esc(f.n)}">${S.dreRm === f.id ? 'Remover?' : '✕'}</button></div>`).join('');
  return `<div class="card"><div class="card-h"><div class="card-t">Despesas de ${dreNomeMes(m.mes)}</div></div>
    <div class="dre-mini"><div><span>Total das despesas</span><b>${brl(c.fixas)}</b></div><div><span>Comissão, taxas e imposto</span><b>${brl(c.com + c.tx + c.imp)}</b></div><div><span>Sobrou no mês</span><b>${brl(c.op)}</b></div></div>
    <button class="btn dsp-add" data-dre="addfixa">＋ Adicionar despesa</button>
    ${rows || '<div class="hint">Nenhuma despesa lançada neste mês.</div>'}
    <div class="hint mt8">Toque numa despesa para editar o valor. O ✕ remove (toque duas vezes). Em "Todo mês", a despesa já vem copiada quando você abrir o mês seguinte. O DRE recalcula na hora.</div></div>`;
}

/* ---- tela ---- */
function telaDRE() {
  const st = dreStore(), ms = dreMesesLista(st);
  if (!S.dreMes || !st[S.dreMes]) S.dreMes = ls.get('belor_dremes', null) && st[ls.get('belor_dremes', null)] ? ls.get('belor_dremes', null) : ms[ms.length - 1];
  const m = st[S.dreMes], c = dreCalc(m);
  setTimeout(dreSyncPendentes, 300);
  const ed = m.editado ? new Date(m.editado) : null;
  S.dreAba = S.dreAba || ls.get('belor_dreaba', 'dre');
  const abas = `<div class="seg dre-abas"><button data-dre="aba" data-v="dre" aria-pressed="${S.dreAba !== 'desp'}">DRE</button><button data-dre="aba" data-v="desp" aria-pressed="${S.dreAba === 'desp'}">Despesas</button></div>`;
  let h = abas + `<div class="dre-meses"><div class="seg dre-seg">${ms.map(k => `<button data-dre="mes" data-v="${k}" aria-pressed="${k === S.dreMes}">${dreNomeMes(k)}</button>`).join('')}</div><button class="dre-novo" data-dre="sheet" data-v="novomes">＋ Novo mês</button></div>`;
  h += `<div class="dre-edit">${ed ? 'Última edição: ' + ddmm(ed.toISOString().slice(0, 10)) + ' às ' + horaDe(ed.toISOString()) : 'Ainda sem edições: valores iniciais.'}${m.ate || m.aviso ? ' · <button class="dre-lnk" data-dre="sheet" data-v="aviso">editar aviso</button>' : ''}</div>`;
  const au = dreAutoOn(m);
  h += `<button class="dre-auto ${au ? 'on' : ''}" data-dre="autotog" aria-pressed="${au}"><i></i><span><b>${au ? 'Atualiza sozinho' : 'Automático desligado'}</b><em>${au ? 'Vendas, descontos, comissão e anúncios entram assim que a loja vende. Despesas lançadas somam na hora.' : 'Toque para o DRE puxar as vendas do mês sozinho.'}</em></span></button>`;
  const avisoTxt = au && m.ate ? `${dreNomeMes(m.mes)} ainda não fechou. As vendas vão do dia 1 até ${ddmm(m.ate)} e se atualizam sozinhas. Itens marcados como Estimado serão trocados pelos valores reais no fechamento.` : m.aviso;
  if (S.dreAba === 'desp') { h += dreDespesas(m, c) + dreSheetHtml(st, m); return `<div class="dre">${h}</div>`; }
  if (avisoTxt) h += `<div class="alert warn">${IC.warn}<div>${esc(avisoTxt)}</div></div>`;
  h += dreResumo(m, c) + dreVendas(m, c) + dreCem(m, c) + dreMetaCard(m, c) + dreCascata(m, c) + dreCategorias(m) + drePagto(m) + dreVendedores(m) + dreTabela(m, c) + dreEvolucao(st, m.mes) + drePendencias(m) + dreAlertasCard(st, m, c) + dreComoEsta(m, c);
  h += dreSheetHtml(st, m);
  return `<div class="dre">${h}</div>`;
}

/* ---- ações ---- */
function dreLer(id) { const el = document.getElementById(id); return el ? pnum(el.value) : null; }
function pnum(s) {
  let t = String(s == null ? '' : s).trim().replace(/[R$\s]/g, ''); if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = +t; return isFinite(n) ? n : null;
}
async function dreAgir(t) {
  const a = t.dataset.dre, st = dreStore(), m = st[S.dreMes];
  const re = () => { S._mesmaTela = true; render(); };
  if (a === 'mes') { S.dreMes = t.dataset.v; ls.set('belor_dremes', S.dreMes); window.scrollTo(0, 0); return re(); }
  if (a === 'sheet') { S.dreSheet = { tipo: t.dataset.v }; S.drePick = null; S.dreRm = null; return re(); }
  if (a === 'edit') { S.dreSheet = { tipo: 'linha', k: t.dataset.k }; S.drePick = null; return re(); }
  if (a === 'editfixa') { S.dreSheet = { tipo: 'fixa', id: t.dataset.id }; S.drePick = null; S.dreRm = null; return re(); }
  if (a === 'addfixa') { S.dreSheet = { tipo: 'addfixa' }; S.drePick = null; return re(); }
  if (a === 'aba') { S.dreAba = t.dataset.v; ls.set('belor_dreaba', S.dreAba); window.scrollTo(0, 0); return re(); }
  if (a === 'autotog') { m.auto = !dreAutoOn(m); if (m.auto) { m.opMan = false; Object.values(m.L).forEach(L => { delete L.man; }); m.fixas.forEach(f => { delete f.man; }); } await dreSalvar(m, true); toast(m.auto ? 'Atualiza sozinho com as vendas' : 'Automático desligado neste mês'); return re(); }
  if (a === 'voltaauto') { const k = t.dataset.k; if (k.startsWith('f:')) { const f = m.fixas.find(x => x.id === k.slice(2)); if (f) delete f.man; } else if (m.L[k]) delete m.L[k].man; S.dreSheet = null; S.drePick = null; await dreSalvar(m, true); return re(); }
  if (a === 'pendadd') { S.dreSheet = { tipo: 'pend', i: null }; return re(); }
  if (a === 'pendedit') { S.dreSheet = { tipo: 'pend', i: +t.dataset.i }; S.dreRm = null; return re(); }
  if (a === 'pendtoggle') { const p = m.pend[+t.dataset.i]; if (p) { p.f = !p.f; await dreSalvar(m, true); } return re(); }
  if (a === 'fechar') { S.dreSheet = null; S.drePick = null; S.dreRm = null; return re(); }
  if (a === 'pick') {
    const g = t.dataset.g; S.drePick = Object.assign(S.drePick || {}, { [g]: t.dataset.v });
    t.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === t))); return;
  }
  if (a === 'rmfixa') { if (S.dreRm === t.dataset.id) { m.fixas = m.fixas.filter(f => f.id !== t.dataset.id); S.dreSheet = null; S.dreRm = null; S.drePick = null; await dreSalvar(m); return re(); } S.dreRm = t.dataset.id; return re(); }
  if (a === 'pendrm') { if (S.dreRm === 'p' + t.dataset.i) { m.pend.splice(+t.dataset.i, 1); S.dreSheet = null; S.dreRm = null; await dreSalvar(m); return re(); } S.dreRm = 'p' + t.dataset.i; return re(); }
  if (a === 'salvar') {
    const sh = S.dreSheet; if (!sh) return; const P = S.drePick || {}; const val = id => dreLer(id); const txt = id => (document.getElementById(id) || {}).value || '';
    if (sh.tipo === 'linha') { const L = m.L[sh.k], v = val('dV'); if (v == null || v < 0) return toast('Digite um valor válido'); Object.assign(L, { v: r2d(v), o: P.o || L.o, e: P.e || L.e, nota: txt('dNt').trim(), man: true }); }
    else if (sh.tipo === 'fixa') {
      const L = m.fixas.find(f => f.id === sh.id); if (!L) return;
      const v = val('dV'), pct = val('dPct'), temPct = pct != null && pct > 0;
      if (!temPct && (v == null || v < 0)) return toast('Digite um valor válido');
      Object.assign(L, { n: txt('dN').trim() || L.n, o: P.o || L.o, e: P.e || L.e, nota: txt('dNt').trim(), rep: (P.r || (L.rep ? 'sim' : 'nao')) === 'sim' });
      if (temPct) { L.comissaoPct = pct; L.man = false; } else { L.comissaoPct = null; L.v = r2d(v); }
      if (L.id === 'anu') L.man = true;
    }
    else if (sh.tipo === 'addfixa') {
      const v = val('dV'), n = txt('dN').trim(), pct = val('dPct'), temPct = pct != null && pct > 0;
      if (!n) return toast('Preencha o nome');
      if (!temPct && (v == null || v < 0)) return toast('Preencha o valor ou a porcentagem de comissão');
      m.fixas.push({ id: 'x' + Date.now().toString(36), n, v: temPct ? 0 : r2d(v), o: P.o || 'marcelo', e: P.e || 'ok', nota: '', rep: P.r === 'sim', comissaoPct: temPct ? pct : null });
    }
    else if (sh.tipo === 'phibo') {
      const g = (id, f) => { const v = val(id); return v == null ? f : r2d(v); };
      m.op.vendas = g('pVen', m.op.vendas); m.op.pecas = g('pPec', m.op.pecas); m.padrao = val('pPad');
      [['pTab', 'tabela'], ['pDes', 'descontos'], ['pFre', 'frete'], ['pCmv', 'cmv'], ['pCom', 'comissao']].forEach(([id, k]) => { const v = val(id); if (v != null) Object.assign(m.L[k], { v: r2d(v), o: 'phibo', e: 'ok', man: true }); });
      m.opMan = true;
      m.ate = txt('dAte') || '';
    }
    else if (sh.tipo === 'meta') { const v = val('dV'); if (!(v > 0)) return toast('Digite a meta'); m.meta = v; }
    else if (sh.tipo === 'aviso') m.aviso = txt('dAv').trim().slice(0, 400);
    else if (sh.tipo === 'novomes') {
      const novo = txt('dMes'); if (!/^\d{4}-\d{2}$/.test(novo)) return toast('Escolha o mês'); if (st[novo]) { S.dreMes = novo; S.dreSheet = null; return re(); }
      const nm = dreNovoMesObj(st, novo);
      S.dreMes = novo; ls.set('belor_dremes', novo); S.dreSheet = null; await dreSalvar(nm); return re();
    }
    else if (sh.tipo === 'cats') m.cats = txt('dTx').split('\n').map(l => l.split(';').map(x => x.trim())).filter(x => x[0] && pnum(x[3]) != null).map(x => ({ n: x[0], p: pnum(x[1]) || 0, c: pnum(x[2]) || 0, v: pnum(x[3]) }));
    else if (sh.tipo === 'pag') m.pag = ['Pix', 'Crédito', 'Débito', 'Dinheiro'].map((n, i) => ({ n, v: val('pg' + i) || 0 })).filter(x => x.v > 0);
    else if (sh.tipo === 'vend') m.vend = txt('dTx').split('\n').map(l => l.split(';').map(x => x.trim())).filter(x => x[0] && pnum(x[1]) != null).map(x => ({ n: x[0], v: pnum(x[1]), d: pnum(x[2]) || 0, pa: pnum(x[3]) || 0 }));
    else if (sh.tipo === 'pend') { const tx = txt('dTx').trim(); if (!tx) return toast('Escreva a pendência'); if (sh.i != null) m.pend[sh.i].t = tx; else m.pend.push({ id: 'p' + Date.now().toString(36), t: tx, f: false }); }
    S.dreSheet = null; S.drePick = null; S.dreRm = null;
    await dreSalvar(m); return re();
  }
}
document.addEventListener('click', e => { const t = e.target.closest('[data-dre]'); if (t) { e.preventDefault(); dreAgir(t); } });

/* ---------------- ações ---------------- */
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-tab],[data-per],[data-act],#btnSync,#btnOlho'); if (!t) return;
  if (t.id === 'btnOlho') { S.oculto = !S.oculto; ls.set('belor_oculto', S.oculto); S._mesmaTela = true; render(); toast(S.oculto ? 'Valores escondidos' : 'Valores à mostra'); return; }
  if (t.dataset.tab) { S.tab = t.dataset.tab; ls.set('belor_tab', S.tab); window.scrollTo(0, 0); render(); return; }
  if (t.dataset.per) { S.periodo = t.dataset.per; ls.set('belor_periodo', S.periodo); S.funilCustom = false; ls.set('belor_fcustom', false); S._mesmaTela = true; render(); return; }
  if (t.id === 'btnSync') { await buscar(S.pin); S._mesmaTela = true; render(); toast(S.erro ? 'Não deu pra atualizar agora' : 'Atualizado'); return; }
  const act = t.dataset.act;
  if (act === 'fCustom') { S.funilCustom = true; ls.set('belor_fcustom', true); S._mesmaTela = true; render(); return; }
  if (act === 'fAplicar') {
    const de = ($('#fDe') || {}).value, ate = ($('#fAte') || {}).value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de || '') || !/^\d{4}-\d{2}-\d{2}$/.test(ate || '')) { toast('Escolha as duas datas'); return; }
    S.fDe = de <= ate ? de : ate; S.fAte = de <= ate ? ate : de; ls.set('belor_fde', S.fDe); ls.set('belor_fate', S.fAte); S._mesmaTela = true; render(); return;
  }
  if (act === 'cliPer') { S.cliPer = t.dataset.v; ls.set('belor_cliper', S.cliPer); S._mesmaTela = true; render(); return; }
  if (act === 'cliAplicar') {
    const de = ($('#cliDe') || {}).value, ate = ($('#cliAte') || {}).value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de || '') || !/^\d{4}-\d{2}-\d{2}$/.test(ate || '')) { toast('Escolha as duas datas'); return; }
    S.cliDe = de <= ate ? de : ate; S.cliAte = de <= ate ? ate : de; ls.set('belor_clide', S.cliDe); ls.set('belor_cliate', S.cliAte); S._mesmaTela = true; render(); return;
  }
  if (act === 'rede') { S.redeSel = t.dataset.v; ls.set('belor_rede', S.redeSel); S._mesmaTela = true; render(); return; }
  if (act === 'ftipo') { S.funilTipo = t.dataset.v; ls.set('belor_ftipo', S.funilTipo); S._mesmaTela = true; render(); return; }
  if (act === 'forient') { S.funilOrient = S.funilOrient === 'h' ? 'v' : 'h'; ls.set('belor_forient', S.funilOrient); S._mesmaTela = true; render(); return; }
  if (act === 'pushTotal') {
    const novo = !(S.data && S.data.config && S.data.config.push_total);
    t.disabled = true;
    try { const r = await postar({ acao: 'config', config: { push_total: novo } }); if (r && r.ok) { await buscar(S.pin, true); toast(novo ? 'Notificação com o total do dia' : 'Notificação só com valor e forma de pagamento'); } else toast('Não deu pra salvar agora'); } catch (err) { toast('Sem conexão'); }
    S._mesmaTela = true; render(); return;
  }
  if (act === 'entrar') {
    const pin = ($('#fPin').value || '').trim(); if (!pin) return;
    t.disabled = true; t.textContent = 'Entrando…';
    const ok = await buscar(pin);
    if (ok) { S.pin = pin; ls.set('belor_pin', pin); render(); } else { $('#app').innerHTML = telaPin(S.erro === 'chave' ? 'Código não confere.' : 'Sem conexão. Tente de novo.'); }
  }
  if (act === 'sair') { ls.del('belor_pin'); ls.del('belor_cache'); S.pin = null; S.data = null; render(); }
  if (act === 'tabela') { S.abertos.tabela = !S.abertos.tabela; S._mesmaTela = true; render(); }
  if (act === 'salvarMetas') {
    const p = s => num(String(s).replace(/[^\d,.]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    const meta = p($('#fMeta').value), tk = p($('#fTicket').value), pa = p($('#fPa').value);
    const mes = hojeISO().slice(0, 7);
    const valores = Object.assign({}, meta ? { meta_mes: meta } : {}, tk ? { ticket: tk } : {}, pa ? { pa } : {});
    S.metasLocais = { mes, valores }; ls.set('belor_metas', S.metasLocais);
    t.disabled = true; t.textContent = 'Salvando…';
    let ok = false;
    try {
      const r = await postar({ acao: 'config', config: Object.assign({}, tk ? { ticket: tk } : {}, pa ? { pa } : {}, meta ? { metas_mes: { [mes]: meta } } : {}) });
      ok = !!(r && r.ok);
    } catch (err) {}
    if (ok) { S.metasLocais = {}; ls.del('belor_metas'); await buscar(S.pin, true); toast('Metas salvas'); }
    else toast('Salvo só neste aparelho (sem conexão)');
    S._mesmaTela = true; render();
  }
  if (act === 'push') ativarPush();
  if (act === 'somTestar') { destravarSom(); toast(somVenda() ? 'Tocando… (sem som? veja se o iPhone está no silencioso)' : 'Este aparelho não toca som aqui'); }
  if (act === 'somToggle') { S.somOn = !S.somOn; ls.set('belor_som', S.somOn); if (S.somOn) { destravarSom(); somVenda(); } S._mesmaTela = true; render(); toast(S.somOn ? 'Som de venda ligado' : 'Som de venda desligado'); }
});
document.addEventListener('toggle', e => { const d = e.target; if (d.matches && d.matches('details.tipbox')) S.abertos['d_' + d.dataset.id] = d.open; }, true);

async function postar(corpo) {
  const r = await fetch(S.api, { method: 'POST', body: JSON.stringify(Object.assign({ k: S.pin }, corpo)), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' });
  return r.json();
}

/* ---------------- notificações (Web Push) ---------------- */
function b64urlParaBytes(s) { const p = '='.repeat((4 - s.length % 4) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); }
async function ativarPush() {
  try {
    const push = S.data && S.data.push; if (!push || !push.vapid) return toast('Notificações ainda não ligadas no servidor');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Notificação não autorizada'); S._mesmaTela = true; render(); return; }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlParaBytes(push.vapid) });
    const r = await postar({ acao: 'inscrever', sub: sub.toJSON(), aparelho: navigator.userAgent.slice(0, 120) });
    if (r && r.ok) { ls.set('belor_push_ok', true); ls.set('belor_push_ep', sub.endpoint); toast(typeof r.teste === 'number' && r.teste >= 200 && r.teste < 300 ? 'Pronto! Deve chegar uma notificação de teste' : 'Inscrito, mas o teste não saiu (' + r.teste + ')'); }
    else toast('Não deu pra ligar agora');
  } catch (e) { toast('Erro ao ativar: ' + e.message); }
  S._mesmaTela = true; render();
}
// Se o iPhone trocar a inscrição sozinho, avisa o servidor sem incomodar.
async function garantirPush() {
  try {
    const push = S.data && S.data.push;
    if (!push || !push.vapid || !('serviceWorker' in navigator) || !('PushManager' in window) || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlParaBytes(push.vapid) });
    if (sub && sub.endpoint !== ls.get('belor_push_ep', null)) {
      const r = await postar({ acao: 'inscrever', sub: sub.toJSON(), aparelho: navigator.userAgent.slice(0, 120), testar: false });
      if (r && r.ok) { ls.set('belor_push_ep', sub.endpoint); ls.set('belor_push_ok', true); }
    }
  } catch (e) {}
}

/* ---------------- início ---------------- */
async function iniciar() {
  render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (S.pin) { await buscar(S.pin, true); if (S.erro === 'chave') { ls.del('belor_pin'); S.pin = null; } render(); garantirPush(); }
  const atualizar = async (forcar) => {
    if (!S.pin || document.visibilityState !== 'visible') return;
    if (!forcar && Date.now() - S.ultimaBusca < 20000) return;
    await buscar(S.pin, true); S._mesmaTela = true;
    if (!document.querySelector('input:focus') && !S.dreSheet) render();
  };
  setInterval(() => { if (Date.now() - S.ultimaBusca > 110000) atualizar(); }, 30000);
  document.addEventListener('visibilitychange', () => atualizar());
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', ev => {
    if (!ev.data) return;
    if (ev.data.tipo === 'abrir' && ev.data.tab) { S.tab = ev.data.tab; ls.set('belor_tab', S.tab); render(); atualizar(true); }
    if (ev.data.tipo === 'push') atualizar(true);
  });
}
iniciar();
})();
