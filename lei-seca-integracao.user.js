// ==UserScript==
// @name Lei Seca - Integração
// @namespace lei-seca-integracao
// @version 2.4
// @match https://leiseca.rrferraz-server.com.br/*
// @match https://gemini.google.com/*
// @run-at document-idle
// @grant GM_setValue
// @grant GM_getValue
// @grant GM_addValueChangeListener
// @grant GM_xmlhttpRequest
// @connect api.v2.leismunicipais.com.br
// @require https://cdn.jsdelivr.net/npm/he@1.2.0/he.js
// ==/UserScript==
(function () {
    'use strict';

    console.log('[LEI SECA] Script iniciado:', location.href);
const SITE=location.hostname==='leiseca.rrferraz-server.com.br';
const GLIC = location.hostname === 'gemini.google.com'
    && /^\/glic(?:\/|$)/.test(location.pathname);

const INSTANCIA = crypto.randomUUID();

if (!SITE && !GLIC) {
    console.log('[LEI SECA] Gemini convencional desativado neste teste.');
    return;
}

console.log('[LEI SECA] Ambiente:', SITE ? 'site' : 'glic');
const NS='lei-seca-ponte-v1', PEDIDO='integracao_v1_pedido', RESPOSTA='integracao_v1_resposta', STATUS='integracao_v1_status', CANCELAMENTO='integracao_v1_cancelamento', HEARTBEAT='integracao_v2_gemini_heartbeat', ACK='integracao_v2_pedido_ack';
const TIMEOUT=15*60*1000, INTERVALO=1000, ESTABILIDADE=3000;
let pedidoAtual=null, monitor=null, respostasAnteriores=new Set(), ultimoTexto='', ultimaAlteracao=0, elementoResposta=null, iniciouGeracao=false, ultimoStatus='';

const visualizar={textContent:''};

// CONFIGURACAO V1.6
const DEBUG = true;
const SCROLL_AUTOMATICO = true;
const INTERVALO_DEBUG = 5000;
const INTERVALO_SCROLL = 5000;

let debugInicio = 0;
let debugUltimo = 0;
let debugUltimoScroll = 0;
let debugEstado = '';
let debugEnvio = 0;
let debugGeracao = 0;
let debugTicks = 0;
let debugUltimoTick = 0;

function debug(etapa, dados = {}) {
    if (!DEBUG) return;

    console.log(
        '[LEI SECA][DEBUG][' + etapa + ']',
        {
            horario: new Date().toISOString(),
            requestId: pedidoAtual?.id || null,
            decorridoMs: debugInicio
                ? Date.now() - debugInicio
                : null,
            visibilidade: document.visibilityState,
            foco: document.hasFocus(),
            ...dados
        }
    );
}

function debugReiniciar() {
    debugInicio = Date.now();
    debugUltimo = 0;
    debugUltimoScroll = 0;
    debugEstado = '';
    debugEnvio = 0;
    debugGeracao = 0;
    debugTicks = 0;
    debugUltimoTick = Date.now();
}

function debugTransicao(etapa, dados = {}) {
    if (debugEstado === etapa) return;
    debugEstado = etapa;
    debug(etapa, dados);
}

function rolarParaResposta() {
    if (!SCROLL_AUTOMATICO || SITE || !pedidoAtual) return;
    if (document.visibilityState !== 'visible') return;

    const agora = Date.now();

    if (agora - debugUltimoScroll < INTERVALO_SCROLL) {
        return;
    }

    debugUltimoScroll = agora;

    // Prioriza o botao nativo de rolagem do Gemini.
    const icones = document.querySelectorAll(
        'mat-icon[fonticon="arrow_downward"]'
    );

    for (const icone of icones) {
        const botao = icone.closest('button');

        if (!botao) continue;
        if (botao.disabled) continue;
        if (botao.getAttribute('aria-disabled') === 'true') continue;
        if (!botao.getClientRects().length) continue;

        const label = [
            botao.getAttribute('aria-label'),
            botao.getAttribute('mattooltip'),
            botao.getAttribute('title')
        ].filter(Boolean).join(' ');

        // Evita acionar botoes de download ou outras acoes.
        if (!/scroll|rolar|rolagem|final da|bottom|latest|mais recente/i.test(label)) {
            debug('BOTAO_SETA_NAO_CONFIRMADO', { label });
            continue;
        }

        try {
            botao.click();

            debug('SCROLL_BOTAO_NATIVO', {
                label,
                seletor: 'arrow_downward'
            });

            return;
        } catch (e) {
            debug('SCROLL_BOTAO_ERRO', {
                erro: e.message
            });
        }
    }

    // Alternativa caso o botao nativo nao esteja disponivel.
    const respostas = [...document.querySelectorAll('model-response')];

    const alvo = respostas[respostas.length - 1];

    if (!alvo) return;

    try {
        alvo.scrollIntoView({
            behavior: 'instant',
            block: 'end',
            inline: 'nearest'
        });

        debug('SCROLL_RESPOSTA', {
            totalRespostas: respostas.length
        });
    } catch (e) {
        debug('SCROLL_ERRO', {
            erro: e.message
        });
    }
}

if (!SITE) {
    document.addEventListener('visibilitychange', () => {
        debug('VISIBILIDADE_ALTERADA');

        if (pedidoAtual &&
            document.visibilityState === 'visible') {
            rolarParaResposta();
        }
    });

    window.addEventListener('focus', () => {
        debug('JANELA_RECEBEU_FOCO');
    });

    window.addEventListener('blur', () => {
        debug('JANELA_PERDEU_FOCO');
    });

    window.addEventListener('online', () => {
        debug('CONEXAO_RESTABELECIDA');
    });

    window.addEventListener('offline', () => {
        debug('CONEXAO_PERDIDA');
    });
}

function informar(texto,erro=false){console[erro?'warn':'log']('[Lei Seca]',texto);}
    function endpoint(input) {
        const u = new URL(input);
        const p = u.pathname.split('/').filter(Boolean);

        if (u.protocol !== 'https:') {
            throw Error('Use uma URL HTTPS.');
        }

        if (
            u.hostname === 'api.v2.leismunicipais.com.br' &&
            /^\/v2\/(municipais|federais)\/normas\/[\w-]+(?:\/lei-organica)?\/?$/.test(u.pathname)
        ) {
            return u.origin + u.pathname.replace(/\/$/, '');
        }

        if (
            ['leis.org', 'www.leis.org'].includes(u.hostname) &&
            p.length >= 4 &&
            p[0] === 'municipais' &&
            p[3] === 'lei-organica'
        ) {
            const local = `${p[2]}-${p[1]}`;
            if (!/^[\w-]+$/.test(local)) {
                throw Error('Formato não suportado.');
            }
            return `https://api.v2.leismunicipais.com.br/v2/municipais/normas/${local.toLowerCase()}/lei-organica`;
        }

        if (
            ['leismunicipais.com.br', 'www.leismunicipais.com.br'].includes(u.hostname) &&
            p.length >= 5 &&
            p[0] === 'a' &&
            p[2] === 'c' &&
            p[4] === 'lei-organica'
        ) {
            const local = `${p[3]}-${p[1]}`;
            if (!/^[\w-]+$/.test(local)) {
                throw Error('Formato não suportado.');
            }
            return `https://api.v2.leismunicipais.com.br/v2/municipais/normas/${local.toLowerCase()}/lei-organica`;
        }

        if (
            ['leismunicipais.com.br', 'www.leismunicipais.com.br'].includes(u.hostname) &&
            p.length === 1 &&
            /^lei-organica-([\w-]+)$/i.test(p[0])
        ) {
            const local = p[0].replace(/^lei-organica-/i, '');
            return `https://api.v2.leismunicipais.com.br/v2/municipais/normas/${local.toLowerCase()}/lei-organica`;
        }

        let ambito, tipo, ano, numero, local;

        if (
            ['leis.org', 'www.leis.org'].includes(u.hostname) &&
            p.length >= 7 &&
            p[3] === 'lei'
        ) {
            ambito = p[0];
            tipo = p[4];
            ano = p[5];
            numero = p[6];

            local = ambito === 'federais'
                ? 'brasil'
                : `${p[2]}-${p[1]}`;

        } else if (
            [
                'leismunicipais.com.br',
                'www.leismunicipais.com.br'
            ].includes(u.hostname) &&
            p.length >= 8 &&
            p[0] === 'a' &&
            p[2] === 'c'
        ) {
            ambito = 'municipais';
            tipo = p[4];
            ano = p[5];
            numero = p[7];
            local = `${p[3]}-${p[1]}`;

        } else {
            throw Error('URL não reconhecida.');
        }

        if (
            !['municipais', 'federais'].includes(ambito) ||
            !/^\d+$/.test(ano) ||
            !/^\d+$/.test(numero) ||
            !/^[\w-]+$/.test(tipo) ||
            !/^[\w-]+$/.test(local)
        ) {
            throw Error('Formato não suportado.');
        }

        return (
            'https://api.v2.leismunicipais.com.br/v2/' +
            `${ambito}/normas/` +
            `${tipo}-n-${numero}-${ano}-${local.toLowerCase()}`
        );
    }

    function resolverEndpointGenerico(inputUrl, cb, onErr) {
        try {
            return cb(endpoint(inputUrl));
        } catch (eInicial) {
            let u;
            try { u = new URL(inputUrl); } catch { return onErr(eInicial); }
            if (!['leis.org', 'www.leis.org', 'leismunicipais.com.br', 'www.leismunicipais.com.br'].includes(u.hostname)) {
                return onErr(eInicial);
            }
            return GM_xmlhttpRequest({
                method: 'GET',
                url: inputUrl,
                timeout: 20000,
                onload: r => {
                    try {
                        const html = String(r.responseText || '');
                        const candidatos = [];
                        if (r.finalUrl && r.finalUrl !== inputUrl) candidatos.push(r.finalUrl);
                        const canon = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
                        if (canon?.[1]) candidatos.push(canon[1]);
                        const apiDireta = html.match(/https:\/\/api\.v2\.leismunicipais\.com\.br\/v2\/(?:municipais|federais)\/normas\/[\w-]+(?:\/lei-organica)?/i);
                        if (apiDireta?.[0]) candidatos.push(apiDireta[0]);
                        const pathEst = html.match(/\/(?:federais|municipais)\/[\w-]+\/[\w-]+\/lei\/[\w-]+\/\d+\/\d+\/[\w-]+/i);
                        if (pathEst?.[0]) candidatos.push('https://leis.org' + pathEst[0]);

                        for (const c of candidatos) {
                            try {
                                const ep = endpoint(c);
                                return cb(ep);
                            } catch {}
                        }
                        onErr(Error('Não foi possível resolver o endpoint da API a partir desta URL.'));
                    } catch (e2) {
                        onErr(e2);
                    }
                },
                onerror: () => onErr(Error('Erro ao resolver URL de atalho na página de origem.')),
                ontimeout: () => onErr(Error('Timeout ao resolver URL de atalho.'))
            });
        }
    }

    // ==========================================
    // DECODIFICAÇÃO
    // ==========================================

    function decodificar(s) {
        if (typeof he === 'undefined') {
            throw Error('Biblioteca he não carregada.');
        }

        return he.decode(s);
    }

    // ==========================================
    // TOKENIZADOR HTML - VERSÃO 0.5
    // ==========================================

    function tokenizar(html) {
        const tokens = [];

        const regex =
            /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^>]*>|<\/?[a-zA-Z][\w:.-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+|</g;

        let match;

        while ((match = regex.exec(html)) !== null) {
            const valor = match[0];

            if (
                valor.startsWith('<!--') ||
                valor.startsWith('<!') ||
                valor.startsWith('<?')
            ) {
                continue;
            }

            if (/^<\/?[a-z]/i.test(valor)) {
                tokens.push({
                    tipo: 'tag',
                    valor
                });
            } else {
                tokens.push({
                    tipo: 'texto',
                    valor
                });
            }
        }

        return tokens;
    }

    function atributos(tag) {
        const attrs = {};

        const conteudo = tag
            .replace(/^<\/?[\w:.-]+/, '')
            .replace(/\/?>$/, '');

        const regex =
            /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

        let m;

        while ((m = regex.exec(conteudo)) !== null) {
            attrs[m[1].toLowerCase()] =
                decodificar(
                    m[2] ?? m[3] ?? m[4] ?? ''
                );
        }

        return attrs;
    }

    // ==========================================
    // EXTRAÇÃO - VERSÃO 0.5
    // ==========================================

    function estruturar(n) {
        const html = n.integra;
        const tokens = tokenizar(html);

        const blocos = [];
        const pilha = [];

        let tipo = 'preambulo';
        let buffer = '';
        let profundidade = 0;
        let marcadores = 0;
        let ignorados = 0;
        let textoFonte = '';

        const abrir = '[TEXTO RISCADO]';
        const fechar = '[/TEXTO RISCADO]';

        const vazias = new Set([
            'area', 'base', 'br', 'col',
            'embed', 'hr', 'img', 'input',
            'link', 'meta', 'param', 'source',
            'track', 'wbr'
        ]);

        const quebras = new Set([
            'br', 'p', 'div', 'h1', 'h2',
            'h3', 'li', 'tr', 'table'
        ]);

        function fecharBloco() {
            let s = (
                buffer + (profundidade ? fechar : '')
            )
                .replace(/\u00a0/g, ' ')
                .replace(/[\t ]+/g, ' ')
                .split('\n')
                .map(x => x.trim())
                .filter(Boolean)
                .join('\n')
                .replace(
                    /\[TEXTO RISCADO\]\s*\[\/TEXTO RISCADO\]/g,
                    ''
                )
                .trim();

            if (s) {
                const limpo = s.replace(
                    /\[\/?TEXTO RISCADO\]/g,
                    ''
                ).trim();

                const referencia =
                    tipo === 'artigo'
                    ? limpo.match(
                        /^Art\.?\s*\d+[º°]?(?:-[A-Z]+)?\.?/i
                    )?.[0]
                    : null;

                blocos.push({
                    ordem: blocos.length + 1,
                    tipo,
                    ...(referencia ? { referencia } : {}),
                    texto: s
                });
            }

            buffer = profundidade ? abrir : '';
        }

        function encerrar(item) {
            if (item.ignorado) {
                ignorados--;
                return;
            }

            if (ignorados > 0) return;

            if (item.quebra) buffer += '\n';

            if (item.riscado) {
                profundidade--;

                if (profundidade === 0) {
                    buffer += fechar;
                }
            }
        }

        for (const token of tokens) {
            if (token.tipo === 'texto') {
                if (ignorados === 0) {
                    const s = decodificar(token.valor);

                    buffer += s;
                    textoFonte += s;
                }

                continue;
            }

            const raw = token.valor;

            const nome = raw.match(
                /^<\/?([\w:.-]+)/
            )?.[1]?.toLowerCase();

            if (!nome) continue;

            if (raw.startsWith('</')) {
                let pos = -1;

                for (let i = pilha.length - 1; i >= 0; i--) {
                    if (pilha[i].nome === nome) {
                        pos = i;
                        break;
                    }
                }

                if (pos >= 0) {
                    while (pilha.length > pos) {
                        encerrar(pilha.pop());
                    }
                }

                continue;
            }

            const attrs = atributos(raw);

            const autocontido =
                vazias.has(nome) ||
                /\/>$/.test(raw);

            if (['script', 'style'].includes(nome)) {
                if (!autocontido) {
                    ignorados++;

                    pilha.push({
                        nome,
                        ignorado: true
                    });
                }

                continue;
            }

            if (ignorados > 0) continue;

            const marcador =
                attrs['data-summary-type'];

            if (
                marcador === 'article' ||
                marcador === 'title'
            ) {
                fecharBloco();

                tipo = marcador === 'article'
                    ? 'artigo'
                    : 'titulo';

                if (marcador === 'article') {
                    marcadores++;
                }
            }

            const riscado =
                ['s', 'strike', 'del'].includes(nome) ||
                /line-through/i.test(attrs.style || '');

            if (riscado) {
                if (profundidade === 0) {
                    buffer += abrir;
                }

                profundidade++;
            }

            const quebra = quebras.has(nome);

            if (quebra) buffer += '\n';

            const item = {
                nome,
                riscado,
                quebra,
                ignorado: false
            };

            if (autocontido) {
                encerrar(item);
            } else {
                pilha.push(item);
            }
        }

        while (pilha.length) {
            encerrar(pilha.pop());
        }

        fecharBloco();

        const campos = [
            'titulo', 'numero', 'ano',
            'tipo_escrito', 'cidade', 'estado',
            'ementa', 'url', 'versao_id',
            'versao_selecionada',
            'data_ultima_atualizacao',
            'status_consolidacao_descricao'
        ];

        const metadados = Object.fromEntries(
            campos.map(k => [k, n[k] ?? null])
        );

        const normalizar = s => s.replace(/\s/g, '');

        const original = normalizar(textoFonte);

        const reconstruido = normalizar(
            blocos.map(b => b.texto)
                .join('')
                .replace(/\[\/?TEXTO RISCADO\]/g, '')
        );

        const extraidos = blocos.filter(
            b => b.tipo === 'artigo'
        ).length;

        let invalidos = 0;
        let blocosRiscados = 0;

        for (const b of blocos) {
            let nivel = 0;
            let invalido = false;

            const marcas = b.texto.match(
                /\[\/?TEXTO RISCADO\]/g
            ) || [];

            if (marcas.length) {
                blocosRiscados++;
            }

            for (const m of marcas) {
                nivel += m === abrir ? 1 : -1;

                if (nivel < 0) {
                    invalido = true;
                }
            }

            if (nivel !== 0 || invalido) {
                invalidos++;
            }
        }

        const validacao = {
            integridade_textual:
                original === reconstruido,

            caracteres_fonte:
                original.length,

            caracteres_extraidos:
                reconstruido.length,

            marcadores_fonte:
                marcadores,

            artigos_extraidos:
                extraidos,

            total_blocos:
                blocos.length,

            blocos_com_texto_riscado:
                blocosRiscados,

            marcacoes_invalidas:
                invalidos,

            aprovado:
                original === reconstruido &&
                marcadores === extraidos &&
                marcadores > 0 &&
                invalidos === 0
        };

        return {
            metadados,
            blocos,
            validacao
        };
    }

    function pararMonitor() {
        if (monitor !== null) {
            clearInterval(monitor);
            monitor = null;
        }
    }

    function normalizar(s) {
        return s.replace(/\s+/g, ' ').trim();
    }

    function cancelado(id) {
        return GM_getValue(CANCELAMENTO, null)?.id === id;
    }


if(SITE){
 const ativos=new Map();
 function emitir(tipo,requestId,payload){window.postMessage({namespace:NS,direcao:'ponte->site',tipo,requestId,payload},location.origin);}
 function limparAtivo(id){const a=ativos.get(id);if(a?.timer)clearTimeout(a.timer);ativos.delete(id);return a;}
 function erro(id,e){limparAtivo(id);emitir('ERRO',id,{erro:String(e?.message||e)});}
 GM_addValueChangeListener(STATUS,(_k,_o,d)=>{if(!d||!ativos.has(d.id))return;if(d.erro)erro(d.id,d.mensagem);else emitir('STATUS',d.id,{status:d.mensagem});});

 function entregarResposta(d) {
     if (!d || !ativos.has(d.id)) return;

     const a = ativos.get(d.id);

     a.resposta = {
         ...d,
         idLote: a.idLote,
         tipo: a.tipo,
         resposta_ia_bruta: d.textoOriginal
     };

     debug('SITE_RECEBEU_RESPOSTA', {
         requestId: d.id,
         idLote: a.idLote,
         jsonValido: d.json !== null
     });

     emitir('GERACAO_RESULTADO', d.id, a.resposta);
 }

 GM_addValueChangeListener(
     RESPOSTA,
     (_k, _o, d) => entregarResposta(d)
 );

 setInterval(() => {
     for (const [id, a] of ativos) {
         if (!a.idLote) continue;

         const recuperada = GM_getValue(
             RESPOSTA + ':' + id, null
         );

         if (recuperada) {
             entregarResposta(recuperada);
         } else if (a.resposta) {
             emitir('GERACAO_RESULTADO', id, a.resposta);
         }
     }
 }, 2000);

 window.addEventListener('message',ev=>{
 const m=ev.data;if(ev.origin!==location.origin||m?.namespace!==NS||m.direcao!=='site->ponte'||typeof m.requestId!=='string')return;
 console.log('[LEI SECA] Mensagem recebida:',m.tipo);
 const id=m.requestId,p=m.payload||{};

 if(m.tipo==='CONFIRMAR_RESPOSTA'){
     limparAtivo(id);
     GM_setValue(RESPOSTA + ':' + id, null);
     debug('ENTREGA_CONFIRMADA', {requestId:id});
     return;
 }

 if(m.tipo==='PING'){
     const heartbeat = GM_getValue(HEARTBEAT, null);
     const ack = GM_getValue(ACK, null);
     const pedido = GM_getValue(PEDIDO, null);
     const resposta = GM_getValue(RESPOSTA, null);

     emitir('PONG', id, {
         versao: '2.4',
         extrator: true,
         heartbeat,
         heartbeatIdadeMs: heartbeat
             ? Date.now() - heartbeat.ts
             : null,
         ack,
         ultimoPedido: pedido?.id || null,
         ultimaResposta: resposta?.id || null,
         ativos: [...ativos.keys()]
     });
     return;
 }
 if(m.tipo==='CANCELAR'){const a=limparAtivo(id);if(a?.abort)a.abort();GM_setValue(CANCELAMENTO,{id,motivo:'usuario'});return;}
 if(ativos.has(id))return;
 if(m.tipo==='EXTRAIR_LEGISLACAO'){
 const a={};ativos.set(id,a);
 const reqRes=resolverEndpointGenerico(p.url, url=>{
   if(!ativos.has(id))return;
   const req=GM_xmlhttpRequest({method:'GET',url,timeout:30000,headers:{Accept:'application/json'},onload:r=>{if(!ativos.has(id))return;try{if(r.status!==200)throw Error('HTTP '+r.status);const n=JSON.parse(r.responseText)?.data?.norma;if(typeof n?.integra!=='string')throw Error('HTML não encontrado');const dados=estruturar(n);if(!dados.validacao.aprovado)throw Error('Validação da extração reprovada');limparAtivo(id);emitir('EXTRACAO_RESULTADO',id,{...dados,endpoint:url,urlOriginal:p.url});}catch(e){erro(id,e);}},onerror:()=>erro(id,'Erro de conexão'),ontimeout:()=>erro(id,'Timeout da extração')});
   a.abort=()=>req.abort();
 }, e=>erro(id,e));
 if(reqRes?.abort)a.abort=()=>reqRes.abort();
 return;}
 if(m.tipo==='GERAR_COM_GEMINI'){
 if(typeof p.prompt!=='string'||!p.prompt.trim()){erro(id,'Solicitação inválida');return;}
 if([...ativos.values()].some(a=>a.idLote)){erro(id,'Já existe uma geração nesta aba');return;}
 const timeoutPedido=Number.isFinite(p.timeoutMs)&&p.timeoutMs>=30000?Math.min(p.timeoutMs,30*60*1000):TIMEOUT;
 const timer=setTimeout(()=>{if(ativos.has(id)){GM_setValue(CANCELAMENTO,{id,motivo:'timeout'});erro(id,'Tempo limite excedido');}},timeoutPedido + 30000);
 ativos.set(id,{idLote:p.idLote,tipo:p.tipo,timer});
 const mensagem=p.prompt.trim().endsWith('Retorne exclusivamente JSON válido.')?p.prompt:p.prompt+'\n\nRetorne exclusivamente JSON válido.';
 GM_setValue(PEDIDO,{id,mensagem,enviadoEm:Date.now(),timeoutMs:timeoutPedido});}
 });
}else{
        function comunicar(mensagem, erro = false) {
            debug('STATUS', { mensagem, erro });

            if (mensagem === 'Prompt enviado automaticamente.') {
                debugEnvio = Date.now();
                debugTransicao('ENVIO_CONFIRMADO');
            }


            informar(mensagem, erro);

            if (!pedidoAtual) return;

            const chave = mensagem + erro;

            if (ultimoStatus === chave) return;

            ultimoStatus = chave;

            GM_setValue(STATUS, {
                id: pedidoAtual.id,
                mensagem,
                erro
            });
        }

        function encerrarGemini() {
            debug('ENCERRANDO_SOLICITACAO', {
                ticks: debugTicks,
                iniciouGeracao,
                caracteresResposta: ultimoTexto.length
            });
            pararMonitor();
            pedidoAtual = null;
        }

        function falhar(mensagem) {
            debug('FALHA', { mensagem });
            comunicar(mensagem, true);
            encerrarGemini();
        }

        function obterEditor() {

            return [
                ...document.querySelectorAll(
                    '[data-test-id="input-area-textarea"][contenteditable="true"]'
                )
            ].find(e =>
                e.getClientRects().length > 0
            );
        }

        function obterRespostas() {

            return [
                ...document.querySelectorAll(
                    'model-response'
                )
            ];
        }

        function preencherEditor(mensagem) {

            const editor = obterEditor();

            if (!editor) {
                throw Error(
                    'Campo de mensagem não encontrado.'
                );
            }

            if (editor.innerText.trim()) {
                throw Error(
                    'O Gemini já contém texto não enviado. ' +
                    'Esvazie o campo e solicite novamente.'
                );
            }

            editor.focus();

            const inserido = document.execCommand(
                'insertText',
                false,
                mensagem
            );

            if (!inserido) {
                throw Error(
                    'Não foi possível preencher o editor.'
                );
            }

            try {
                editor.dispatchEvent(
                    new InputEvent('input', {
                        bubbles: true,
                        cancelable: false,
                        inputType: 'insertText',
                        data: null
                    })
                );
            } catch {
                editor.dispatchEvent(
                    new Event('input', {
                        bubbles: true
                    })
                );
            }

            editor.dispatchEvent(
                new Event('change', {
                    bubbles: true
                })
            );

            if (
                normalizar(editor.innerText) !==
                normalizar(mensagem)
            ) {
                throw Error(
                    'O texto inserido não corresponde ' +
                    'à solicitação.'
                );
            }

            console.log(
                '[LEI SECA][Gemini] Editor preenchido com sucesso.',
                { tamanho: mensagem.length }
            );
        }


        function localizarBotaoEnvio() {

            const botaoGlic = document.querySelector(
                'button[aria-label="Enviar"], button[aria-label="Send"]'
            );

            if (
                GLIC &&
                botaoGlic &&
                !botaoGlic.disabled &&
                botaoGlic.getAttribute('aria-disabled') !== 'true' &&
                botaoGlic.getClientRects().length > 0
            ) {
                return {
                    botao: botaoGlic,
                    origem: 'glic'
                };
            }

            const iconeValidado = document.querySelector(
                'mat-icon[fonticon="arrow_upward"]'
            );
            const botaoValidado = iconeValidado?.closest('button');

            if (
                botaoValidado &&
                !botaoValidado.disabled &&
                botaoValidado.getAttribute('aria-disabled') !== 'true' &&
                botaoValidado.getClientRects().length > 0
            ) {
                return { botao: botaoValidado, origem: 'mat-icon[fonticon="arrow_upward"]' };
            }

            const botaoFallback = [...document.querySelectorAll(
                'button, [role="button"]'
            )].find(b => {
                const label = [
                    b.getAttribute('aria-label'),
                    b.getAttribute('mattooltip'),
                    b.getAttribute('title')
                ].filter(Boolean).join(' ');

                return (
                    (
                        /enviar|send message|send prompt/i.test(label) ||
                        b.matches('.send-button') ||
                        b.querySelector('mat-icon[fonticon="arrow_upward"]')
                    ) &&
                    !b.disabled &&
                    b.getAttribute('aria-disabled') !== 'true' &&
                    b.getClientRects().length > 0
                );
            });

            return botaoFallback ? { botao: botaoFallback, origem: 'fallback' } : null;
        }

        function detectarEnvioConfirmado() {
            const editor = obterEditor();
            const editorVazio = Boolean(editor && !editor.innerText.trim());
            const streamingAtivo = emStreaming();
            const novaResposta = obterRespostas().some(e => !respostasAnteriores.has(e));

            if (editorVazio || streamingAtivo || novaResposta) {
                return {
                    confirmado: true,
                    sinais: { editorVazio, streamingAtivo, novaResposta }
                };
            }
            return {
                confirmado: false,
                sinais: { editorVazio, streamingAtivo, novaResposta }
            };
        }


        const enviosConfirmados = new Set();
        const enviosClicados = new Set();
        const pedidosRecebidos = new Set();

        async function enviarAutomaticamente(id, mensagemOriginal) {
            const esperar = ms => new Promise(r => setTimeout(r, ms));

            const vigente = () =>
                !cancelado(id) && pedidoAtual?.id === id;

            if (enviosConfirmados.has(id)) return true;

            const esperado = String(mensagemOriginal || '')
                .replace(/\s+/g, ' ').trim();

            const prefixo = esperado.slice(0, 60);

            await esperar(1000);

            const limiteBotao = Date.now() + 60000;

            while (!enviosClicados.has(id)) {
                if (!vigente()) return false;

                const editor = obterEditor();

                const texto = String(editor?.innerText || '')
                    .replace(/[\u200B-\u200D\uFEFF]/g, '')
                    .replace(/\s+/g, ' ').trim();

                const encontrado = localizarBotaoEnvio();

                if (
                    encontrado &&
                    texto &&
                    (!prefixo || texto.includes(prefixo))
                ) {
                    enviosClicados.add(id);

                    debug('CLIQUE_ENVIO', {
                        requestId: id,
                        tentativa: 1
                    });

                    encontrado.botao.click();

                    debug('CLIQUE_EXECUTADO');

                    break;
                }

                if (Date.now() >= limiteBotao) {
                    falhar('Botão de envio indisponível após 60 segundos.');
                    return false;
                }

                await esperar(500);
            }

            comunicar(
                'Prompt acionado. Aguardando confirmação sem reenviar...'
            );

            const limiteConfirmacao = Date.now() + 120000;

            while (Date.now() < limiteConfirmacao) {
                if (!vigente()) return false;

                const status = detectarEnvioConfirmado();

                if (status.confirmado) {
                    enviosConfirmados.add(id);

                    comunicar('Prompt enviado automaticamente.');

                    return true;
                }

                await esperar(500);
            }

            if (vigente()) {
                falhar(
                    'Envio não confirmado após 120 segundos. ' +
                    'O prompt não foi reenviado para evitar duplicidade.'
                );
            }

            return false;
        }

        function extrairJSON(texto) {

            const limpo = texto.trim()
                .replace(/^```(?:json)?\s*/i, '')
                .replace(/\s*```$/, '')
                .replace(/^json\s*\n/i, '')
                .trim();

            const json = JSON.parse(limpo);

            if (
                json === null ||
                typeof json !== 'object'
            ) {
                throw Error(
                    'Esperava um objeto ou array JSON.'
                );
            }

            return json;
        }

        function obterTextoResposta(resposta) {

            const conteudo = resposta.querySelector(
                'message-content'
            );

            if (!conteudo) return '';

            const blocosCodigo = [
                ...conteudo.querySelectorAll('pre code')
            ].map(el => el.textContent.trim()).filter(Boolean);

            if (blocosCodigo.length) {
                return blocosCodigo.sort((a, b) => b.length - a.length)[0];
            }

            return conteudo.innerText.trim();
        }

        function emStreaming() {
            const botoesParar = [
                ...document.querySelectorAll(
                    'button[aria-label*="Parar" i], button[aria-label*="Stop" i], button[mattooltip*="Parar" i], button[mattooltip*="Stop" i]'
                )
            ];
            if (botoesParar.some(b => !b.disabled && b.getClientRects().length > 0)) {
                return true;
            }
            const iconeStop = document.querySelector(
                'mat-icon[fonticon="stop"], mat-icon[fonticon="stop_circle"]'
            )?.closest('button');
            if (iconeStop && !iconeStop.disabled && iconeStop.getClientRects().length > 0) {
                return true;
            }
            return false;
        }

        function respostaConcluida(resposta) {
            if (emStreaming()) return false;

            const copiar = [
                ...resposta.querySelectorAll(
                    'button[aria-label*="Copiar" i], button[aria-label*="Copy" i], button[mattooltip*="Copiar" i], button[mattooltip*="Copy" i]'
                )
            ].find(b => !b.disabled && b.getClientRects().length > 0);

            return Boolean(copiar);
        }

        // =====================================
        // MONITORAMENTO AUTOMÁTICO
        // =====================================

        function verificarResposta() {

            if (pedidoAtual) {
                const agora = Date.now();
                const intervaloReal = agora - debugUltimoTick;

                debugUltimoTick = agora;
                debugTicks++;

                if (intervaloReal > INTERVALO * 3) {
                    debug('ATRASO_MONITOR', {
                        esperadoMs: INTERVALO,
                        intervaloRealMs: intervaloReal
                    });
                }

                if (agora - debugUltimo >= INTERVALO_DEBUG) {
                    debugUltimo = agora;

                    const editor = obterEditor();

                    debug('MONITOR', {
                        ticks: debugTicks,
                        streaming: emStreaming(),
                        respostas: obterRespostas().length,
                        respostasAnteriores:
                            respostasAnteriores.size,
                        editorEncontrado: Boolean(editor),
                        caracteresEditor:
                            editor?.innerText?.length || 0,
                        caracteresResposta: ultimoTexto.length,
                        iniciouGeracao,
                        desdeEnvioMs: debugEnvio
                            ? agora - debugEnvio
                            : null,
                        desdeGeracaoMs: debugGeracao
                            ? agora - debugGeracao
                            : null
                    });
                }

                rolarParaResposta();
            }

            if (!pedidoAtual) {
                pararMonitor();
                return;
            }

            if (cancelado(pedidoAtual.id)) {

                encerrarGemini();

                informar(
                    'Solicitação cancelada pelo Lei Seca.'
                );

                return;
            }

            const limitePedido = Number.isFinite(pedidoAtual.timeoutMs)
                ? pedidoAtual.timeoutMs
                : TIMEOUT;
            if (
                Date.now() - pedidoAtual.enviadoEm
                > limitePedido
            ) {
                falhar('Tempo limite excedido.');
                return;
            }

            const respostas = obterRespostas();

            const novas = respostas.filter(
                e => !respostasAnteriores.has(e)
            );

            if (!novas.length) {

                debugTransicao(
                    debugEnvio
                        ? 'AGUARDANDO_INICIO_GERACAO'
                        : 'AGUARDANDO_ENVIO',
                    {
                        streaming: emStreaming()
                    }
                );

                if (iniciouGeracao) {
                    falhar(
                        'A resposta desapareceu da conversa.'
                    );
                }

                return;
            }

            if (novas.length !== 1) {

                falhar(
                    'Foram detectadas várias respostas novas. ' +
                    'Use uma conversa exclusiva para o Lei Seca.'
                );

                return;
            }

            const resposta = novas[0];

            if (!iniciouGeracao) {

                iniciouGeracao = true;
                elementoResposta = resposta;
                debugGeracao = Date.now();

                debugTransicao('GERACAO_DETECTADA', {
                    esperaAposEnvioMs: debugEnvio
                        ? debugGeracao - debugEnvio
                        : null
                });

                comunicar(
                    'Gemini está gerando a resposta...'
                );
            }

            if (resposta !== elementoResposta) {

                falhar(
                    'O elemento da resposta foi substituído. ' +
                    'Solicitação interrompida por segurança.'
                );

                return;
            }

            const bruto = obterTextoResposta(resposta);

            if (!bruto) return;

            if (bruto !== ultimoTexto) {

                const tamanhoAnterior = ultimoTexto.length;

                ultimoTexto = bruto;
                ultimaAlteracao = Date.now();

                debugTransicao('RECEBENDO_RESPOSTA');

                debug('RESPOSTA_ATUALIZADA', {
                    tamanhoAnterior,
                    tamanhoAtual: bruto.length,
                    streaming: emStreaming()
                });

                visualizar.textContent = bruto;

                return;
            }

            if (
                Date.now() - ultimaAlteracao
                < ESTABILIDADE
            ) return;

            debugTransicao('RESPOSTA_ESTAVEL', {
                estabilidadeMs: Date.now() - ultimaAlteracao,
                caracteres: bruto.length
            });

            if (!respostaConcluida(resposta)) {
                debugTransicao('AGUARDANDO_CONCLUSAO', {
                    streaming: emStreaming()
                });
                return;
            }

            debugTransicao('RESPOSTA_CONCLUIDA');

            // Resposta estável e com botão de cópia.

            let json;

            try {

                json = extrairJSON(bruto);

                debug('JSON_EXTRAIDO', {
                    tipo: Array.isArray(json)
                        ? 'array'
                        : 'objeto',
                    chaves: Object.keys(json).slice(0, 20)
                });

            } catch (e) {
                debug('JSON_INVALIDO', {
                    erro: e.message,
                    caracteres: bruto.length
                });

                json = null;
            }

            if (cancelado(pedidoAtual.id)) {
                encerrarGemini();
                return;
            }

            const respostaFinal = {
                id: pedidoAtual.id,
                json,
                textoOriginal: bruto,
                conversa: location.href,
                recebidoEm: Date.now()
            };

            visualizar.textContent =
                JSON.stringify(json, null, 2);

            debug('DEVOLVENDO_RESPOSTA', {
                jsonValido: json !== null,
                caracteres: bruto.length,
                duracaoGeracaoMs: debugGeracao
                    ? Date.now() - debugGeracao
                    : null
            });

            // Libera a solicitação antes de notificar o site.
            encerrarGemini();

            debug('PONTE_LIBERADA', {
                requestId: respostaFinal.id
            });

            GM_setValue(
                RESPOSTA + ':' + respostaFinal.id,
                respostaFinal
            );

            GM_setValue(RESPOSTA, respostaFinal);

            debug('RESPOSTA_PUBLICADA_NA_PONTE', {
                requestId: respostaFinal.id
            });

            informar(
                'Resposta capturada automaticamente ' +
                'e devolvida ao Lei Seca.'
            );

            console.log(
                '[Gemini] Resposta enviada:',
                respostaFinal
            );
        }

        // =====================================
        // RECEBIMENTO DE SOLICITAÇÕES
        // =====================================

        GM_addValueChangeListener(
            PEDIDO,
            (chave, anterior, pedido) => {

                if (
                    !pedido?.id ||
                    typeof pedido.mensagem !== 'string'
                ) return;

                if (cancelado(pedido.id)) return;

                if (pedidosRecebidos.has(pedido.id)) {
                    debug('PEDIDO_DUPLICADO_IGNORADO', {
                        requestId: pedido.id
                    });
                    return;
                }

                if (pedidoAtual) {

                    GM_setValue(STATUS, {
                        id: pedido.id,
                        mensagem:
                            'O Gemini já está processando ' +
                            'outra solicitação.',
                        erro: true
                    });

                    return;
                }

                pedidosRecebidos.add(pedido.id);
                pedidoAtual = pedido;
                debugReiniciar();

                debug('PEDIDO_RECEBIDO', {
                    tamanhoPrompt: pedido.mensagem.length,
                    timeoutMs: pedido.timeoutMs,
                    atrasoRecebimentoMs:
                        Date.now() - pedido.enviadoEm
                });

                ultimoTexto = '';
                ultimaAlteracao = 0;
                elementoResposta = null;
                iniciouGeracao = false;
                ultimoStatus = '';

                // Protocolo v2.0: ACK imediato de recebimento do pedido na aba do Gemini
                try {
                    GM_setValue(ACK, {
                        id: pedido.id,
                        ts: Date.now(),
                        versao: '2.0'
                    });
                } catch {}

                visualizar.textContent =
                    pedido.mensagem;

                try {

                    respostasAnteriores = new Set(
                        obterRespostas()
                    );

                    debug('INVENTARIO_DOM_INICIAL', {
                        respostasAnteriores:
                            respostasAnteriores.size
                    });

                    debug('PREENCHENDO_EDITOR');

                    preencherEditor(
                        pedido.mensagem
                    );

                    debug('EDITOR_PREENCHIDO', {
                        caracteres: pedido.mensagem.length
                    });


                    comunicar('Prompt preenchido. Enviando...');

                    pararMonitor();

                    enviarAutomaticamente(pedido.id, pedido.mensagem).then(enviado => {
                        if (!enviado || cancelado(pedido.id) || pedidoAtual?.id !== pedido.id) {
                            return;
                        }
                        pararMonitor();
                        monitor = setInterval(() => {
                            try {
                                verificarResposta();
                            } catch (e) {
                                falhar(e.message);
                            }
                        }, INTERVALO);
                    }).catch(e => {
                        if (pedidoAtual?.id === pedido.id) {
                            falhar(e.message);
                        }
                    });

                } catch (e) {

                    falhar(e.message);
                }
            }
        );

        GM_addValueChangeListener(
            CANCELAMENTO,
            (chave, anterior, dados) => {

                if (!pedidoAtual || !dados) return;

                if (dados.id !== pedidoAtual.id) return;

                encerrarGemini();

                informar(
                    'Solicitação cancelada pelo Lei Seca.'
                );
            }
        );

        // Protocolo v2.0: Heartbeat periódico da aba do Gemini para detecção de disponibilidade
        const publicarHeartbeatGemini = () => {
            try {
                GM_setValue(HEARTBEAT, {
                    ts: Date.now(),
                    ambiente: 'glic',
                    instancia: INSTANCIA,
                    editor: Boolean(obterEditor()),
                    url: location.href,
                    visibilidade: document.visibilityState,
                    ocupado: Boolean(pedidoAtual),
                    pedidoId: pedidoAtual?.id || null,
                    versao: '2.0'
                });
            } catch {}
        };
        publicarHeartbeatGemini();
        setInterval(publicarHeartbeatGemini, 5000);

}
})();
