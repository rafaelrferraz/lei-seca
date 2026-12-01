// ==UserScript==
// @name         Lei Seca - Decorando Integrado
// @namespace    lei-seca-decorando
// @version      4.5.2
// @description  Integração Lei Seca + Decorando (captura passiva v3.1 + inventário, coleta, retomada e lotes equilibrados v4)
// @match        https://leiseca.rrferraz-server.com.br/*
// @match        https://lei-seca.pages.dev/*
// @match        https://app.decorandoaleiseca.app/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_openInTab
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '4.5.2';
    const DEC = 'https://app.decorandoaleiseca.app';
    const API_HOST = 'homerun-api.decorandoaleiseca.app';
    const API = 'https://' + API_HOST + '/api/v2';
    const NS_DEFAULT = 'lei-seca-decorando-v4';
    const NS_ACEITOS = ['lei-seca-decorando-v4', 'lei-seca-decorando-v3'];
    const MAX_CHAMADAS = 250;
    const INVENTARIO_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas
    const TIMEOUT_MS = 90000;

    const ORIGINS = [
        'https://leiseca.rrferraz-server.com.br',
        'https://lei-seca.pages.dev'
    ];

    const K = {
        job: 'dls45_job',
        result: 'dls45_result',
        cancel: 'dls45_cancel',
        catalog: 'dls45_catalog',
        invPrefix: 'dls45_inv_'
    };

    const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const log = (...args) => console.log('[DECORANDO ' + VERSION + ']', ...args);

    // =========================================================================
    // LADO 1: LEI SECA (Ponte entre a página e a aba do Decorando)
    // =========================================================================
    if (ORIGINS.includes(location.origin)) {
        let tab = null;
        let pedido = null;
        let timeoutId = null;
        let namespace = NS_DEFAULT;

        function enviar(type, dados = {}) {
            page.postMessage({
                ns: namespace,
                origin: 'decorando',
                origem: 'ponte',
                type,
                tipo: type,
                ...dados
            }, location.origin);
        }

        function limparTimeout() {
            if (timeoutId !== null) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }
        }

        function fecharAba() {
            limparTimeout();
            if (pedido && GM_getValue(K.job, null)?.id === pedido) {
                GM_setValue(K.job, null);
            }
            try {
                if (tab && typeof tab.close === 'function') {
                    tab.close();
                }
            } catch (_) {}
            tab = null;
            pedido = null;
        }

        function iniciarTimeout() {
            limparTimeout();
            timeoutId = setTimeout(() => {
                if (!pedido) return;
                enviar('ERROR', {
                    jobId: pedido,
                    message: 'Tempo de espera esgotado. Verifique a aba do Decorando.'
                });
                fecharAba();
            }, TIMEOUT_MS);
        }

        function pong() {
            enviar('PONG', {
                version: VERSION,
                versao: VERSION,
                catalogo: GM_getValue(K.catalog, [])
            });
        }

        GM_addValueChangeListener(K.result, (_key, _old, dados) => {
            if (!dados || !pedido || dados.jobId !== pedido) return;

            enviar(dados.type, dados);

            // Se exigir login (mecanismo da v3.1), pausa timeout e foca a aba
            if (String(dados.message || '').includes('Faça login')) {
                limparTimeout();
                try {
                    tab?.focus?.();
                } catch (_) {}
                return;
            }

            if (['DONE', 'ERROR'].includes(dados.type)) {
                fecharAba();
                return;
            }

            iniciarTimeout();
        });

        page.addEventListener('message', e => {
            const d = e.data;
            if (
                (e.source !== page && e.source !== window) ||
                e.origin !== location.origin ||
                !d ||
                !NS_ACEITOS.includes(d.ns)
            ) return;

            if (d.origin !== 'lei-seca' && d.origem !== 'site') return;

            namespace = d.ns;
            const tipo = d.type || d.tipo;
            const jobId = d.jobId || d.id || crypto.randomUUID();

            if (tipo === 'PING') {
                pong();
                return;
            }

            if (tipo === 'CANCELAR') {
                if (pedido) {
                    GM_setValue(K.cancel, pedido);
                }
                return;
            }

            if (!['CATALOGO', 'INVENTARIO', 'COLETAR'].includes(tipo)) {
                enviar('ERROR', {
                    jobId,
                    message: 'Comando não suportado: ' + tipo
                });
                return;
            }

            if (pedido) {
                enviar('ERROR', {
                    jobId,
                    message: 'Já existe uma operação em andamento.'
                });
                return;
            }

            // Cache de inventário (Etapa C) para evitar consultas desnecessárias
            if (tipo === 'INVENTARIO' && !d.forcar && d.lei?.id) {
                const cached = GM_getValue(K.invPrefix + d.lei.id, null);
                if (
                    cached &&
                    Array.isArray(cached.questoes) &&
                    cached.questoes.length &&
                    (Date.now() - (cached.updatedAt || 0)) < INVENTARIO_TTL_MS
                ) {
                    enviar('INVENTARIO', {
                        jobId,
                        leiId: String(d.lei.id),
                        questoes: cached.questoes,
                        total: cached.questoes.length,
                        fromCache: true,
                        message: `${cached.questoes.length} questões carregadas do cache.`
                    });
                    enviar('DONE', {
                        jobId,
                        message: 'Inventário carregado do cache.'
                    });
                    return;
                }
            }

            const leiParam = tipo === 'CATALOGO' ? '43' : String(d.lei?.id || '43');
            const targetUrl =
                DEC +
                '/vade-mecum-de-questoes?lei=' + encodeURIComponent(leiParam) +
                '&lei-seca-job=' + encodeURIComponent(jobId);

            pedido = jobId;
            GM_setValue(K.cancel, null);
            GM_setValue(K.job, {
                id: pedido,
                type: tipo,
                lei: d.lei || null,
                questoes: Array.isArray(d.questoes) ? d.questoes : [],
                url: targetUrl,
                criado: Date.now()
            });

            enviar('STATUS', {
                jobId: pedido,
                message: 'Abrindo aba do Decorando…'
            });

            tab = GM_openInTab(targetUrl, {
                active: false,
                insert: true,
                setParent: true
            });

            iniciarTimeout();
            log('Operação iniciada:', tipo, pedido);
        });

        function anunciar() {
            pong();
            setTimeout(pong, 1000);
            setTimeout(pong, 3000);
            setTimeout(pong, 5000);
        }

        if (document.readyState === 'loading') {
            page.addEventListener('DOMContentLoaded', anunciar, { once: true });
        } else {
            anunciar();
        }

        return;
    }

    // =========================================================================
    // LADO 2: DECORANDO A LEI SECA (Captura passiva v3.1 + Coleta autenticada v4)
    // =========================================================================
    if (location.origin !== DEC) return;

    const job = GM_getValue(K.job, null);
    if (!job || !job.id) return;

    let seq = 0;
    let encerrado = false;
    let catalogoResolvido = false;
    let authHeaders = {};
    let loginTimer = null;

    function ativo() {
        return !encerrado && GM_getValue(K.job, null)?.id === job.id;
    }

    function encerrar() {
        encerrado = true;
        if (loginTimer !== null) {
            clearInterval(loginTimer);
            loginTimer = null;
        }
    }

    function emitir(type, dados = {}) {
        if (!ativo() && !['DONE', 'ERROR'].includes(type)) return;
        seq++;
        GM_setValue(K.result, {
            jobId: job.id,
            id: job.id,
            type,
            tipo: type,
            seq,
            timestamp: Date.now(),
            ...dados
        });
    }

    function cancelado() {
        return GM_getValue(K.cancel, null) === job.id;
    }

    function verificarCancelamento() {
        if (cancelado()) {
            const err = new Error('Operação cancelada pelo usuário.');
            err.code = 'CANCELLED';
            throw err;
        }
    }

    function txt(html) {
        const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
        return (doc.body.textContent || '')
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    const HEADERS_IGNORADOS = new Set([
        'accept', 'accept-language', 'content-type', 'content-length',
        'cache-control', 'pragma', 'origin', 'referer', 'user-agent', 'host'
    ]);

    function registrarHeaderAuth(nome, valor) {
        const k = String(nome || '').toLowerCase().trim();
        if (!k || !valor || typeof valor !== 'string' || HEADERS_IGNORADOS.has(k)) return;
        authHeaders[nome] = valor.trim();
    }

    function extrairHeadersDeObjeto(hdrs) {
        if (!hdrs) return;
        if (typeof hdrs.forEach === 'function') {
            hdrs.forEach((v, k) => registrarHeaderAuth(k, v));
        } else if (Array.isArray(hdrs)) {
            for (const [k, v] of hdrs) registrarHeaderAuth(k, v);
        } else if (typeof hdrs === 'object') {
            for (const [k, v] of Object.entries(hdrs)) registrarHeaderAuth(k, v);
        }
    }

    function extrairHeadersDeInit(input, init) {
        const url = typeof input === 'string' ? input : (input?.url || '');
        if (!String(url).includes(API_HOST)) return;
        extrairHeadersDeObjeto(input?.headers);
        extrairHeadersDeObjeto(init?.headers);
    }

    function extrairCatalogo(raw) {
        const mapa = new Map();

        function visitar(obj) {
            if (!obj || typeof obj !== 'object') return;
            if (Array.isArray(obj)) {
                obj.forEach(visitar);
                return;
            }
            const id = obj.id ?? obj.value;
            const nome = obj.name ?? obj.nome ?? obj.label ?? obj.title;
            if (/^\d+$/.test(String(id)) && typeof nome === 'string' && nome.trim()) {
                mapa.set(String(id), { id: String(id), nome: nome.trim() });
            }
            Object.values(obj).forEach(visitar);
        }

        const base =
            raw?.disciplines ??
            raw?.data?.disciplines ??
            raw?.filters?.disciplines ??
            raw?.legislations ??
            (Array.isArray(raw) ? raw : null);

        if (!base) return [];
        visitar(base);

        return [...mapa.values()].sort(
            (a, b) => a.nome.localeCompare(b.nome, 'pt-BR')
        );
    }

    // Processamento passivo (mecanismo funcional da v3.1)
    function processarPassivo(url, dados) {
        if (!ativo() || !dados) return;
        let u;
        try {
            u = new URL(url, location.href);
        } catch {
            return;
        }
        if (u.hostname !== API_HOST) return;

        if (u.pathname === '/api/v2/filter/general') {
            const catalogo = extrairCatalogo(dados);
            if (catalogo.length) {
                GM_setValue(K.catalog, catalogo);
                if (job.type === 'CATALOGO' && !catalogoResolvido) {
                    catalogoResolvido = true;
                    emitir('CATALOGO', {
                        catalogo,
                        message: `${catalogo.length} legislações encontradas.`
                    });
                    setTimeout(() => {
                        emitir('DONE', {
                            message: `Catálogo atualizado (${catalogo.length} legislações).`
                        });
                        encerrar();
                    }, 250);
                }
            }
        }
    }

    // =========================================================================
    // MONITORAMENTO PASSIVO FETCH + XHR (baseado na v3.1, instalado em document-start)
    // =========================================================================
    const fetchOriginal = page.fetch;
    try {
        if (typeof fetchOriginal === 'function') {
            page.fetch = async function (input, init) {
                try {
                    extrairHeadersDeInit(input, init);
                } catch (_) {}

                const resposta = await fetchOriginal.apply(this, arguments);

                try {
                    if (resposta.ok && ativo() && String(resposta.url || '').includes(API_HOST)) {
                        resposta.clone().json()
                            .then(dados => processarPassivo(resposta.url, dados))
                            .catch(() => {});
                    }
                } catch (_) {}

                return resposta;
            };
        }
    } catch (_) {}

    try {
        const xhrProto = page.XMLHttpRequest?.prototype;
        if (xhrProto) {
            const openOrig = xhrProto.open;
            const setHdrOrig = xhrProto.setRequestHeader;
            const sendOrig = xhrProto.send;
            const reqs = new WeakMap();

            xhrProto.open = function (metodo, url) {
                reqs.set(this, { metodo: String(metodo).toUpperCase(), url: String(url) });
                return openOrig.apply(this, arguments);
            };

            xhrProto.setRequestHeader = function (name, value) {
                try {
                    const req = reqs.get(this);
                    if (!req || String(req.url).includes(API_HOST)) {
                        registrarHeaderAuth(name, value);
                    }
                } catch (_) {}
                return setHdrOrig.apply(this, arguments);
            };

            xhrProto.send = function () {
                const req = reqs.get(this);
                if (req?.metodo === 'GET') {
                    this.addEventListener('loadend', () => {
                        if (this.status !== 200 || !ativo()) return;
                        const respUrl = this.responseURL || req.url;
                        if (!String(respUrl).includes(API_HOST)) return;
                        try {
                            const dados = this.responseType === 'json'
                                ? this.response
                                : JSON.parse(this.responseText);
                            processarPassivo(respUrl, dados);
                        } catch (_) {}
                    }, { once: true });
                }
                return sendOrig.apply(this, arguments);
            };
        }
    } catch (_) {}

    function buscarAuthArmazenado() {
        if (Object.keys(authHeaders).length) return authHeaders;
        const jwtRe = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
        for (const storage of [page.localStorage, page.sessionStorage]) {
            if (!storage) continue;
            try {
                for (let i = 0; i < storage.length; i++) {
                    const val = storage.getItem(storage.key(i));
                    if (!val) continue;
                    const limpo = val.replace(/^"|"$/g, '').trim();
                    if (jwtRe.test(limpo)) return { Authorization: 'Bearer ' + limpo };
                    if (limpo.startsWith('Bearer eyJ')) return { Authorization: limpo };
                    if (limpo.startsWith('{')) {
                        try {
                            const obj = JSON.parse(limpo);
                            const cand = obj?.token || obj?.accessToken || obj?.access_token || obj?.state?.token;
                            if (typeof cand === 'string' && jwtRe.test(cand.trim())) {
                                return { Authorization: 'Bearer ' + cand.trim() };
                            }
                        } catch (_) {}
                    }
                }
            } catch (_) {}
        }
        return {};
    }

    async function fetchApi(url, options = {}) {
        verificarCancelamento();

        const auth = buscarAuthArmazenado();
        const resposta = await fetchOriginal.call(page, url, {
            method: options.method || 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: {
                Accept: 'application/json, text/plain, */*',
                ...auth,
                ...(options.headers || {})
            },
            ...(options.body ? { body: options.body } : {})
        });

        if (resposta.status === 429) {
            const retry = resposta.headers.get('Retry-After');
            const err = new Error(
                'Limite de requisições da API atingido (HTTP 429).' +
                (retry ? ' Retry-After: ' + retry + 's.' : '') +
                ' Aguarde antes de retomar.'
            );
            err.code = 'RATE_LIMIT';
            throw err;
        }

        if (resposta.status === 401 || resposta.status === 403) {
            const err = new Error(
                'Sessão não autenticada ou sem permissão no Decorando (HTTP ' +
                resposta.status + '). Faça login na aba do Decorando e tente novamente.'
            );
            err.code = 'AUTH';
            throw err;
        }

        if (!resposta.ok) {
            let detalhe = '';
            try {
                const txtErro = (await resposta.text()).trim().slice(0, 180);
                if (txtErro) detalhe = ' — ' + txtErro;
            } catch (_) {}
            throw new Error('Erro HTTP ' + resposta.status + ' em ' + url + detalhe);
        }

        return resposta.json();
    }

    async function executarCatalogoFallback() {
        emitir('STATUS', { message: 'Consultando catálogo de legislações…' });
        const dados = await fetchApi(API + '/filter/general');
        const catalogo = extrairCatalogo(dados);
        if (!catalogo.length) {
            throw new Error('Catálogo retornado vazio.');
        }
        GM_setValue(K.catalog, catalogo);
        emitir('CATALOGO', {
            catalogo,
            message: `${catalogo.length} legislações encontradas.`
        });
        await sleep(250);
        emitir('DONE', {
            message: `Catálogo atualizado (${catalogo.length} legislações).`
        });
        encerrar();
    }

    async function executarInventario() {
        const leiId = String(job.lei?.id || '');
        if (!/^\d+$/.test(leiId)) {
            throw new Error('ID de legislação inválido.');
        }

        const mapa = new Map();
        const paginas = new Set();
        let numero = 1;
        let seed = '';
        let total = null;
        let chamadas = 0;

        while (true) {
            verificarCancelamento();

            if (chamadas >= MAX_CHAMADAS) {
                throw new Error(
                    `Teto operacional de ${MAX_CHAMADAS} chamadas atingido no inventário.`
                );
            }

            if (paginas.has(numero)) {
                throw new Error('Paginação repetida detectada na página ' + numero + '.');
            }
            paginas.add(numero);

            const params = new URLSearchParams({
                disciplineIds: leiId,
                matterIds: '',
                subMatterIds: '',
                yearIds: '',
                positionIds: '',
                juryIds: '',
                institutionIds: '',
                limit: '100',
                seed
            });

            chamadas++;
            const dados = await fetchApi(API + '/question/' + numero + '?' + params);

            const lista = Array.isArray(dados?.questions?.[0])
                ? dados.questions[0]
                : dados?.questions;

            if (!Array.isArray(lista)) {
                throw new Error('Formato de questões inválido na página ' + numero + '.');
            }

            for (const q of lista) {
                if (q?.id && q?.description) {
                    mapa.set(Number(q.id), {
                        id: Number(q.id),
                        title: q.title || '',
                        description: q.description || '',
                        sub_matter_id: q.sub_matter_id ?? null,
                        position: q.position ?? null
                    });
                }
            }

            if (dados.questionTotal != null && Number.isFinite(Number(dados.questionTotal))) {
                total = Number(dados.questionTotal);
            }
            if (dados.seed) {
                seed = String(dados.seed);
            }

            emitir('STATUS', {
                message: `Inventário: ${mapa.size}/${total ?? '?'} questões · ${chamadas} chamada(s)`
            });

            if (!dados.nextPage || !lista.length) break;

            const proxima = Number(dados.nextPage);
            if (!Number.isSafeInteger(proxima) || proxima < 1) {
                throw new Error('Próxima página inválida: ' + dados.nextPage);
            }
            numero = proxima;
            await sleep(800);
        }

        if (total !== null && mapa.size !== total) {
            throw new Error(`Inventário incompleto: ${mapa.size}/${total} questões.`);
        }

        const questoes = [...mapa.values()];
        if (!questoes.length) {
            throw new Error('Nenhuma questão encontrada para esta legislação.');
        }

        GM_setValue(K.invPrefix + leiId, {
            updatedAt: Date.now(),
            questoes
        });

        emitir('INVENTARIO', {
            leiId,
            questoes,
            total: questoes.length,
            fromCache: false,
            message: `${questoes.length} questões carregadas.`
        });

        await sleep(250);
        emitir('DONE', {
            message: `Inventário concluído (${questoes.length} questões).`
        });
        encerrar();
    }

    function extrairGabarito(resp) {
        const m = txt(resp?.answerHtml).match(/Gabarito\s*:\s*(Verdadeiro|Falso)/i);
        if (m) return /^Verdadeiro$/i.test(m[1]);
        if (typeof resp?.isCorrect === 'boolean') {
            return !resp.isCorrect;
        }
        throw new Error('Gabarito não identificado na questão ' + resp?.questionId);
    }

    function mapearQuestaoCompleta(q, resp, lei) {
        const titulo = txt(q.title || q.titulo_original);
        const ref = titulo.match(/^\s*\[([^\]]+)\]/);
        const resto = titulo.replace(/^\s*\[[^\]]+\]\s*/, '');
        const ym = resto.match(/\b(?:19|20)\d{2}\b/);
        let banca = ym ? resto.slice(0, ym.index).replace(/[\s–—-]+$/, '').trim() : '';
        if (/^(CESPE|CEBRASPE)(\s*\/\s*(CESPE|CEBRASPE))?$/i.test(banca)) {
            banca = 'CESPE/CEBRASPE';
        }

        const htmlTxt = txt(resp.answerHtml);
        const explicacao =
            htmlTxt.replace(/^Gabarito\s*:\s*(Verdadeiro|Falso)\s*/i, '').trim() ||
            txt(resp.answerResponse);

        if (!explicacao) {
            throw new Error('Fundamentação vazia na questão ' + q.id);
        }

        return {
            id: Number(q.id),
            legislacao: lei.slug,
            nome_lei: lei.nome,
            dispositivo: ref ? ref[1].trim() : (q.dispositivo || 'Sem classificação'),
            afirmativa: txt(q.description || q.afirmativa),
            gabarito: extrairGabarito(resp),
            explicacao,
            texto_legal: txt(resp.answerResponse || ''),
            bloco: '',
            tema: '',
            banca: banca || q.banca || 'Não identificada',
            ano: ym ? Number(ym[0]) : (q.ano || null),
            titulo_original: titulo
        };
    }

    async function executarColeta() {
        const lei = job.lei;
        const lista = Array.isArray(job.questoes) ? job.questoes : [];
        if (!lei?.slug || !lista.length) {
            throw new Error('Nenhuma questão selecionada para coleta.');
        }

        const coletadas = [];
        const processadasIds = new Set();
        let chamadas = 0;
        let motivoParada = null;

        const enviarParcial = (pendentes) => {
            if (!coletadas.length) return;
            const lote = coletadas.splice(0, coletadas.length);
            emitir('QUESTOES_COLETADAS', { questoes: lote, pendentes });
        };

        for (let i = 0; i < lista.length; i++) {
            const q = lista[i];
            const id = Number(q.id);
            if (processadasIds.has(id)) continue;

            if (cancelado()) {
                motivoParada = 'Operação cancelada pelo usuário. Progresso preservado.';
                break;
            }

            if (chamadas >= MAX_CHAMADAS) {
                motivoParada =
                    `Teto conservador de ${MAX_CHAMADAS} chamadas atingido. ` +
                    'Use "Retomar" para continuar as questões pendentes.';
                break;
            }

            try {
                chamadas++;
                const resp = await fetchApi(API + '/question', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ questionId: id, clientResponse: false })
                });

                if (Number(resp.questionId) !== id) {
                    throw new Error('ID divergente na resposta da questão ' + id);
                }

                const completa = mapearQuestaoCompleta(q, resp, lei);
                coletadas.push(completa);
                processadasIds.add(id);

                emitir('STATUS', {
                    message: `Coletando: ${processadasIds.size}/${lista.length} questões · ${chamadas} chamada(s)`
                });

                if (coletadas.length >= 25) {
                    enviarParcial(lista.slice(i + 1));
                    await sleep(400);
                } else {
                    await sleep(900);
                }
            } catch (err) {
                const pendentes = lista.slice(i);
                enviarParcial(pendentes);
                await sleep(300);
                emitir('ERROR', {
                    message: err.message || String(err),
                    pendentes
                });
                encerrar();
                return;
            }
        }

        const pendentesFinais = lista.filter(q => !processadasIds.has(Number(q.id)));
        enviarParcial(pendentesFinais);
        await sleep(300);

        emitir('DONE', {
            message: motivoParada || `Coleta concluída (${processadasIds.size} questões processadas).`,
            pendentes: pendentesFinais
        });
        encerrar();
    }

    // Monitor de tela de login (v3.1)
    function estaNaTelaDeLogin() {
        return (
            /login|signin|entrar|auth/i.test(location.pathname) ||
            Boolean(document.querySelector?.('input[type="password"]'))
        );
    }

    loginTimer = setInterval(() => {
        if (!ativo()) {
            encerrar();
            return;
        }
        if (estaNaTelaDeLogin()) {
            emitir('STATUS', { message: 'Faça login na aba do Decorando.' });
        }
    }, 1000);

    async function iniciar() {
        try {
            while (document.readyState !== 'complete') {
                verificarCancelamento();
                await sleep(400);
            }

            // Aguarda login se o usuário foi redirecionado para tela de login
            while (estaNaTelaDeLogin()) {
                verificarCancelamento();
                await sleep(1000);
            }

            if (job.type === 'CATALOGO') {
                // Dá prioridade à captura passiva do próprio SPA (como na v3.1)
                for (let t = 0; t < 20 && !catalogoResolvido && ativo(); t++) {
                    verificarCancelamento();
                    await sleep(300);
                }
                if (!catalogoResolvido && ativo()) {
                    await executarCatalogoFallback();
                }
                return;
            }

            // Para INVENTARIO e COLETAR, aguarda o SPA emitir sua primeira chamada autenticada
            for (let t = 0; t < 24 && !Object.keys(authHeaders).length && ativo(); t++) {
                verificarCancelamento();
                await sleep(250);
            }

            if (job.type === 'INVENTARIO') {
                await executarInventario();
            } else if (job.type === 'COLETAR') {
                await executarColeta();
            }
        } catch (err) {
            log('Erro:', err.message);
            emitir('ERROR', { message: err.message || String(err) });
            encerrar();
        }
    }

    iniciar();
})();
