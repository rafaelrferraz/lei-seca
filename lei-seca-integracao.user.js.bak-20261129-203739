// ==UserScript==
// @name Lei Seca - Integração
// @namespace lei-seca-integracao
// @version 1.0
// @match https://leiseca.rrferraz-server.com.br/*
// @match https://gemini.google.com/*
// @run-at document-idle
// @noframes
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
const NS='lei-seca-ponte-v1', PEDIDO='integracao_v1_pedido', RESPOSTA='integracao_v1_resposta', STATUS='integracao_v1_status', CANCELAMENTO='integracao_v1_cancelamento';
const TIMEOUT=15*60*1000, INTERVALO=1000, ESTABILIDADE=3000;
let pedidoAtual=null, monitor=null, respostasAnteriores=new Set(), ultimoTexto='', ultimaAlteracao=0, elementoResposta=null, iniciouGeracao=false, ultimoStatus='';
const visualizar={textContent:''};
function informar(texto,erro=false){console[erro?'warn':'log']('[Lei Seca]',texto);}
    function endpoint(input) {
        const u = new URL(input);
        const p = u.pathname.split('/').filter(Boolean);

        if (u.protocol !== 'https:') {
            throw Error('Use uma URL HTTPS.');
        }

        if (
            u.hostname === 'api.v2.leismunicipais.com.br' &&
            /^\/v2\/(municipais|federais)\/normas\/[\w-]+\/?$/.test(u.pathname)
        ) {
            return u.origin + u.pathname.replace(/\/$/, '');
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
 function erro(id,e){ativos.delete(id);emitir('ERRO',id,{erro:String(e?.message||e)});}
 GM_addValueChangeListener(STATUS,(_k,_o,d)=>{if(!d||!ativos.has(d.id))return;if(d.erro)erro(d.id,d.mensagem);else emitir('STATUS',d.id,{status:d.mensagem});});
 GM_addValueChangeListener(RESPOSTA,(_k,_o,d)=>{if(!d||!ativos.has(d.id))return;const a=ativos.get(d.id);ativos.delete(d.id);emitir('GERACAO_RESULTADO',d.id,{...d,idLote:a.idLote,tipo:a.tipo,resposta_ia_bruta:d.textoOriginal});});
 window.addEventListener('message',ev=>{
 const m=ev.data;if(ev.origin!==location.origin||m?.namespace!==NS||m.direcao!=='site->ponte'||typeof m.requestId!=='string')return;
 console.log('[LEI SECA] Mensagem recebida:',m.tipo);
 const id=m.requestId,p=m.payload||{};
 if(m.tipo==='PING'){emitir('PONG',id,{versao:'1.0',extrator:true});return;}
 if(m.tipo==='CANCELAR'){const a=ativos.get(id);ativos.delete(id);if(a?.abort)a.abort();GM_setValue(CANCELAMENTO,{id,motivo:'usuario'});return;}
 if(ativos.has(id))return;
 if(m.tipo==='EXTRAIR_LEGISLACAO'){
 try{const url=endpoint(p.url);const a={};ativos.set(id,a);const req=GM_xmlhttpRequest({method:'GET',url,timeout:30000,headers:{Accept:'application/json'},onload:r=>{if(!ativos.has(id))return;try{if(r.status!==200)throw Error('HTTP '+r.status);const n=JSON.parse(r.responseText)?.data?.norma;if(typeof n?.integra!=='string')throw Error('HTML não encontrado');const dados=estruturar(n);if(!dados.validacao.aprovado)throw Error('Validação da extração reprovada');ativos.delete(id);emitir('EXTRACAO_RESULTADO',id,{...dados,endpoint:url,urlOriginal:p.url});}catch(e){erro(id,e);}},onerror:()=>erro(id,'Erro de conexão'),ontimeout:()=>erro(id,'Timeout da extração')});a.abort=()=>req.abort();}catch(e){erro(id,e);}return;}
 if(m.tipo==='GERAR_COM_GEMINI'){
 if(p.envioManualObrigatorio!==true||typeof p.prompt!=='string'||!p.prompt.trim()){erro(id,'Solicitação inválida');return;}
 if([...ativos.values()].some(a=>a.idLote)){erro(id,'Já existe uma geração nesta aba');return;}
 ativos.set(id,{idLote:p.idLote,tipo:p.tipo});GM_setValue(PEDIDO,{id,mensagem:p.prompt+'\n\nRetorne exclusivamente JSON válido.',enviadoEm:Date.now()});setTimeout(()=>{if(ativos.has(id)){GM_setValue(CANCELAMENTO,{id,motivo:'timeout'});erro(id,'Tempo limite excedido');}},TIMEOUT);}
 });
}else{
        function comunicar(mensagem, erro = false) {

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
            pararMonitor();
            pedidoAtual = null;
        }

        function falhar(mensagem) {
            comunicar(mensagem, true);
            encerrarGemini();
        }

        function obterEditor() {

            return [
                ...document.querySelectorAll(
                    '.ql-editor[contenteditable="true"]'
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

            editor.dispatchEvent(
                new Event('input', {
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

            const codigo = conteudo.querySelector(
                'pre code, code'
            );

            return codigo
                ? codigo.textContent.trim()
                : conteudo.innerText.trim();
        }

        function respostaConcluida(resposta) {

            const copiar = resposta.querySelector(
                'button[aria-label="Copiar"]'
            );

            return Boolean(
                copiar &&
                !copiar.disabled &&
                copiar.getClientRects().length
            );
        }

        // =====================================
        // MONITORAMENTO AUTOMÁTICO
        // =====================================

        function verificarResposta() {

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

            if (
                Date.now() - pedidoAtual.enviadoEm
                > TIMEOUT
            ) {
                falhar('Tempo limite excedido.');
                return;
            }

            const respostas = obterRespostas();

            const novas = respostas.filter(
                e => !respostasAnteriores.has(e)
            );

            if (!novas.length) {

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

                ultimoTexto = bruto;
                ultimaAlteracao = Date.now();

                visualizar.textContent = bruto;

                return;
            }

            if (
                Date.now() - ultimaAlteracao
                < ESTABILIDADE
            ) return;

            if (!respostaConcluida(resposta)) return;

            // Resposta estável e com botão de cópia.

            let json;

            try {

                json = extrairJSON(bruto);

            } catch (e) {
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

            GM_setValue(RESPOSTA, respostaFinal);

            informar(
                'Resposta capturada automaticamente ' +
                'e devolvida ao Lei Seca.'
            );

            console.log(
                '[Gemini] Resposta enviada:',
                respostaFinal
            );

            encerrarGemini();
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

                pedidoAtual = pedido;

                ultimoTexto = '';
                ultimaAlteracao = 0;
                elementoResposta = null;
                iniciouGeracao = false;
                ultimoStatus = '';

                visualizar.textContent =
                    pedido.mensagem;

                try {

                    respostasAnteriores = new Set(
                        obterRespostas()
                    );

                    preencherEditor(
                        pedido.mensagem
                    );

                    comunicar(
                        'Mensagem preenchida automaticamente.\n' +
                        'Autorize o envio no Gemini.\n' +
                        'A captura será automática.'
                    );

                    pararMonitor();

                    monitor = setInterval(() => {

                        try {
                            verificarResposta();

                        } catch (e) {
                            falhar(e.message);
                        }

                    }, INTERVALO);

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

}
})();
