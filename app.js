/* EQUIPAMENTOS 1312 – apontamento diário de equipamentos (celular do apontador).
   Fase 1: lista "Hoje" com pré-preenchimento e "Repetir ontem", apontamento (situação, tempos, parada, motivo, foto),
   diagnóstico na hora de gravar, fila sem internet e "Desfazer" por 10 s.
   Grava na planilha Google pela nuvem própria (Apps Script). Nada da obra fica no GitHub. */
'use strict';

const VERSAO = '1.1.2';
const DATA_VERSAO = '22/12/2026';
const JORNADA = { inicio: '07:00', termino: '16:24', almoco: 60 };   // padrão combinado (07:00 às 16:24) – almoço [a confirmar]
const MEIO = { inicio: '07:00', termino: '11:00', almoco: 0 };
const MOTIVO_QUEBRA = 'MANUTENÇÃO / QUEBRA';
const SIT = [['TRABALHOU', 'Trabalhou'], ['TRABALHOU COM PARADA', 'Trabalhou com parada'], ['PARADO', 'Parado o dia todo'], ['AUSENTE', 'Ausente (não veio)']];
const DIAS_ATRAS_AVISO = 3, HORAS_AVISO = 12, ESPERA_ENVIO = 10000;

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const hojeISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const br = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 86400000);
const min = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? +m[1] * 60 + +m[2] : NaN; };
const horas = (ini, fim, almoco) => { const a = min(ini), b = min(fim); if (isNaN(a) || isNaN(b) || a === b) return 0;
  return Math.max((b > a ? b - a : b + 1440 - a) - (+almoco || 0), 0) / 60; };
const fmtH = h => (Math.round(h * 100) / 100).toFixed(2).replace('.', ',') + ' h';
const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

/* ------------------------------------------------------------------ guarda no aparelho (IndexedDB) */
const BD = {
  db: null,
  abrir() { return this.db ? Promise.resolve(this.db) : new Promise((ok, falha) => {
    const r = indexedDB.open('equip1312', 1);
    r.onupgradeneeded = () => { ['cfg', 'fila', 'dados'].forEach(n => r.result.createObjectStore(n)); };
    r.onsuccess = () => { this.db = r.result; ok(this.db); }; r.onerror = () => falha(r.error); }); },
  async op(loja, modo, f) { const db = await this.abrir(); return new Promise((ok, falha) => {
    const t = db.transaction(loja, modo), s = t.objectStore(loja), q = f(s); t.oncomplete = () => ok(q && q.result); t.onerror = () => falha(t.error); }); },
  ler: (l, k) => BD.op(l, 'readonly', s => s.get(k)),
  gravar: (l, v, k) => BD.op(l, 'readwrite', s => s.put(v, k)),
  apagar: (l, k) => BD.op(l, 'readwrite', s => s.delete(k)),
  todos: l => BD.op(l, 'readonly', s => s.getAll()),
};

/* ------------------------------------------------------------------ estado */
const E = { tela: 'login', usuario: null, google: null, data: hojeISO(), dados: null, fila: [], ap: null, filtro: { busca: '', enc: '', fr: '' },
  ordem: 'frente', buscando: false, erroNuvem: '', enviando: false, aparelho: '', tEnvio: null };

function aviso(t, ms = 2500) { const a = $('#aviso'); a.textContent = t; a.hidden = false; clearTimeout(aviso.t); aviso.t = setTimeout(() => { a.hidden = true; }, ms); }
function ir(t) { E.tela = t; desenhar(); window.scrollTo(0, 0); }

/* ------------------------------------------------------------------ nuvem */
async function nuvem(acao, dados = {}, espera = 60000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), espera);
  let r;
  try {
    r = await fetch(CONFIG.nuvem_url, { method: 'POST', redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: ctl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ acao, aparelho: E.aparelho, versao_app: VERSAO, ...dados }) });
  } catch (e) { throw new Error(navigator.onLine === false ? 'sem internet' : 'a nuvem não respondeu (internet fraca?)'); }
  finally { clearTimeout(t); }
  let j; try { j = await r.json(); } catch (e) { throw new Error('resposta estranha da nuvem – confira o config.js'); }
  if (!j.ok) {
    if (j.codigo === 'sessao' && E.usuario) { E.usuario.sessao = ''; await BD.gravar('cfg', E.usuario, 'usuario'); }
    throw Object.assign(new Error(j.erro || 'a nuvem recusou'), { codigo: j.codigo || '' });
  }
  return j;
}
const sessao = () => (E.usuario && E.usuario.sessao && E.usuario.expira > Date.now()) ? E.usuario.sessao : '';

async function buscarDados(mostrar) {
  if (!sessao() || E.buscando) return;
  E.buscando = true; if (E.tela === 'hoje') desenhar();
  try {
    const j = await nuvem('dados', { sessao: sessao(), data: E.data }, 90000);
    E.dados = { data: j.data, equipamentos: j.equipamentos, listas: j.listas, motivos: j.motivos, lido_em: Date.now() };
    await BD.gravar('dados', E.dados, E.data);
    E.erroNuvem = '';
    if (mostrar) aviso('Lista atualizada da planilha', 2000);
  } catch (e) { E.erroNuvem = e.message; if (mostrar) aviso('Não leu a planilha: ' + e.message, 4000); }
  finally { E.buscando = false; if (E.tela === 'hoje') desenhar(); }
}

/* fila: o apontamento fica guardado no celular e sobe quando houver internet (10 s depois, para dar tempo do Desfazer) */
function agendarEnvio(ms = ESPERA_ENVIO) { clearTimeout(E.tEnvio); E.tEnvio = setTimeout(enviarFila, ms); }
async function enviarFila() {
  if (E.enviando || !sessao() || navigator.onLine === false) return;
  const prontos = E.fila.filter(r => !r.erro || r.tentar);
  if (!prontos.length) return;
  E.enviando = true; redesenharFaixa();
  try {
    for (let i = 0; i < prontos.length; i += 10) {
      const lote = prontos.slice(i, i + 10);
      const j = await nuvem('gravar', { sessao: sessao(), registros: lote.map(r => ({ ...r, erro: undefined, tentar: undefined })) }, 120000);
      for (const res of j.resultados || []) {
        const r = E.fila.find(x => x.rid === res.rid); if (!r) continue;
        if (res.ok) { E.fila = E.fila.filter(x => x.rid !== r.rid); await BD.apagar('fila', r.rid); marcarGravado(r, res); }
        else { r.erro = res.erro || 'não gravou'; r.conflito = !!res.conflito; r.tentar = false; await BD.gravar('fila', r, r.rid); }
      }
    }
    E.erroNuvem = '';
    const n = E.fila.filter(r => r.erro).length;
    if (n) aviso(`${n} apontamento(s) não gravaram: veja na lista (vermelho).`, 5000);
  } catch (e) { E.erroNuvem = e.message; }
  finally { E.enviando = false; if (E.tela === 'hoje') desenhar(); else redesenharFaixa(); }
}
function marcarGravado(r, res) {
  if (!E.dados || E.dados.data !== r.data) return;
  const eq = E.dados.equipamentos.find(x => x.id === r.id); if (!eq) return;
  eq.hoje = { linha: res.linha, encarregado: ['AUSENTE'].includes(r.situacao) || (r.situacao === 'PARADO' && r.motivo === MOTIVO_QUEBRA) ? '' : r.encarregado,
    frente: ['AUSENTE'].includes(r.situacao) || (r.situacao === 'PARADO' && r.motivo === MOTIVO_QUEBRA) ? '' : r.frente,
    observacao: r.observacao, apontador: E.usuario.nome, situacao: r.situacao, inicio: r.inicio, termino: r.termino, almoco: r.almoco,
    parada_inicio: r.parada_inicio, parada_termino: r.parada_termino, motivo: r.motivo, foto: r.foto ? 'enviada' : (eq.hoje?.foto || ''),
    horimetro: r.horimetro, rid: r.rid, apontada: true, avisos: r.uso?.avisos || '',
    operador1: r.operador1 || '', horas_op1: r.horas_op1, operador2: r.operador2 || '', horas_op2: r.horas_op2 };
  BD.gravar('dados', E.dados, E.dados.data);
}

/* ------------------------------------------------------------------ desenho */
function desenhar() {
  if (E.tela !== 'login' && !sessaoLocalValida()) E.tela = 'login';
  $('#btVoltar').hidden = !['apontar', 'config', 'todos'].includes(E.tela);
  ({ login: telaLogin, hoje: telaHoje, apontar: telaApontar, config: telaConfig, todos: telaRepetirTodos })[E.tela]();
}
const sessaoLocalValida = () => !!(E.usuario && E.usuario.expira > Date.now());
$('#btVoltar').onclick = () => { if (E.tela === 'apontar' && E.ap && E.ap.mudou && !confirm('Sair sem gravar este apontamento?')) return; ir('hoje'); };
$('#btMenu').onclick = () => { if (sessaoLocalValida()) ir('config'); };

function redesenharFaixa() { const el = $('#faixa'); if (el) el.outerHTML = faixaHtml(); }
function faixaHtml() {
  const nf = E.fila.length, ne = E.fila.filter(r => r.erro).length;
  let cls = 'OK', t = '☁ Tudo gravado na planilha.';
  if (E.enviando) { cls = 'ATENCAO'; t = '☁ Gravando na planilha…'; }
  else if (ne) { cls = 'BLOQUEIA'; t = `⛔ ${ne} apontamento(s) com erro: toque no cartão vermelho para corrigir.`; }
  else if (nf) { cls = 'ATENCAO'; t = `☁ ${nf} na fila${E.erroNuvem ? ' (' + esc(E.erroNuvem) + ')' : ''}. Sobe sozinho quando houver internet.`; }
  else if (E.erroNuvem) { cls = 'ATENCAO'; t = '☁ ' + esc(E.erroNuvem); }
  return `<div class="alerta ${cls}" id="faixa">${t}</div>`;
}

/* ------------------------------------------------------------------ login */
function telaLogin() {
  $('#titulo').textContent = 'Equipamentos 1312'; $('#subtitulo').textContent = 'Entrar';
  const g = E.google;
  let corpo;
  if (g && g.situacao === 'novo') {
    corpo = `<div class="alerta ATENCAO"><b>${esc(g.email)}</b> ainda não tem acesso.</div>
      <label class="campo" for="inNome">Seu nome (igual à lista de APONTADORES)</label><input type="text" id="inNome" value="${esc(g.nome || '')}">
      <label class="campo" for="inObs">Observação (opcional)</label><input type="text" id="inObs" maxlength="200">
      <button class="bt prim grande" id="btPedir" style="margin-top:10px">Pedir acesso</button>
      <p class="mini">Quem autoriza: ${esc(CONFIG.contato_admin)}.</p><button class="bt" id="btOutra">Entrar com outra conta</button>`;
  } else if (g && g.situacao === 'pedido') {
    corpo = `<div class="alerta OK">Pedido de ${esc(g.email)} enviado${g.quando ? ' em ' + esc(g.quando) : ''}. Aguarde o administrador liberar e entre de novo.</div>
      <button class="bt grande" id="btOutra">Já fui liberado: entrar</button>`;
  } else if (g && g.situacao === 'recusado') {
    corpo = `<div class="alerta BLOQUEIA">${esc(g.email)}: acesso não liberado${g.motivo ? ' (' + esc(g.motivo) + ')' : ''}. Fale com ${esc(CONFIG.contato_admin)}.</div>
      <button class="bt prim" id="btDeNovo">Já liberaram: tentar de novo</button>
      <button class="bt" id="btOutra" style="margin-top:8px">Entrar com outra conta</button>`;
  } else {
    corpo = `<p>Entre com a <b>conta Google deste celular</b>.</p><div id="gBotao" class="g-botao"><span class="muted">Carregando o botão do Google…</span></div>
      <p class="mini">A entrada vale até o fim do dia. Depois o app funciona mesmo com sinal fraco: o apontamento fica guardado e sobe sozinho.</p>`;
  }
  $('#tela').innerHTML = `<div class="card">${corpo}</div><div class="versao">v${VERSAO} – ${DATA_VERSAO}</div>`;
  const on = (id, f) => { const el = $('#' + id); if (el) el.onclick = f; };
  on('btOutra', () => { E.google = null; try { google.accounts.id.disableAutoSelect(); } catch (e) { /* sem GSI */ } desenhar(); });
  on('btDeNovo', () => respostaGoogle({ credential: E.google.token }));
  on('btPedir', async () => {
    try { const j = await nuvem('pedido', { id_token: E.google.token, nome: $('#inNome').value, observacao: $('#inObs').value });
      E.google.situacao = j.situacao === 'ja' ? 'novo' : 'pedido'; aviso('Pedido enviado ao administrador', 3000); desenhar(); }
    catch (e) { aviso('Não enviou: ' + e.message, 4000); }
  });
  if (!$('#gBotao')) return;
  carregarGSI().then(() => {
    const el = $('#gBotao'); if (!el) return;
    google.accounts.id.initialize({ client_id: CONFIG.google_client_id, callback: respostaGoogle, auto_select: false, ux_mode: 'popup', use_fedcm_for_prompt: true });
    el.innerHTML = '';
    google.accounts.id.renderButton(el, { theme: 'filled_blue', size: 'large', text: 'signin_with', shape: 'pill', locale: 'pt-BR', width: 280 });
  }).catch(() => { const el = $('#gBotao'); if (el) el.innerHTML = '<div class="alerta ATENCAO">Sem internet: para entrar com o Google é preciso internet só agora.</div>'; });
}
function carregarGSI() {
  if (window.google && google.accounts) return Promise.resolve();
  return new Promise((ok, falha) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = ok; s.onerror = falha; document.head.appendChild(s); });
}
async function respostaGoogle(resp) {
  try {
    aviso('Conferindo o acesso…', 8000);
    const j = await nuvem('entrar', { id_token: resp.credential });
    if (j.situacao === 'ok') {
      E.usuario = { ...j.usuario, sessao: j.sessao, expira: j.expira };
      await BD.gravar('cfg', E.usuario, 'usuario'); E.google = null;
      aviso('Bem-vindo, ' + E.usuario.nome, 2000); ir('hoje'); buscarDados(); enviarFila(); return;
    }
    let email = ''; try { email = JSON.parse(atob(resp.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email; } catch (e) { /* sem e-mail */ }
    E.google = { situacao: j.situacao, email, token: resp.credential, quando: j.quando, motivo: j.motivo, nome: '' };
    desenhar();
  } catch (e) { aviso('Entrada não concluída: ' + e.message, 5000); }
}

/* ------------------------------------------------------------------ tela HOJE */
function estadoEq(eq) {
  const f = E.fila.find(r => r.data === E.data && r.id === eq.id);
  if (f) return f.erro ? ['erro', '⛔ ' + f.erro] : ['fila', '☁ na fila'];
  const h = eq.hoje;
  if (h && h.apontada) return h.avisos ? ['aviso', '✓ apontado com aviso'] : ['ok', '✓ apontado' + (h.apontador ? ' por ' + h.apontador : '')];
  return ['', 'falta apontar'];
}
const opPadrao = eq => (eq.ultimo && eq.ultimo.operador1) || eq.operador || '';
function podeRepetir(eq) { const u = eq.ultimo; return !!(u && u.encarregado && u.frente && opPadrao(eq) && (!u.situacao || u.situacao.startsWith('TRABALHOU'))); }

function telaHoje() {
  $('#titulo').textContent = 'Equipamentos – ' + br(E.data); $('#subtitulo').textContent = (E.usuario?.nome || '') + ' · v' + VERSAO;
  const d = E.dados && E.dados.data === E.data ? E.dados : null;
  if (!d) {
    $('#tela').innerHTML = `<div class="card"><label class="campo" for="inData">Dia</label><input type="date" id="inData" value="${E.data}" max="${hojeISO()}">
      <p>${E.buscando ? 'Lendo a planilha…' : (E.erroNuvem ? '<b>Não leu a planilha:</b> ' + esc(E.erroNuvem) : 'Sem dados deste dia no celular.')}</p>
      <button class="bt prim grande" id="btLer">Ler a planilha</button></div>${faixaHtml()}`;
    $('#inData').onchange = trocarDia; $('#btLer').onclick = () => buscarDados(true);
    return;
  }
  const eqs = d.equipamentos.slice();
  const st = new Map(eqs.map(e => [e.id, estadoEq(e)]));
  const apont = eqs.filter(e => ['ok', 'aviso', 'fila'].includes(st.get(e.id)[0])).length;
  const encs = [...new Set(eqs.map(e => (e.hoje?.encarregado) || e.ultimo?.encarregado).filter(Boolean))].sort();
  const frs = [...new Set(eqs.map(e => (e.hoje?.frente) || e.ultimo?.frente).filter(Boolean))].sort();
  const F = E.filtro, b = norm(F.busca);
  const ondeE = e => (e.hoje?.encarregado) || e.ultimo?.encarregado || '', ondeF = e => (e.hoje?.frente) || e.ultimo?.frente || '';
  let lista = eqs.filter(e => (!F.enc || ondeE(e) === F.enc) && (!F.fr || ondeF(e) === F.fr)
    && (!b || norm([e.id, e.maquina, e.empresa, e.modelo, e.placa, e.operador, ondeE(e), ondeF(e)].join(' ')).includes(b)));
  const chaveOrd = e => E.ordem === 'enc' ? ondeE(e) : E.ordem === 'id' ? e.id : ondeF(e);
  lista.sort((a, c) => (st.get(a.id)[0] ? 1 : 0) - (st.get(c.id)[0] ? 1 : 0) || chaveOrd(a).localeCompare(chaveOrd(c)) || a.id.localeCompare(c.id, 'pt', { numeric: true }));
  const pendRep = eqs.filter(e => !st.get(e.id)[0] && podeRepetir(e)).length;
  $('#tela').innerHTML = `
    <div class="card">
      <div class="linha"><input type="date" id="inData" value="${E.data}" max="${hojeISO()}"><button class="bt" id="btLer">${E.buscando ? 'Lendo…' : '↻ Ler planilha'}</button></div>
      <div class="placar">Apontados ${apont} de ${eqs.length} · faltam ${eqs.length - apont}<small>${eqs.length} equipamento(s) ativo(s) na FROTA em ${br(E.data)}</small></div>
      <div class="barra"><div style="width:${eqs.length ? Math.round(apont / eqs.length * 100) : 0}%"></div></div>
      ${pendRep ? `<button class="bt grande" id="btTodos">↺ Repetir ontem para todos os não apontados (${pendRep})</button>` : ''}
    </div>
    ${faixaHtml()}
    <div class="card">
      <input type="search" id="inBusca" placeholder="Procurar (ID, máquina, placa, operador…)" value="${esc(F.busca)}">
      <div class="filtros" style="margin-top:6px">
        <select id="selEnc"><option value="">Encarregado: todos</option>${encs.map(x => `<option ${x === F.enc ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <select id="selFr"><option value="">Frente: todas</option>${frs.map(x => `<option ${x === F.fr ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      </div>
      <div class="filtros" style="margin-top:6px"><select id="selOrd">
        ${[['frente', 'Ordem: por frente'], ['enc', 'Ordem: por encarregado'], ['id', 'Ordem: por ID']].map(([v, t]) => `<option value="${v}" ${E.ordem === v ? 'selected' : ''}>${t}</option>`).join('')}
      </select></div>
    </div>
    <div id="lista">${lista.map(e => cartao(e, st.get(e.id))).join('') || '<div class="card vazio">Nenhum equipamento com esse filtro.</div>'}</div>
    <div class="versao">v${VERSAO} – ${DATA_VERSAO}${d.lido_em ? ' · planilha lida às ' + new Date(d.lido_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''}</div>`;
  $('#inData').onchange = trocarDia;
  $('#btLer').onclick = () => buscarDados(true);
  const bt = $('#btTodos'); if (bt) bt.onclick = () => ir('todos');
  $('#inBusca').oninput = ev => { E.filtro.busca = ev.target.value; const p = ev.target.selectionStart; telaHoje(); const i = $('#inBusca'); i.focus(); i.setSelectionRange(p, p); };
  $('#selEnc').onchange = ev => { E.filtro.enc = ev.target.value; telaHoje(); };
  $('#selFr').onchange = ev => { E.filtro.fr = ev.target.value; telaHoje(); };
  $('#selOrd').onchange = ev => { E.ordem = ev.target.value; BD.gravar('cfg', E.ordem, 'ordem'); telaHoje(); };
  document.querySelectorAll('[data-abrir]').forEach(el => el.onclick = () => abrir(el.dataset.abrir));
  document.querySelectorAll('[data-rep]').forEach(el => el.onclick = ev => { ev.stopPropagation(); repetirOntem([el.dataset.rep]); });
}
function cartao(e, [cls, txt]) {
  const u = e.ultimo, h = e.hoje && e.hoje.apontada ? e.hoje : null;
  const onde = h ? `Hoje: ${esc(h.encarregado || '—')} · ${esc(h.frente || h.observacao || '—')}`
    : u ? `Último (${br(u.data)}): ${esc(u.encarregado || '—')} · ${esc(u.frente || u.observacao || '—')}` : 'Sem apontamento anterior';
  return `<div class="eq ${cls}" data-abrir="${esc(e.id)}"><div class="corpo">
      <div class="t">${esc(e.id)} · ${esc(e.maquina)}</div>
      <div class="s">${esc(e.empresa)} · ${esc(e.modelo || '—')} · placa ${esc(e.placa || '—')} · op. ${esc(e.operador || '—')}</div>
      <div class="s">${onde}</div><div class="s"><b>${esc(txt)}</b></div></div>
    <div class="acoes">${!cls && podeRepetir(e) ? `<button class="bt peq" data-rep="${esc(e.id)}">↺ Repetir ontem</button>` : ''}</div></div>`;
}
async function trocarDia(ev) {
  const v = ev.target.value || hojeISO();
  if (v > hojeISO()) { aviso('Data futura: não pode apontar.', 3000); ev.target.value = E.data; return; }
  E.data = v; E.dados = (await BD.ler('dados', v)) || null; desenhar(); buscarDados();
}

/* ------------------------------------------------------------------ Repetir ontem */
function registroRepetir(e) {
  const u = e.ultimo;
  return { rid: uid(), data: E.data, id: e.id, situacao: 'TRABALHOU', encarregado: u.encarregado, frente: u.frente,
    inicio: JORNADA.inicio, termino: JORNADA.termino, almoco: JORNADA.almoco, parada_inicio: '', parada_termino: '', motivo: '',
    observacao: '', horimetro: '', operador1: opPadrao(e), horas_op1: horas(JORNADA.inicio, JORNADA.termino, JORNADA.almoco), operador2: '', horas_op2: '',
    versao_app: VERSAO, substituir: false, uso: { segundos: 1, mudados: 0, repetir: true, avisos: '' } };
}
async function repetirOntem(ids) {
  const d = E.dados; if (!d) return;
  const alvo = ids.map(id => d.equipamentos.find(e => e.id === id)).filter(e => e && podeRepetir(e) && !estadoEq(e)[0]);
  const bloqueio = diagnosticoData();
  if (bloqueio) { aviso(bloqueio, 4000); return; }
  if (diasEntre(E.data, hojeISO()) > DIAS_ATRAS_AVISO) { aviso(`Mais de ${DIAS_ATRAS_AVISO} dias para trás: abra o cartão e escreva o motivo na observação.`, 5000); return; }
  const regs = alvo.map(registroRepetir);
  for (const r of regs) { E.fila.push(r); await BD.gravar('fila', r, r.rid); }
  mostrarDesfazer(regs, `${regs.length} apontamento(s) repetido(s)`);
  ir('hoje'); agendarEnvio();
}
function telaRepetirTodos() {
  $('#titulo').textContent = 'Repetir ontem – todos'; $('#subtitulo').textContent = br(E.data);
  const alvo = (E.dados?.equipamentos || []).filter(e => !estadoEq(e)[0] && podeRepetir(e));
  $('#tela').innerHTML = `<div class="card"><p>Vai gravar <b>${alvo.length}</b> equipamento(s) como <b>TRABALHOU</b>, ${JORNADA.inicio}–${JORNADA.termino}
      (almoço ${JORNADA.almoco} min), no mesmo encarregado e frente do último apontamento:</p>
    <ul class="lista-enc">${alvo.map(e => `<li><div class="nome">${esc(e.id)} · ${esc(e.maquina)}<div class="info">${esc(e.ultimo.encarregado)} · ${esc(e.ultimo.frente)}</div></div></li>`).join('')}</ul>
    <button class="bt prim grande" id="btConf" style="margin-top:10px">Confirmar e gravar os ${alvo.length}</button>
    <button class="bt grande" id="btCanc" style="margin-top:8px">Cancelar</button></div>`;
  $('#btConf').onclick = () => repetirOntem(alvo.map(e => e.id));
  $('#btCanc').onclick = () => ir('hoje');
}
function mostrarDesfazer(regs, texto) {
  const v = document.querySelector('.desfazer'); if (v) v.remove();
  const el = document.createElement('div'); el.className = 'desfazer';
  el.innerHTML = `<span>${esc(texto)}</span><button>Desfazer</button>`;
  document.body.appendChild(el);
  const t = setTimeout(() => el.remove(), ESPERA_ENVIO);
  el.querySelector('button').onclick = async () => {
    clearTimeout(t); el.remove();
    for (const r of regs) { if (E.fila.some(x => x.rid === r.rid)) { E.fila = E.fila.filter(x => x.rid !== r.rid); await BD.apagar('fila', r.rid); } }
    aviso('Desfeito', 1500); if (E.tela === 'hoje') desenhar();
  };
}

/* ------------------------------------------------------------------ apontamento de um equipamento */
function abrir(id) {
  const e = E.dados.equipamentos.find(x => x.id === id); if (!e) return;
  const naFila = E.fila.find(r => r.data === E.data && r.id === id);
  const h = e.hoje && e.hoje.apontada ? e.hoje : null, u = e.ultimo;
  let r;
  if (naFila) r = { ...naFila };
  else if (h) r = { rid: uid(), data: E.data, id, situacao: h.situacao || (h.frente ? 'TRABALHOU' : 'AUSENTE'), encarregado: h.encarregado, frente: h.frente,
    inicio: h.inicio || JORNADA.inicio, termino: h.termino || JORNADA.termino, almoco: h.almoco === '' || h.almoco == null ? JORNADA.almoco : h.almoco,
    parada_inicio: h.parada_inicio || '', parada_termino: h.parada_termino || '', motivo: h.motivo || '', observacao: h.situacao ? limparObs(h.observacao, h.motivo) : h.observacao,
    horimetro: h.horimetro === '' || h.horimetro == null ? '' : h.horimetro, substituir: true, foto_antiga: h.foto || '',
    operador1: h.operador1 || opPadrao(e), horas_op1: h.horas_op1 ?? '', operador2: h.operador2 || '', horas_op2: h.horas_op2 ?? '' };
  else r = { rid: uid(), data: E.data, id, situacao: 'TRABALHOU', encarregado: u?.encarregado || '', frente: u?.frente || '',
    inicio: JORNADA.inicio, termino: JORNADA.termino, almoco: JORNADA.almoco, parada_inicio: '', parada_termino: '', motivo: '', observacao: '',
    horimetro: '', substituir: false, operador1: opPadrao(e), horas_op1: '', operador2: '', horas_op2: '' };
  r.versao_app = VERSAO; delete r.erro; delete r.tentar;
  E.ap = { r, eq: e, inicio: Date.now(), base: JSON.stringify(r), mudou: false, foto: naFila?.foto || null, confirmouAvisos: false,
    jaApontado: !!h && !naFila, conflito: !!naFila?.conflito };
  ir('apontar');
}
/* a OBSERVAÇÕES da planilha tem o prefixo que o próprio app põe (AUSENTE – …): na edição mostra só o texto livre */
function limparObs(t, motivo) {
  let s = String(t || '').trim();
  for (const p of ['AUSENTE', 'QUEBRADO / MANUTENÇÃO', 'SEM ATIVIDADE']) { if (s === p) return ''; if (s.startsWith(p + ' – ')) { s = s.slice(p.length + 3); break; } }
  if (motivo && s === motivo) return '';
  if (motivo && s.startsWith(motivo + ' – ')) s = s.slice(motivo.length + 3);
  return s.trim();
}

function telaApontar() {
  const { r, eq } = E.ap, u = eq.ultimo, d = E.dados;
  $('#titulo').textContent = eq.id + ' · ' + eq.maquina; $('#subtitulo').textContent = br(r.data) + ' · ' + (E.usuario?.nome || '');
  const trab = r.situacao === 'TRABALHOU' || r.situacao === 'TRABALHOU COM PARADA';
  const temPar = r.situacao === 'TRABALHOU COM PARADA' || r.situacao === 'PARADO';
  const precisaLocal = r.situacao !== 'AUSENTE' && !(r.situacao === 'PARADO' && r.motivo === MOTIVO_QUEBRA);
  const hp = r.situacao === 'TRABALHOU COM PARADA' ? horas(r.parada_inicio, r.parada_termino, 0) : 0, h = trab ? Math.max(horas(r.inicio, r.termino, r.almoco) - hp, 0) : 0;
  const fotoTxt = E.ap.foto ? `<img class="foto-prev" src="data:image/jpeg;base64,${E.ap.foto.b64}" alt="foto"><button class="bt peq" id="btTirarFoto2">Tirar outra</button>`
    : r.foto_antiga ? `<p class="mini">Já tem foto na planilha. <a href="#" id="btTirarFoto2">Trocar a foto</a></p>` : '';
  if (trab && temDoisOp(r)) {   // mudou horário/almoço/parada: o 1º operador fica com o que sobra
    const h2 = +String(r.horas_op2).replace(',', '.') || 0, h1 = +String(r.horas_op1).replace(',', '.') || 0;
    if (h2 > 0 && h - h2 > 0 && Math.abs(h1 + h2 - h) > 0.02) r.horas_op1 = Math.round((h - h2) * 100) / 100;
  }
  const motivoHtml = temPar ? `<div class="card"><h3>${r.situacao === 'PARADO' ? '2' : '4'}. Motivo da parada</h3>
      <div class="chips">${d.motivos.map(m => `<button data-mot="${esc(m)}" class="${r.motivo === m || (m === 'OUTRO' && r.motivo && !d.motivos.includes(r.motivo)) ? 'on' : ''}">${esc(m)}</button>`).join('')}</div>
      ${r.motivo === 'OUTRO' || (r.motivo && !d.motivos.includes(r.motivo)) ? `<input type="text" id="inMotOutro" maxlength="100" placeholder="Escreva o motivo" value="${esc(r.motivo === 'OUTRO' ? '' : r.motivo)}">` : ''}
      ${r.situacao === 'TRABALHOU COM PARADA' ? `<div class="linha" style="margin-top:6px"><div><label class="campo">Parada – início</label><input type="time" id="inPI" value="${esc(r.parada_inicio)}"></div>
        <div><label class="campo">Parada – término</label><input type="time" id="inPF" value="${esc(r.parada_termino)}"></div></div>
        <div class="horas">Parado: ${fmtH(hp)}</div>` : `<p class="mini">Parado o dia todo (${JORNADA.inicio}–${JORNADA.termino}).</p>`}</div>` : '';
  $('#tela').innerHTML = `
    ${E.ap.conflito || E.fila.find(x => x.rid === r.rid && x.erro) ? `<div class="alerta BLOQUEIA">${esc(E.fila.find(x => x.rid === r.rid)?.erro || '')}</div>` : ''}
    ${E.ap.jaApontado ? `<div class="alerta ATENCAO">Já apontado${eq.hoje.apontador ? ' por ' + esc(eq.hoje.apontador) : ''}. Ao gravar, substitui.</div>` : ''}
    <div class="card"><div class="s">${esc(eq.empresa)} · ${esc(eq.modelo || '—')} · placa ${esc(eq.placa || '—')} · operador ${esc(eq.operador || '—')}</div>
      <div class="mini">${u ? `Último (${br(u.data)}): ${esc(u.encarregado || '—')} · ${esc(u.frente || u.observacao || '—')}` : 'Sem apontamento anterior'}</div></div>
    <div class="card"><h3>1. Situação do dia</h3>
      <div class="sit">${SIT.map(([v, t]) => `<button data-sit="${v}" class="${r.situacao === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>
    ${r.situacao === 'PARADO' ? motivoHtml : ''}
    ${precisaLocal ? `<div class="card"><h3>${r.situacao === 'PARADO' ? '3. Onde está (opcional)' : '2. Encarregado e frente'}</h3>
      ${seletor('enc', 'Encarregado', r.encarregado, eq.top_enc || [], d.listas.encarregados)}
      ${seletor('fr', 'Frente de serviço', r.frente, eq.top_frente || [], d.listas.frentes)}</div>` : ''}
    ${trab ? `<div class="card"><h3>3. Tempo trabalhado</h3>
      <div class="chips"><button id="btJorn">Jornada normal (${JORNADA.inicio}–${JORNADA.termino})</button><button id="btMeio">Meio período (${MEIO.inicio}–${MEIO.termino})</button></div>
      <div class="linha"><div><label class="campo">Início</label><input type="time" id="inIni" value="${esc(r.inicio)}"></div>
        <div><label class="campo">Término</label><input type="time" id="inFim" value="${esc(r.termino)}"></div>
        <div><label class="campo">Almoço (min)</label><input type="number" id="inAlm" min="0" max="180" step="5" value="${esc(r.almoco)}"></div></div>
      <div class="horas">Trabalhado: ${fmtH(h)}${hp ? ` <span class="mini">(já descontada a parada de ${fmtH(hp)})</span>` : ''}</div></div>` : ''}
    ${trab ? operadoresHtml(r, eq, h) : ''}
    ${r.situacao === 'TRABALHOU COM PARADA' ? motivoHtml : ''}
    <div class="card"><h3>Foto <span class="mini">(opcional – as fotos oficiais seguem no outro app)</span></h3>
      ${fotoTxt || '<button class="bt grande" id="btTirarFoto">📷 Tirar foto</button>'}</div>
    <div class="card"><h3>Horímetro / km <span class="mini">(opcional)</span></h3>
      <input type="number" id="inHor" inputmode="decimal" step="0.1" value="${esc(r.horimetro)}"></div>
    <div class="card"><h3>Observação</h3><textarea id="inObs" maxlength="300" placeholder="texto livre">${esc(r.observacao)}</textarea></div>
    <div id="diag"></div>
    <button class="bt prim grande" id="btGravar">Gravar</button>
    <div class="versao">v${VERSAO}</div>`;
  const muda = () => { E.ap.mudou = JSON.stringify(r) !== E.ap.base; E.ap.confirmouAvisos = false; };
  document.querySelectorAll('[data-sit]').forEach(b => b.onclick = () => { r.situacao = b.dataset.sit; if (r.situacao !== 'TRABALHOU COM PARADA' && r.situacao !== 'PARADO') r.motivo = '';
    if (r.situacao === 'TRABALHOU COM PARADA' && !r.parada_inicio) { r.parada_inicio = ''; r.parada_termino = ''; } muda(); telaApontar(); });
  document.querySelectorAll('[data-mot]').forEach(b => b.onclick = () => { r.motivo = b.dataset.mot; muda(); telaApontar(); });
  const liga = (id, campo, re) => { const el = $('#' + id); if (el) el.onchange = () => { r[campo] = el.value; muda(); if (re) telaApontar(); }; };
  liga('inPI', 'parada_inicio', true); liga('inPF', 'parada_termino', true); liga('inIni', 'inicio', true); liga('inFim', 'termino', true); liga('inAlm', 'almoco', true);
  liga('inHor', 'horimetro'); liga('inObs', 'observacao');
  const mo = $('#inMotOutro'); if (mo) mo.onchange = () => { r.motivo = mo.value.trim().toUpperCase() || 'OUTRO'; muda(); };
  const j = $('#btJorn'); if (j) j.onclick = () => { Object.assign(r, { inicio: JORNADA.inicio, termino: JORNADA.termino, almoco: JORNADA.almoco }); muda(); telaApontar(); };
  const m = $('#btMeio'); if (m) m.onclick = () => { Object.assign(r, { inicio: MEIO.inicio, termino: MEIO.termino, almoco: MEIO.almoco }); muda(); telaApontar(); };
  ['btTirarFoto', 'btTirarFoto2'].forEach(id => { const b = $('#' + id); if (b) b.onclick = ev => { ev.preventDefault(); $('#arqFoto').click(); }; });
  ligarSeletor('enc', v => { r.encarregado = v; muda(); });
  ligarSeletor('fr', v => { r.frente = v; muda(); });
  ligarSeletor('op', v => { r.operador1 = String(v).toUpperCase(); muda(); });
  ligarSeletor('op2', v => { r.operador2 = String(v).toUpperCase(); muda(); });
  const b2 = $('#btOp2'); if (b2) b2.onclick = () => { r.operador2 = ''; r.horas_op2 = ''; r.horas_op1 = ''; E.ap.doisOp = true; muda(); telaApontar(); };
  const b1 = $('#btOp1'); if (b1) b1.onclick = () => { r.operador2 = ''; r.horas_op2 = ''; r.horas_op1 = ''; E.ap.doisOp = false; muda(); telaApontar(); };
  const ih1 = $('#inH1'), ih2 = $('#inH2'), tot = horasDoDia(r);
  if (ih2) ih2.onchange = () => { r.horas_op2 = ih2.value; const v = +String(ih2.value).replace(',', '.'); if (v > 0 && v < tot) r.horas_op1 = Math.round((tot - v) * 100) / 100; muda(); telaApontar(); };
  if (ih1) ih1.onchange = () => { r.horas_op1 = ih1.value; const v = +String(ih1.value).replace(',', '.'); if (v > 0 && v < tot) r.horas_op2 = Math.round((tot - v) * 100) / 100; muda(); telaApontar(); };
  $('#btGravar').onclick = gravar;
}

/* horas por operador: 1 operador = todas as horas do dia; 2 operadores = divide (a soma tem de bater) */
const horasDoDia = r => { const hp = r.situacao === 'TRABALHOU COM PARADA' ? horas(r.parada_inicio, r.parada_termino, 0) : 0; return Math.max(horas(r.inicio, r.termino, r.almoco) - hp, 0); };
const temDoisOp = r => !!(E.ap && E.ap.doisOp) || !!r.operador2;
function operadoresHtml(r, eq, h) {
  const top = [...new Set([eq.operador, eq.ultimo?.operador1, eq.ultimo?.operador2].filter(Boolean))];
  const lista = [...new Set([...(E.dados.listas.operadores || []), ...top])];
  if (!temDoisOp(r)) return `<div class="card"><h3>Operador</h3>
      ${seletor('op', 'Quem operou', r.operador1, top, lista)}
      <div class="mini">Fica com as ${fmtH(h)} do dia.</div>
      <button class="bt" id="btOp2" style="margin-top:8px">+ 2º operador (dividir as horas)</button></div>`;
  const h1 = +String(r.horas_op1).replace(',', '.') || 0, h2 = +String(r.horas_op2).replace(',', '.') || 0, soma = h1 + h2;
  return `<div class="card"><h3>Operadores (2)</h3>
      ${seletor('op', '1º operador', r.operador1, top, lista)}
      <label class="campo" for="inH1">Horas do 1º</label><input type="number" id="inH1" inputmode="decimal" step="0.1" min="0" value="${esc(r.horas_op1)}">
      ${seletor('op2', '2º operador', r.operador2, top.filter(x => x !== r.operador1), lista)}
      <label class="campo" for="inH2">Horas do 2º</label><input type="number" id="inH2" inputmode="decimal" step="0.1" min="0" value="${esc(r.horas_op2)}">
      <div class="horas" style="color:${Math.abs(soma - h) > 0.02 ? 'var(--verm)' : 'var(--verde)'}">Soma: ${fmtH(soma)} de ${fmtH(h)}</div>
      <button class="bt peq" id="btOp1">Voltar para 1 operador</button></div>`;
}

/* lista própria com busca (o <datalist> não abre no Android) – os 5 mais usados por este equipamento aparecem primeiro */
function seletor(k, rot, valor, top, todos) {
  return `<label class="campo">${rot}</label>
    <div class="chips">${top.filter(x => todos.includes(x)).map(x => `<button data-top-${k}="${esc(x)}" class="${x === valor ? 'on' : ''}">${esc(x)}</button>`).join('')}</div>
    <input type="text" id="in-${k}" value="${esc(valor)}" placeholder="toque para escolher ou digite 3 letras" autocomplete="off">
    <ul class="busca-res" id="res-${k}" hidden></ul>`;
}
function ligarSeletor(k, definir) {
  const inp = $('#in-' + k); if (!inp) return;
  const todos = k === 'enc' ? E.dados.listas.encarregados : k === 'fr' ? E.dados.listas.frentes : (E.dados.listas.operadores || []);
  const ul = $('#res-' + k);
  const mostra = () => { const b = norm(inp.value); const l = todos.filter(x => !b || norm(x).includes(b)).slice(0, 60);
    ul.innerHTML = l.map(x => `<li data-v="${esc(x)}">${esc(x)}</li>`).join('') || '<li class="muted">Nada com esse nome na LISTAS.</li>'; ul.hidden = false;
    ul.querySelectorAll('li[data-v]').forEach(li => li.onpointerdown = ev => { ev.preventDefault(); inp.value = li.dataset.v; ul.hidden = true; definir(li.dataset.v); telaApontar(); }); };
  inp.onfocus = mostra; inp.oninput = mostra;
  inp.onblur = () => setTimeout(() => { ul.hidden = true; const ex = todos.find(x => norm(x) === norm(inp.value)); definir(ex || (inp.value ? inp.value : '')); }, 150);
  document.querySelectorAll(`[data-top-${k}]`).forEach(b => b.onclick = () => { definir(b.getAttribute(`data-top-${k}`)); telaApontar(); });
}

/* foto: reduz no celular (até ~300 KB) e carimba data, hora e ID na imagem */
$('#arqFoto').onchange = async ev => {
  const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
  if (!f || !E.ap) return;
  try {
    const img = await new Promise((ok, falha) => { const i = new Image(); i.onload = () => ok(i); i.onerror = falha; i.src = URL.createObjectURL(f); });
    let lado = 1280, q = 0.7, b64 = '';
    const agora = new Date(), hora = agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    for (let t = 0; t < 6; t++) {
      const esc_ = Math.min(1, lado / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * esc_); c.height = Math.round(img.height * esc_);
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
      const txt = `${E.ap.eq.id} · ${br(E.ap.r.data)} ${hora} · ${E.usuario.nome}`;
      const fs = Math.max(14, Math.round(c.width / 32)); g.font = `bold ${fs}px sans-serif`;
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, c.height - fs * 1.8, c.width, fs * 1.8);
      g.fillStyle = '#fff'; g.fillText(txt, fs * 0.5, c.height - fs * 0.55);
      b64 = c.toDataURL('image/jpeg', q).split(',')[1];
      if (b64.length * 0.75 <= 300 * 1024) break;
      lado = Math.round(lado * 0.8); q = Math.max(0.45, q - 0.08);
    }
    URL.revokeObjectURL(img.src);
    E.ap.foto = { b64, hora: hora.replace(':', '') }; E.ap.mudou = true; E.ap.confirmouAvisos = false; telaApontar();
  } catch (e) { aviso('Não consegui ler a foto. Tente de novo.', 3000); }
};

/* diagnóstico na hora de gravar: ⛔ bloqueia · ⚠ avisa (pede um segundo toque) */
function diagnosticoData() { if (E.data > hojeISO()) return 'Data futura: não pode apontar.'; return ''; }
function diagnostico(r, ap) {
  const B = [], A = [];
  const d = E.dados, L = d.listas, eq = ap.eq;
  const trab = r.situacao.startsWith('TRABALHOU'), temPar = r.situacao === 'TRABALHOU COM PARADA' || r.situacao === 'PARADO';
  const dt = diagnosticoData(); if (dt) B.push(dt);
  if (diasEntre(r.data, hojeISO()) > DIAS_ATRAS_AVISO) { if (!String(r.observacao || '').trim()) B.push(`Data com mais de ${DIAS_ATRAS_AVISO} dias para trás: escreva o motivo na observação.`); else A.push(`Data com mais de ${DIAS_ATRAS_AVISO} dias para trás.`); }
  if (trab && (!r.encarregado || !r.frente)) B.push('Escolha o encarregado e a frente.');
  if (r.encarregado && !L.encarregados.includes(r.encarregado)) B.push('Encarregado fora da LISTAS: escolha da lista.');
  if (r.frente && !L.frentes.includes(r.frente)) B.push('Frente fora da LISTAS: escolha da lista.');
  if (!L.apontadores.includes(E.usuario.nome)) B.push(`O seu nome (${E.usuario.nome}) não está na LISTAS de APONTADORES: avise o administrador.`);
  const hp = r.situacao === 'TRABALHOU COM PARADA' ? horas(r.parada_inicio, r.parada_termino, 0) : 0, h = trab ? Math.max(horas(r.inicio, r.termino, r.almoco) - hp, 0) : 0;
  if (trab) {
    if (!r.inicio || !r.termino) B.push('Preencha início e término.');
    else if (min(r.inicio) === min(r.termino)) B.push('Início e término iguais.');
    else if (min(r.termino) < min(r.inicio)) A.push(`Turno da noite: termina no dia seguinte às ${r.termino}.`);
    if (!(h > 0)) B.push(hp ? 'A parada ocupa o dia todo: use “Parado o dia todo”.' : 'TRABALHOU com 0 h: confira os horários e o almoço.');
  }
  if (temPar && !r.motivo) B.push('Escolha o motivo da parada.');
  if (trab) {
    const opsL = L.operadores || [];
    if (!r.operador1) B.push('Escolha o operador.');
    else if (opsL.length && !opsL.includes(r.operador1)) A.push(`Operador novo (não está na FROTA nem em apontamentos): ${r.operador1}.`);
    if (temDoisOp(r)) {
      const h1 = +String(r.horas_op1).replace(',', '.') || 0, h2 = +String(r.horas_op2).replace(',', '.') || 0;
      if (!r.operador2) B.push('Escolha o 2º operador ou toque em “Voltar para 1 operador”.');
      else if (norm(r.operador2) === norm(r.operador1)) B.push('Os dois operadores são o mesmo.');
      else if (opsL.length && !opsL.includes(r.operador2)) A.push(`Operador novo (não está na FROTA nem em apontamentos): ${r.operador2}.`);
      if (!(h1 > 0) || !(h2 > 0)) B.push('Preencha as horas de cada operador.');
      else if (Math.abs(h1 + h2 - h) > 0.02) B.push(`A soma das horas dos operadores (${fmtH(h1 + h2)}) tem de dar as horas trabalhadas (${fmtH(h)}).`);
    }
  }
  if (r.motivo === 'OUTRO') B.push('Escreva o motivo (OUTRO).');
  if (r.situacao === 'TRABALHOU COM PARADA') {
    if (!r.parada_inicio || !r.parada_termino) B.push('Preencha início e término da parada.');
    else if (min(r.parada_inicio) === min(r.parada_termino)) B.push('Parada com início e término iguais.');
    if (min(r.inicio) < min(r.termino) && min(r.parada_inicio) < min(r.parada_termino) && (min(r.parada_inicio) < min(r.inicio) || min(r.parada_termino) > min(r.termino)))
      A.push(`A parada (${r.parada_inicio}–${r.parada_termino}) fica fora do horário de trabalho (${r.inicio}–${r.termino}).`);
  }
  if (h > HORAS_AVISO) A.push(`Mais de ${HORAS_AVISO} h trabalhadas (${fmtH(h)}).`);
  const hAnt = eq.ultimo && eq.ultimo.horimetro !== '' && eq.ultimo.horimetro != null ? +eq.ultimo.horimetro : null;
  if (r.horimetro !== '' && r.horimetro != null && hAnt != null && +r.horimetro < hAnt) A.push(`Horímetro/km menor que o último (${hAnt}).`);
  return { B, A };
}

async function gravar() {
  const ap = E.ap, r = ap.r;
  const { B, A } = diagnostico(r, ap);
  const box = $('#diag');
  if (B.length || (A.length && !ap.confirmouAvisos)) {
    box.innerHTML = B.map(m => `<div class="alerta BLOQUEIA">⛔ ${esc(m)}</div>`).join('') + A.map(m => `<div class="alerta ATENCAO">⚠ ${esc(m)}</div>`).join('')
      + (!B.length ? '<p class="mini">Confira os avisos. Se estiver certo, toque em Gravar de novo.</p>' : '');
    ap.confirmouAvisos = !B.length; ap.erros = (ap.erros || 0) + B.length;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' }); return;
  }
  if (ap.jaApontado && !ap.confirmouSubst && !confirm(`Este equipamento já está apontado${ap.eq.hoje.apontador ? ' por ' + ap.eq.hoje.apontador : ''}. Substituir?`)) return;
  const base = JSON.parse(ap.base);
  const mudados = ['situacao', 'encarregado', 'frente', 'inicio', 'termino', 'almoco', 'parada_inicio', 'parada_termino', 'motivo', 'observacao', 'horimetro', 'operador1', 'operador2', 'horas_op2'].filter(k => String(base[k] ?? '') !== String(r[k] ?? '')).length + (ap.foto ? 1 : 0);
  const reg = { ...r, substituir: !!(r.substituir || ap.jaApontado || ap.conflito), manter_foto: !ap.foto && !!r.foto_antiga,
    foto: ap.foto || undefined, uso: { segundos: Math.round((Date.now() - ap.inicio) / 1000), mudados, repetir: false, avisos: A.join(' | ').slice(0, 200) } };
  delete reg.foto_antiga; delete reg.erro; delete reg.conflito; delete reg.tentar;
  if (reg.situacao !== 'TRABALHOU COM PARADA') { reg.parada_inicio = ''; reg.parada_termino = ''; }
  if (reg.situacao === 'PARADO') { reg.parada_inicio = JORNADA.inicio; reg.parada_termino = JORNADA.termino; }
  if (!reg.situacao.startsWith('TRABALHOU')) { reg.operador1 = ''; reg.horas_op1 = ''; reg.operador2 = ''; reg.horas_op2 = ''; }
  else if (!temDoisOp(reg)) { reg.operador2 = ''; reg.horas_op2 = ''; reg.horas_op1 = Math.round(horasDoDia(reg) * 100) / 100; }
  reg.operador1 = String(reg.operador1 || '').toUpperCase().trim(); reg.operador2 = String(reg.operador2 || '').toUpperCase().trim();
  E.fila = E.fila.filter(x => !(x.data === reg.data && x.id === reg.id));
  for (const x of await BD.todos('fila')) if (x.data === reg.data && x.id === reg.id) await BD.apagar('fila', x.rid);
  E.fila.push(reg); await BD.gravar('fila', reg, reg.rid);
  E.ap = null;
  mostrarDesfazer([reg], `${reg.id} gravado`);
  agendarEnvio();
  const prox = proximoPendente(reg.id);
  if (prox) { abrir(prox); aviso(`Gravado. Próximo: ${prox}`, 2000); } else { ir('hoje'); aviso('Gravado. Não falta nenhum!', 2500); }
}
function proximoPendente(atual) {
  const l = (E.dados?.equipamentos || []).filter(e => !estadoEq(e)[0] && e.id !== atual);
  const ondeF = e => (e.hoje?.frente) || e.ultimo?.frente || '';
  l.sort((a, b) => (E.ordem === 'id' ? 0 : ondeF(a).localeCompare(ondeF(b))) || a.id.localeCompare(b.id, 'pt', { numeric: true }));
  return l[0]?.id || '';
}

/* ------------------------------------------------------------------ configurações */
function telaConfig() {
  $('#titulo').textContent = 'Configurações'; $('#subtitulo').textContent = '';
  $('#tela').innerHTML = `<div class="card"><p><b>${esc(E.usuario.nome)}</b><br><span class="mini">${esc(E.usuario.email)} · ${esc(E.usuario.perfil)}</span></p>
      <p class="mini">Aparelho: ${esc(E.aparelho)} · fila: ${E.fila.length}</p>
      <button class="bt grande" id="btEnviar">☁ Enviar a fila agora</button>
      <button class="bt grande" id="btSair" style="margin-top:8px">Sair (trocar de conta)</button></div>
    <div class="versao">v${VERSAO} – ${DATA_VERSAO}</div>`;
  $('#btEnviar').onclick = () => { E.fila.forEach(r => { if (r.erro) r.tentar = true; }); enviarFila(); aviso('Enviando…', 1500); };
  $('#btSair').onclick = async () => {
    if (E.fila.length && !confirm(`Ainda há ${E.fila.length} apontamento(s) na fila. Eles continuam guardados e sobem quando alguém entrar de novo. Sair?`)) return;
    E.usuario = null; await BD.apagar('cfg', 'usuario'); try { google.accounts.id.disableAutoSelect(); } catch (e) { /* sem GSI */ } ir('login');
  };
}

/* ------------------------------------------------------------------ início */
(async function iniciar() {
  try {
    E.aparelho = (await BD.ler('cfg', 'aparelho')) || ('CEL-' + Math.random().toString(36).slice(2, 8).toUpperCase());
    await BD.gravar('cfg', E.aparelho, 'aparelho');
    E.ordem = (await BD.ler('cfg', 'ordem')) || 'frente';
    E.usuario = (await BD.ler('cfg', 'usuario')) || null;
    E.fila = (await BD.todos('fila')) || [];
    E.dados = (await BD.ler('dados', E.data)) || null;
  } catch (e) { aviso('Este navegador não guarda dados: use o Chrome.', 6000); }
  E.tela = sessaoLocalValida() ? 'hoje' : 'login';
  desenhar();
  if (sessao()) { buscarDados(); enviarFila(); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* sem cache offline */ });
})();
window.addEventListener('online', () => enviarFila());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') enviarFila(); });
setInterval(() => { if (document.visibilityState === 'visible') enviarFila(); }, 120000);
