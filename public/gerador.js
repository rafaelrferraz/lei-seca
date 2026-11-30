"use strict";

/**
 * Lei Seca — Módulo Frontend do Gerador de Questões
 * - Integra-se exclusivamente à API /api/gerador/* e /api/banco/*
 * - D1 é a fonte definitiva de dados; storage local atua apenas como cache/fila de recuperação
 * - Camada de comunicação documentada para ponte Tampermonkey (Gemini Web + Extrator)
 */
(function (root) {
    const STORAGE_PROMPTS = "lei-seca-gerador-prompts-v1";
    const STORAGE_FILA_RESPOSTAS = "lei-seca-gerador-fila-respostas-v1";
    const STORAGE_ULTIMA_FONTE = "lei-seca-gerador-ultima-fonte-v1";
    const STORAGE_CONFIG_FLUXO = "lei-seca-gerador-config-fluxo-v1";
    const STORAGE_AUDITORIAS = "lei-seca-gerador-auditorias-v1";
    const LIMITE_LOTE_GERADOR = 25;
    const TIMEOUT_GERACAO_PADRAO = 15 * 60 * 1000; // 15 minutos (alinhado ao Tampermonkey)

    const CONFIG_FLUXO_PADRAO = {
        maxArtigosInventario: 5,
        maxCharsInventario: 12000,
        maxDispositivosGeracao: 15,
        maxCharsGeracao: 12000,
        intervaloMs: 3000,
        maxTentativas: 2,
        auditoriaAutomatica: true
    };

    function validarConfigFluxo(cfg = {}) {
        const num = (v, padrao, min, max) => {
            const n = Number(v);
            if (!Number.isFinite(n)) return padrao;
            return Math.min(max, Math.max(min, Math.round(n)));
        };
        return {
            maxArtigosInventario: num(cfg.maxArtigosInventario, CONFIG_FLUXO_PADRAO.maxArtigosInventario, 1, 50),
            maxCharsInventario: num(cfg.maxCharsInventario, CONFIG_FLUXO_PADRAO.maxCharsInventario, 1000, 100000),
            maxDispositivosGeracao: num(cfg.maxDispositivosGeracao, CONFIG_FLUXO_PADRAO.maxDispositivosGeracao, 1, LIMITE_LOTE_GERADOR),
            maxCharsGeracao: num(cfg.maxCharsGeracao, CONFIG_FLUXO_PADRAO.maxCharsGeracao, 1000, 100000),
            intervaloMs: num(cfg.intervaloMs, CONFIG_FLUXO_PADRAO.intervaloMs, 0, 60000),
            maxTentativas: num(cfg.maxTentativas, CONFIG_FLUXO_PADRAO.maxTentativas, 0, 5),
            auditoriaAutomatica: cfg.auditoriaAutomatica !== undefined
                ? Boolean(cfg.auditoriaAutomatica)
                : CONFIG_FLUXO_PADRAO.auditoriaAutomatica
        };
    }

    const PROMPTS_PADRAO = {
        inventario: [
            "# Prompt de Inventário (configure suas diretrizes aqui)",
            "Legislação: {{nome_lei}} ({{slug}})",
            "Contexto: {{contexto_hierarquico}}",
            "Artigos selecionados:\n{{artigos_selecionados}}",
            "Texto legal:\n{{texto_legal}}"
        ].join("\n\n"),
        geracao: [
            "# Prompt de Geração de Questões (configure suas diretrizes aqui)",
            "Legislação: {{nome_lei}} ({{slug}})",
            "Dispositivos inventariados:\n{{dispositivos_inventariados}}",
            "Identificadores canônicos (obrigatório preservar no envelope):\n{{chaves_canonicas}}",
            "Questões anteriores relevantes:\n{{questoes_anteriores}}"
        ].join("\n\n"),
        auditoria: [
            "# Prompt de Auditoria Semântica (configure suas diretrizes aqui)",
            "Legislação: {{nome_lei}} ({{slug}})",
            "Texto legal:\n{{texto_legal}}",
            "Questões para auditoria:\n{{questoes_anteriores}}"
        ].join("\n\n")
    };

    function interpolarPrompt(template, variaveis = {}) {
        return String(template || "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, chave) => {
            const val = variaveis[chave];
            if (val === undefined || val === null) return "";
            return typeof val === "string" ? val : JSON.stringify(val, null, 2);
        });
    }

    function gerarSlug(nome) {
        return String(nome || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 100);
    }

    function calcularPercentualConclusao(progresso) {
        const total = Number(progresso?.fonte?.total_artigos || 0);
        if (total <= 0) return 0;
        const r = progresso?.resumo_artigos || {};
        const concluidos = Number(r.importado || 0) + Number(r.concluido_sem_questoes || 0);
        return Math.min(100, Math.round((concluidos / total) * 1000) / 10);
    }

    function dividirEmLotesDeDispositivos(dispositivosElegiveis, tamanho = LIMITE_LOTE_GERADOR) {
        const lotes = [];
        for (let i = 0; i < dispositivosElegiveis.length; i += tamanho) {
            lotes.push(dispositivosElegiveis.slice(i, i + tamanho));
        }
        return lotes;
    }

    /**
     * Constrói a fila ordenada de artigos a processar.
     * - Se selecionadosIds tiver itens, processa apenas eles (ignorando integralmente concluídos, salvo permitirReprocessamento).
     * - Se selecionadosIds estiver vazio, inclui automaticamente todos os artigos não concluídos da fonte.
     */
    function selecionarArtigosParaFila(artigos, selecionadosIds = [], permitirReprocessamento = false) {
        const setSel = selecionadosIds instanceof Set
            ? selecionadosIds
            : new Set(Array.isArray(selecionadosIds) ? selecionadosIds : []);
        const ordenados = [...(artigos || [])].sort((a, b) => Number(a.ordem || 0) - Number(b.ordem || 0));
        const base = setSel.size > 0
            ? ordenados.filter(a => setSel.has(a.id))
            : ordenados;
        if (permitirReprocessamento) return base;
        return base.filter(a => !["importado", "concluido_sem_questoes"].includes(a.estado));
    }

    /**
     * Subdivide um artigo excepcionalmente extenso em partes juridicamente coerentes
     * (por parágrafos/incisos/linhas), preservando o cabeçalho do artigo como contexto.
     */
    function subdividirTextoArtigoExtenso(artigo, maxChars) {
        const texto = String(artigo?.texto_estruturado?.texto || artigo?.texto || "");
        if (texto.length <= maxChars) {
            return [{ ...artigo, _parte: null, _texto_parte: texto }];
        }
        const linhas = texto.split("\n");
        const cabecalho = linhas[0] || artigo.referencia || "";
        const limiteUtil = Math.max(500, maxChars - cabecalho.length - 80);
        const partes = [];
        let atual = "";

        for (let i = 0; i < linhas.length; i++) {
            const linha = linhas[i];
            if (atual && (atual.length + linha.length + 1) > limiteUtil) {
                partes.push(atual.trim());
                atual = `[Contexto: ${cabecalho}]\n${linha}`;
            } else {
                atual = atual ? `${atual}\n${linha}` : linha;
            }
        }
        if (atual.trim()) partes.push(atual.trim());

        return partes.map((tp, idx) => ({
            ...artigo,
            _parte: `${idx + 1}/${partes.length}`,
            _texto_parte: tp
        }));
    }

    /**
     * Agrupa artigos para inventário respeitando simultaneamente maxArtigosInventario e maxCharsInventario.
     */
    function agruparArtigosParaInventario(artigos, config = CONFIG_FLUXO_PADRAO) {
        const cfg = validarConfigFluxo(config);
        const expandidos = [];
        for (const art of (artigos || [])) {
            expandidos.push(...subdividirTextoArtigoExtenso(art, cfg.maxCharsInventario));
        }

        const lotes = [];
        let grupoAtual = [];
        let charsAtual = 0;

        for (const item of expandidos) {
            const len = String(item._texto_parte || "").length;
            if (
                grupoAtual.length > 0 &&
                (grupoAtual.length >= cfg.maxArtigosInventario || (charsAtual + len) > cfg.maxCharsInventario)
            ) {
                lotes.push(grupoAtual);
                grupoAtual = [];
                charsAtual = 0;
            }
            grupoAtual.push(item);
            charsAtual += len;
        }
        if (grupoAtual.length > 0) lotes.push(grupoAtual);
        return lotes;
    }

    /**
     * Agrupa dispositivos elegíveis para geração respeitando maxDispositivosGeracao (teto 25) e maxCharsGeracao.
     */
    function agruparDispositivosParaGeracao(dispositivosElegiveis, config = CONFIG_FLUXO_PADRAO) {
        const cfg = validarConfigFluxo(config);
        const tetoDisp = Math.min(cfg.maxDispositivosGeracao, LIMITE_LOTE_GERADOR);
        const lotes = [];
        let grupoAtual = [];
        let charsAtual = 0;

        for (const d of (dispositivosElegiveis || [])) {
            const len = String(d.texto_legal || "").length + String(d.referencia_hierarquica || "").length + 120;
            if (
                grupoAtual.length > 0 &&
                (grupoAtual.length >= tetoDisp || (charsAtual + len) > cfg.maxCharsGeracao)
            ) {
                lotes.push(grupoAtual);
                grupoAtual = [];
                charsAtual = 0;
            }
            grupoAtual.push(d);
            charsAtual += len;
        }
        if (grupoAtual.length > 0) lotes.push(grupoAtual);
        return lotes;
    }

    /**
     * Avalia o retorno da auditoria semântica sem alterar ou excluir questões.
     */
    function avaliarResultadoAuditoria(auditoria, totalQuestoes = 0) {
        const achados = Array.isArray(auditoria?.achados) ? auditoria.achados : [];
        const reprovadas = achados.filter(a => {
            const sev = String(a?.severidade || "").toLowerCase();
            return sev === "alta" || a?.aprovada === false || String(a?.status || "").toLowerCase() === "reprovada";
        });
        const ressalvas = achados.filter(a => {
            const sev = String(a?.severidade || "").toLowerCase();
            return sev === "media" || sev === "baixa";
        });
        const qtdReprovadas = reprovadas.length;
        const qtdAprovadas = Math.max(0, totalQuestoes - qtdReprovadas);
        return {
            aptoImportacao: qtdReprovadas === 0,
            aprovadas: qtdAprovadas,
            reprovadas: qtdReprovadas,
            ressalvas: ressalvas.length,
            achadosReprovados: reprovadas,
            achados
        };
    }

    function aguardarAbortavel(ms, signal) {
        if (ms <= 0) return Promise.resolve();
        if (signal?.aborted) {
            return Promise.reject(new Error("Execução cancelada pelo usuário."));
        }
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                clearTimeout(timer);
                reject(new Error("Execução cancelada pelo usuário."));
            };
            const timer = setTimeout(() => {
                if (signal) signal.removeEventListener("abort", onAbort);
                resolve();
            }, ms);
            if (signal) {
                signal.addEventListener("abort", onAbort, { once: true });
            }
        });
    }

    /**
     * Orquestrador do Fluxo Automático sequencial e recuperável (testável em Node.js e Browser).
     * Suporta AbortSignal para interrupção imediata de esperas, retentativas e solicitações à ponte.
     * Nunca realiza importação definitiva automaticamente.
     */
    async function executarFluxoAutomatico(ctrl, opcoes = {}) {
        const {
            idFonte,
            nomeLei = "",
            selecionadosIds = [],
            permitirReprocessamento = false,
            config: configBruta = {},
            signal = null,
            devePausar = () => false,
            deveCancelar = () => false,
            onRequestId = () => {},
            onProgresso = () => {},
            aguardar = (ms, sig) => aguardarAbortavel(ms, sig)
        } = opcoes;

        const estaCancelado = () => Boolean(signal?.aborted || deveCancelar());

        if (!idFonte) throw new Error("Selecione uma legislação antes de iniciar o fluxo automático.");

        const cfg = validarConfigFluxo(configBruta);
        const inicioMs = Date.now();
        const estado = {
            legislacao: nomeLei || idFonte,
            etapa: "Preparando fila de artigos",
            artigosTotais: 0,
            artigosInventariados: 0,
            artigosRestantes: 0,
            dispositivosIdentificados: 0,
            dispositivosProcessados: 0,
            questoesGeradas: 0,
            questoesAprovadas: 0,
            questoesReprovadas: 0,
            loteAtual: "—",
            percentual: 0,
            tempoDecorridoMs: 0,
            ultimaAtividade: "Carregando artigos do D1...",
            erros: [],
            pausado: false,
            cancelado: false,
            lotesCriados: [],
            auditorias: {}
        };

        const emitir = (patch = {}) => {
            Object.assign(estado, patch, { tempoDecorridoMs: Date.now() - inicioMs });
            onProgresso({ ...estado });
        };

        const erroTransitorio = (err) => {
            const msg = String(err?.message || err || "");
            if (/cancelad/i.test(msg)) return false;
            return /timeout|tempo limite|failed to fetch|conexão|network|502|503|504|429/i.test(msg);
        };

        const enviarComRetentativa = async ({ idLote, tipo, prompt }) => {
            let ultimoErro = null;
            for (let tentativa = 0; tentativa <= cfg.maxTentativas; tentativa++) {
                if (estaCancelado()) throw new Error("Execução cancelada pelo usuário.");
                const requestId = typeof crypto !== "undefined" && crypto.randomUUID
                    ? crypto.randomUUID()
                    : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
                onRequestId(requestId);
                try {
                    return await ctrl.ponte.solicitarGeracao({
                        idLote,
                        tipo,
                        prompt,
                        requestId,
                        timeoutMs: TIMEOUT_GERACAO_PADRAO,
                        signal
                    });
                } catch (err) {
                    ultimoErro = err;
                    if (estaCancelado() || !erroTransitorio(err) || tentativa >= cfg.maxTentativas) {
                        throw err;
                    }
                    emitir({ ultimaAtividade: `Falha transitória (${err.message}). Tentativa ${tentativa + 2}/${cfg.maxTentativas + 1}...` });
                    if (cfg.intervaloMs > 0) await aguardar(cfg.intervaloMs, signal);
                }
            }
            throw ultimoErro;
        };

        emitir();

        const idExecucao = typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `exec-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        let timerHeartbeat = null;
        let travaAdquirida = false;

        if (typeof ctrl.iniciarExecucao === "function") {
            await ctrl.iniciarExecucao(idFonte, { id_execucao: idExecucao });
            travaAdquirida = true;
            if (typeof ctrl.heartbeatExecucao === "function") {
                timerHeartbeat = setInterval(() => {
                    ctrl.heartbeatExecucao(idFonte, { id_execucao: idExecucao }).catch(() => {});
                }, 25000);
                if (typeof timerHeartbeat.unref === "function") timerHeartbeat.unref();
            }
        }

        try {
        const resArt = await ctrl.listarArtigos(idFonte);
        const filaArtigos = selecionarArtigosParaFila(resArt.artigos || [], selecionadosIds, permitirReprocessamento);

        if (!filaArtigos.length) {
            emitir({ etapa: "Concluído", percentual: 100, ultimaAtividade: "Nenhum artigo pendente para processar." });
            return estado;
        }

        estado.artigosTotais = filaArtigos.length;
        estado.artigosRestantes = filaArtigos.length;
        const slugLei = filaArtigos[0].legislacao;
        const prompts = ctrl.lerPrompts();

        // 1. Separar artigos sem inventário dos parcialmente processados
        // Otimização: artigos com total_dispositivos === 0 (já informado por listarArtigos) não precisam de requisição extra
        const artigosParaInventariar = [];
        for (const art of filaArtigos) {
            if (deveCancelar()) {
                emitir({ cancelado: true, etapa: "Cancelado", ultimaAtividade: "Cancelado antes do inventário." });
                return estado;
            }
            if (devePausar()) {
                emitir({ pausado: true, etapa: "Pausado", ultimaAtividade: "Pausado antes do inventário." });
                return estado;
            }
            if (art.total_dispositivos !== undefined && Number(art.total_dispositivos) === 0) {
                artigosParaInventariar.push(art);
                continue;
            }
            const resD = await ctrl.listarDispositivos(art.id);
            const disps = resD.dispositivos || [];
            if (disps.length === 0) {
                artigosParaInventariar.push(art);
            } else {
                estado.artigosInventariados++;
                estado.dispositivosIdentificados += disps.length;
            }
        }

        // 2. Inventário fracionado
        const lotesInventario = agruparArtigosParaInventario(artigosParaInventariar, cfg);
        for (let i = 0; i < lotesInventario.length; i++) {
            if (deveCancelar()) {
                emitir({ cancelado: true, etapa: "Cancelado", ultimaAtividade: "Cancelado durante inventário." });
                return estado;
            }
            if (devePausar()) {
                emitir({ pausado: true, etapa: "Pausado", ultimaAtividade: `Pausado com segurança antes do inventário ${i + 1}/${lotesInventario.length}.` });
                return estado;
            }

            const grupo = lotesInventario[i];
            const artigosIdsUnicos = [...new Set(grupo.map(a => a.id))];
            const loteInv = (await ctrl.criarLote({
                id_fonte: idFonte,
                artigos_ids: artigosIdsUnicos,
                permitir_reprocessamento: true
            })).lote;

            emitir({
                etapa: `Inventário ${i + 1}/${lotesInventario.length}`,
                loteAtual: loteInv.id.slice(0, 8),
                ultimaAtividade: `Enviando ${grupo.length} bloco(s) de artigo para inventário no Gemini...`,
                percentual: Math.round(((i) / Math.max(1, lotesInventario.length + 1)) * 40)
            });

            const contextoHier = [...new Set(grupo.map(a => a.contexto_hierarquico).filter(Boolean))].join(" | ");
            const promptInv = montarPromptComContrato("inventario", prompts.inventario, {
                nome_lei: nomeLei || slugLei,
                slug: slugLei,
                contexto_hierarquico: contextoHier,
                artigos_selecionados: grupo.map(a => ({
                    id_artigo: a.id,
                    ordem: a.ordem,
                    referencia: a.referencia,
                    parte: a._parte || undefined,
                    contexto_hierarquico: a.contexto_hierarquico
                })),
                texto_legal: grupo.map(a =>
                    `[id_artigo: ${a.id}] ${a.referencia}${a._parte ? ` (Parte ${a._parte})` : ""}\n${a._texto_parte || a.texto_estruturado?.texto || ""}`
                ).join("\n\n")
            });

            const resGem = await enviarComRetentativa({ idLote: loteInv.id, tipo: "inventario", prompt: promptInv });
            const parsed = extrairJsonSeguro(resGem.json ?? resGem.textoOriginal ?? resGem.resposta_ia_bruta);
            if (!parsed.ok) {
                const msg = `Inventário lote ${loteInv.id.slice(0, 8)}: JSON inválido (${parsed.erro})`;
                estado.erros.push(msg);
                emitir({ etapa: "Interrompido por erro", ultimaAtividade: msg });
                throw new Error(msg);
            }
            const disps = Array.isArray(parsed.dados)
                ? parsed.dados
                : (Array.isArray(parsed.dados?.dispositivos) ? parsed.dados.dispositivos : null);
            if (!disps || !disps.length) {
                const msg = `Inventário lote ${loteInv.id.slice(0, 8)}: lista 'dispositivos' ausente ou vazia.`;
                estado.erros.push(msg);
                emitir({ etapa: "Interrompido por erro", ultimaAtividade: msg });
                throw new Error(msg);
            }

            // Verificação determinística: não permitir id_artigo inventado fora do lote
            const setIdsLote = new Set(artigosIdsUnicos);
            const invalidos = disps.filter(d => !setIdsLote.has(String(d?.id_artigo || "")));
            if (invalidos.length > 0) {
                const msg = `Inventário lote ${loteInv.id.slice(0, 8)}: IA retornou ${invalidos.length} dispositivo(s) com id_artigo inexistente no lote.`;
                estado.erros.push(msg);
                emitir({ etapa: "Interrompido por erro", ultimaAtividade: msg });
                throw new Error(msg);
            }

            const reg = await ctrl.registrarInventario(loteInv.id, disps);
            estado.dispositivosIdentificados += (reg.dispositivos || []).length;
            estado.artigosInventariados = Math.min(estado.artigosTotais, estado.artigosInventariados + artigosIdsUnicos.length);
            emitir({ ultimaAtividade: `Inventário ${i + 1}/${lotesInventario.length} persistido (${disps.length} dispositivos).` });

            if (cfg.intervaloMs > 0 && i < lotesInventario.length - 1) {
                await aguardar(cfg.intervaloMs, signal);
            }
        }

        // 3. Coletar dispositivos elegíveis restantes (ignorando já importados/excluídos/ambíguos)
        const elegiveis = [];
        for (const art of filaArtigos) {
            const resD = await ctrl.listarDispositivos(art.id);
            for (const d of (resD.dispositivos || [])) {
                if (d.ativo_no_banco) continue;
                if (d.elegibilidade !== "elegivel") continue;
                elegiveis.push(d);
            }
        }

        const lotesGeracao = agruparDispositivosParaGeracao(elegiveis, cfg);
        for (let i = 0; i < lotesGeracao.length; i++) {
            if (deveCancelar()) {
                emitir({ cancelado: true, etapa: "Cancelado", ultimaAtividade: "Cancelado antes da geração." });
                return estado;
            }
            if (devePausar()) {
                emitir({ pausado: true, etapa: "Pausado", ultimaAtividade: `Pausado com segurança antes da geração ${i + 1}/${lotesGeracao.length}.` });
                return estado;
            }

            const fatia = lotesGeracao[i];
            const artigosFatia = [...new Set(fatia.map(d => d.id_artigo))];
            const loteGer = (await ctrl.criarLote({
                id_fonte: idFonte,
                artigos_ids: artigosFatia,
                dispositivos_ids: fatia.map(d => d.id),
                permitir_reprocessamento: true
            })).lote;
            estado.lotesCriados.push(loteGer.id);

            const pctBase = 40 + Math.round((i / Math.max(1, lotesGeracao.length)) * 55);
            emitir({
                etapa: `Geração ${i + 1}/${lotesGeracao.length}`,
                loteAtual: loteGer.id.slice(0, 8),
                percentual: pctBase,
                ultimaAtividade: `Gerando questões para ${fatia.length} dispositivo(s) no Gemini...`
            });

            const chavesEsperadas = fatia.map(d => d.chave_canonica);
            const promptGer = montarPromptComContrato("geracao", prompts.geracao, {
                nome_lei: nomeLei || slugLei,
                slug: slugLei,
                dispositivos_inventariados: fatia.map(d => ({
                    chave_canonica: d.chave_canonica,
                    dispositivo_rotulo: d.dispositivo_rotulo,
                    referencia_hierarquica: d.referencia_hierarquica,
                    texto_legal: d.texto_legal
                })),
                chaves_canonicas: chavesEsperadas,
                questoes_anteriores: "[]"
            });

            const resGem = await enviarComRetentativa({ idLote: loteGer.id, tipo: "geracao", prompt: promptGer });
            const parsed = extrairJsonSeguro(resGem.json ?? resGem.textoOriginal ?? resGem.resposta_ia_bruta);
            const questoesEstruturadas = parsed.ok
                ? (Array.isArray(parsed.dados) ? parsed.dados : (Array.isArray(parsed.dados?.questoes) ? parsed.dados.questoes : null))
                : null;

            const persist = await ctrl.persistirRespostaComFallback(loteGer.id, {
                prompt_utilizado: promptGer,
                resposta_ia_bruta: resGem.textoOriginal || resGem.resposta_ia_bruta || JSON.stringify(resGem.json || ""),
                ...(questoesEstruturadas ? { questoes_estruturadas: questoesEstruturadas } : {})
            });

            if (!persist.sincronizado || persist.invalida) {
                const msg = `Lote ${loteGer.id.slice(0, 8)}: falha na resposta da IA (${persist.erro || "JSON inválido"}).`;
                estado.erros.push(msg);
                emitir({ etapa: "Interrompido por erro", ultimaAtividade: msg });
                throw new Error(msg);
            }

            // Verificar correspondência de chaves enviadas vs recebidas
            const chavesRecebidas = new Set((questoesEstruturadas || []).map(q => q?.chave_canonica));
            const ausentes = chavesEsperadas.filter(c => !chavesRecebidas.has(c));
            if (ausentes.length > 0) {
                estado.erros.push(`Lote ${loteGer.id.slice(0, 8)}: ${ausentes.length} dispositivo(s) ausente(s) na resposta.`);
            }

            // Validação estrutural no D1
            emitir({
                etapa: `Validação ${i + 1}/${lotesGeracao.length}`,
                ultimaAtividade: `Validando estruturalmente lote ${loteGer.id.slice(0, 8)}...`
            });
            try {
                await ctrl.validarLote(loteGer.id);
            } catch (errVal) {
                const msg = `Lote ${loteGer.id.slice(0, 8)}: erro de validação estrutural (${errVal.message}).`;
                estado.erros.push(msg);
                emitir({ etapa: "Interrompido por erro", ultimaAtividade: msg });
                throw new Error(msg);
            }

            estado.dispositivosProcessados += fatia.length;
            estado.questoesGeradas += (questoesEstruturadas || []).length;

            // Auditoria semântica fracionada do lote
            if (cfg.auditoriaAutomatica && Array.isArray(questoesEstruturadas) && questoesEstruturadas.length > 0) {
                if (cfg.intervaloMs > 0) await aguardar(cfg.intervaloMs, signal);
                if (estaCancelado()) {
                    emitir({ cancelado: true, etapa: "Cancelado", ultimaAtividade: "Cancelado antes da auditoria." });
                    return estado;
                }
                emitir({
                    etapa: `Auditoria ${i + 1}/${lotesGeracao.length}`,
                    ultimaAtividade: `Auditando semanticamente ${questoesEstruturadas.length} questão(ões) do lote ${loteGer.id.slice(0, 8)}...`
                });
                const promptAud = montarPromptComContrato("auditoria", prompts.auditoria, {
                    nome_lei: nomeLei || slugLei,
                    slug: slugLei,
                    texto_legal: fatia.map(d => `[${d.dispositivo_rotulo}] ${d.texto_legal}`).join("\n\n"),
                    questoes_anteriores: questoesEstruturadas
                });
                const resAud = await enviarComRetentativa({ idLote: loteGer.id, tipo: "auditoria", prompt: promptAud });
                const parsedAud = extrairJsonSeguro(resAud.json ?? resAud.textoOriginal ?? resAud.resposta_ia_bruta);
                const audDados = parsedAud.ok ? parsedAud.dados : { resumo: "Resposta de auditoria não-JSON", achados: [] };
                const aval = avaliarResultadoAuditoria(audDados, questoesEstruturadas.length);
                estado.auditorias[loteGer.id] = { ...audDados, _avaliacao: aval };
                if (typeof ctrl.salvarAuditoriaLocal === "function") {
                    ctrl.salvarAuditoriaLocal(loteGer.id, estado.auditorias[loteGer.id]);
                }
                estado.questoesAprovadas += aval.aprovadas;
                estado.questoesReprovadas += aval.reprovadas;
            }

            if (cfg.intervaloMs > 0 && i < lotesGeracao.length - 1) {
                await aguardar(cfg.intervaloMs, signal);
            }
        }

        estado.artigosRestantes = Math.max(0, estado.artigosTotais - estado.artigosInventariados);
        emitir({
            etapa: "Aguardando revisão e confirmação manual",
            percentual: 100,
            ultimaAtividade: `Concluído: ${estado.lotesCriados.length} lote(s) preparado(s). Nenhuma questão foi importada automaticamente.`
        });
        return estado;
        } finally {
            if (timerHeartbeat !== null) {
                clearInterval(timerHeartbeat);
                timerHeartbeat = null;
            }
            if (travaAdquirida && typeof ctrl.encerrarExecucao === "function") {
                try {
                    await ctrl.encerrarExecucao(idFonte, { id_execucao: idExecucao, reconciliar: true });
                } catch {
                    // Em caso de falha de rede no encerramento, a trava expirará por TTL no D1
                }
            }
        }
    }

    /**
     * Controlador centralizado do Fluxo Automático com máquina de estados explícita e AbortController.
     * Estados: "ocioso" | "executando" | "pausando" | "pausado" | "cancelando" | "cancelado" | "concluido" | "erro"
     */
    function criarControladorFluxoAutomatico(ctrl, opcoes = {}) {
        const pausaTimeoutMs = Number.isFinite(opcoes.pausaTimeoutMs) ? opcoes.pausaTimeoutMs : 120000;
        const onEstado = typeof opcoes.onEstado === "function" ? opcoes.onEstado : () => {};

        let estadoMaquina = "ocioso";
        let abortController = null;
        let requestIdAtual = null;
        let timerPausa = null;
        let ultimaMensagem = "";
        let progressoAtual = null;
        let promessaAtiva = null;

        function limparTimerPausa() {
            if (timerPausa !== null) {
                clearTimeout(timerPausa);
                timerPausa = null;
            }
        }

        function snapshot() {
            return {
                estado: estadoMaquina,
                mensagem: ultimaMensagem,
                requestIdAtual,
                progresso: progressoAtual ? { ...progressoAtual } : null
            };
        }

        function transicionar(novoEstado, mensagem = "") {
            estadoMaquina = novoEstado;
            if (mensagem) ultimaMensagem = mensagem;
            onEstado(snapshot());
        }

        function estaAtivo() {
            return ["executando", "pausando", "cancelando"].includes(estadoMaquina);
        }

        function iniciar(params) {
            if (estaAtivo()) {
                return Promise.reject(new Error("Já existe uma execução em andamento."));
            }

            abortController = new AbortController();
            requestIdAtual = null;
            limparTimerPausa();
            progressoAtual = null;
            transicionar("executando", "Iniciando fluxo automático...");

            promessaAtiva = executarFluxoAutomatico(ctrl, {
                ...params,
                signal: abortController.signal,
                devePausar: () => estadoMaquina === "pausando",
                deveCancelar: () => estadoMaquina === "cancelando" || Boolean(abortController?.signal?.aborted),
                onRequestId: (rid) => {
                    requestIdAtual = rid;
                },
                onProgresso: (st) => {
                    if (estadoMaquina === "cancelando" || estadoMaquina === "cancelado") return;
                    progressoAtual = st;
                    onEstado(snapshot());
                }
            }).then((resultado) => {
                limparTimerPausa();
                requestIdAtual = null;
                abortController = null;
                progressoAtual = resultado;
                if (resultado.cancelado || estadoMaquina === "cancelando") {
                    transicionar("cancelado", "Fluxo cancelado pelo usuário.");
                } else if (resultado.pausado || estadoMaquina === "pausando") {
                    transicionar("pausado", "Fluxo pausado com segurança.");
                } else {
                    transicionar("concluido", "Fluxo concluído. Aguardando revisão e confirmação manual.");
                }
                return resultado;
            }).catch((err) => {
                limparTimerPausa();
                const foiCancelado = estadoMaquina === "cancelando" || Boolean(abortController?.signal?.aborted);
                const foiTimeoutPausa = estadoMaquina === "pausando" && Boolean(abortController?.signal?.aborted);
                requestIdAtual = null;
                abortController = null;

                if (foiTimeoutPausa) {
                    transicionar("pausado", "Pausa forçada após timeout da solicitação em andamento.");
                    return { pausado: true, cancelado: false, lotesCriados: progressoAtual?.lotesCriados || [], erros: [err.message] };
                }
                if (foiCancelado) {
                    transicionar("cancelado", "Fluxo cancelado pelo usuário.");
                    return { pausado: false, cancelado: true, lotesCriados: progressoAtual?.lotesCriados || [], erros: [] };
                }
                transicionar("erro", err?.message || "Erro no fluxo automático.");
                throw err;
            });

            return promessaAtiva;
        }

        function pausar() {
            if (estadoMaquina !== "executando") {
                return snapshot();
            }
            transicionar("pausando", "Pausa solicitada: aguardando conclusão segura da solicitação atual...");
            limparTimerPausa();
            timerPausa = setTimeout(() => {
                if (estadoMaquina === "pausando" && abortController) {
                    if (requestIdAtual) ctrl.ponte.cancelar(requestIdAtual);
                    abortController.abort(new Error("Timeout ao aguardar pausa segura."));
                }
            }, pausaTimeoutMs);
            return snapshot();
        }

        function cancelar() {
            if (!estaAtivo()) {
                transicionar("ocioso", "Painel de execução fechado.");
                return snapshot();
            }
            limparTimerPausa();
            transicionar("cancelando", "Cancelando execução e interrompendo solicitação ativa...");
            const rid = requestIdAtual;
            if (rid) {
                ctrl.ponte.cancelar(rid);
            }
            if (abortController && !abortController.signal.aborted) {
                abortController.abort(new Error("Cancelado pelo usuário."));
            }
            return snapshot();
        }

        return {
            iniciar,
            pausar,
            cancelar,
            estaAtivo,
            obterEstado: snapshot
        };
    }

    function extrairJsonSeguro(entrada) {
        if (entrada !== null && typeof entrada === "object") {
            return { ok: true, dados: entrada, erro: null };
        }
        if (typeof entrada !== "string" || !entrada.trim()) {
            return { ok: false, dados: null, erro: "Resposta vazia." };
        }
        const limpo = entrada.trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, "")
            .replace(/^json\s*\n/i, "")
            .trim();
        try {
            const dados = JSON.parse(limpo);
            if (dados === null || typeof dados !== "object") {
                return { ok: false, dados: null, erro: "Esperava um objeto ou array JSON." };
            }
            return { ok: true, dados, erro: null };
        } catch (err) {
            return { ok: false, dados: null, erro: err.message };
        }
    }

    /**
     * Adapta o retorno do extrator Tampermonkey ({ metadados, blocos, validacao, urlOriginal })
     * para o contrato exato de POST /gerador/fontes, preservando texto, ordem, riscados e contexto.
     */
    function adaptarExtracaoParaFonte(extracao, overrides = {}) {
        const meta = extracao?.metadados && typeof extracao.metadados === "object"
            ? extracao.metadados
            : {};
        const blocosBrutos = Array.isArray(extracao?.blocos) ? extracao.blocos : [];

        const nomePadrao = String(
            overrides.nome ||
            meta.titulo ||
            [meta.tipo_escrito, meta.numero ? `nº ${meta.numero}` : "", meta.ano ? `/${meta.ano}` : ""]
                .filter(Boolean).join(" ").trim() ||
            "Legislação Extraída"
        ).trim();

        const legislacao = gerarSlug(overrides.legislacao || nomePadrao) || "legislacao-extraida";
        const versaoFonte = String(
            overrides.versao_fonte ||
            meta.versao_id ||
            meta.data_ultima_atualizacao ||
            new Date().toISOString().slice(0, 10)
        ).trim();

        const contextoAtual = [];
        const blocos = [];
        const artigos = [];
        let ordemArtigo = 0;

        for (let i = 0; i < blocosBrutos.length; i++) {
            const b = blocosBrutos[i] || {};
            const texto = String(b.texto || "");
            const tipo = String(b.tipo || "texto");
            const ordemBloco = Number.isSafeInteger(b.ordem) ? b.ordem : (i + 1);
            const riscado = Boolean(b.riscado) || /\[TEXTO RISCADO\]/.test(texto);

            if (tipo === "titulo") {
                const linhas = texto
                    .replace(/\[\/?TEXTO RISCADO\]/g, "")
                    .split("\n")
                    .map(l => l.trim())
                    .filter(Boolean);
                const rotuloTitulo = linhas.join(" — ").slice(0, 200);
                if (rotuloTitulo) {
                    if (/^(LIVRO|T[ÍI]TULO|PARTE)\b/i.test(rotuloTitulo)) {
                        contextoAtual.length = 0;
                        contextoAtual.push(rotuloTitulo);
                    } else if (/^(CAP[ÍI]TULO)\b/i.test(rotuloTitulo)) {
                        if (contextoAtual.length > 1) contextoAtual.length = 1;
                        contextoAtual.push(rotuloTitulo);
                    } else if (/^(SE[ÇC][ÃA]O)\b/i.test(rotuloTitulo)) {
                        if (contextoAtual.length > 2) contextoAtual.length = 2;
                        contextoAtual.push(rotuloTitulo);
                    } else if (/^(SUBSE[ÇC][ÃA]O)\b/i.test(rotuloTitulo)) {
                        if (contextoAtual.length > 3) contextoAtual.length = 3;
                        contextoAtual.push(rotuloTitulo);
                    } else {
                        if (contextoAtual.length >= 4) contextoAtual.pop();
                        contextoAtual.push(rotuloTitulo);
                    }
                }
            }

            const ctxSnapshot = [...contextoAtual];
            blocos.push({
                ordem: ordemBloco,
                tipo,
                identificador: String(b.referencia || b.identificador || b.identificador_bloco || ""),
                contexto: ctxSnapshot,
                texto,
                riscado,
                metadados: b.metadados && typeof b.metadados === "object" ? b.metadados : {}
            });

            if (tipo === "artigo") {
                ordemArtigo++;
                const referencia = String(b.referencia || `Art. ${ordemArtigo}`).trim();
                artigos.push({
                    ordem: ordemArtigo,
                    referencia,
                    contexto_hierarquico: ctxSnapshot.join(" > "),
                    texto,
                    texto_estruturado: {
                        texto,
                        ordem_bloco: ordemBloco,
                        riscado
                    }
                });
            }
        }

        return {
            legislacao,
            nome: nomePadrao,
            url_fonte: String(extracao?.urlOriginal || meta.url || extracao?.endpoint || "").trim(),
            versao_fonte: versaoFonte,
            metadados: {
                ...meta,
                validacao_extracao: extracao?.validacao || null,
                endpoint_extracao: extracao?.endpoint || null
            },
            blocos,
            artigos
        };
    }

    /**
     * Preserva integralmente o prompt personalizado do usuário e acrescenta
     * as instruções técnicas de contrato JSON exigidas pelo backend.
     */
    function montarPromptComContrato(tipo, promptUsuario, variaveis = {}) {
        const base = interpolarPrompt(promptUsuario, variaveis).trim();
        let contrato = "";

        if (tipo === "inventario") {
            contrato = [
                "---",
                "CONTRATO TÉCNICO OBRIGATÓRIO DE SAÍDA (JSON):",
                "Retorne EXCLUSIVAMENTE um JSON válido com a estrutura abaixo, sem texto fora do JSON:",
                '{ "dispositivos": [',
                "  {",
                '    "id_artigo": "<UUID exato do artigo fornecido na lista acima>",',
                '    "caminho_dispositivo": "caput | § 1º | parágrafo único | inciso I | § 1º, inciso II, alínea a",',
                '    "referencia_hierarquica": "Contexto > Art. X > caminho",',
                '    "dispositivo_rotulo": "Art. X, caput",',
                '    "ordem_no_artigo": 1,',
                '    "texto_legal": "Texto literal completo do dispositivo",',
                '    "elegibilidade": "elegivel | excluido",',
                '    "justificativa": "Obrigatória se elegibilidade for excluido; null caso contrário"',
                "  }",
                "] }",
                "Regras obrigatórias:",
                "- Use EXATAMENTE os UUIDs de id_artigo fornecidos.",
                "- Desconsidere trechos marcados com [TEXTO RISCADO]...[/TEXTO RISCADO] (marque como excluido se o artigo inteiro estiver revogado/riscado)."
            ].join("\n");
        } else if (tipo === "geracao") {
            contrato = [
                "---",
                "CONTRATO TÉCNICO OBRIGATÓRIO DE SAÍDA (JSON):",
                "Retorne EXCLUSIVAMENTE um array JSON válido (ou objeto { \"questoes\": [...] }), onde cada item segue exatamente:",
                "[",
                "  {",
                '    "chave_canonica": "<chave_canonica exata fornecida para o dispositivo>",',
                '    "questao": {',
                '      "id": 1,',
                `      "legislacao": "${variaveis.slug || ""}",`,
                `      "nome_lei": "${String(variaveis.nome_lei || "").replace(/"/g, '\\"')}",`,
                '      "bloco": "Título / Bloco da legislação",',
                '      "tema": "Tema específico do dispositivo",',
                '      "dispositivo": "Art. X, caput",',
                '      "afirmativa": "Assertiva objetiva estilo Certo/Errado",',
                '      "gabarito": true,',
                '      "explicacao": "Justificativa clara baseada na lei seca",',
                '      "texto_legal": "Texto literal do dispositivo"',
                "    }",
                "  }",
                "]",
                "Regras obrigatórias:",
                "- Preserve EXATAMENTE cada chave_canonica fornecida (1 questão por dispositivo, sem duplicar chave_canonica).",
                "- O objeto questao deve conter APENAS os 10 campos listados acima (nenhum campo extra e nenhum campo faltante).",
                "- id deve ser inteiro positivo (1, 2, 3...) e gabarito deve ser booleano (true ou false)."
            ].join("\n");
        } else if (tipo === "auditoria") {
            contrato = [
                "---",
                "CONTRATO TÉCNICO OBRIGATÓRIO DE SAÍDA (JSON):",
                "Retorne EXCLUSIVAMENTE um JSON válido com a estrutura abaixo:",
                "{",
                '  "resumo": "Síntese geral da auditoria jurídica",',
                '  "aprovadas": 0,',
                '  "com_ressalvas": 0,',
                '  "achados": [',
                "    {",
                '      "indice": 1,',
                '      "dispositivo": "Art. X",',
                '      "severidade": "alta | media | baixa | ok",',
                '      "problema": "Descrição objetiva de eventual imprecisão ou divergência com o texto legal",',
                '      "sugestao": "Sugestão de ajuste ou confirmação de conformidade"',
                "    }",
                "  ]",
                "}"
            ].join("\n");
        }

        return contrato ? `${base}\n\n${contrato}` : base;
    }

    /**
     * Camada de comunicação com a ponte Tampermonkey (Gemini Web + Extrator).
     * Protocolo: window.postMessage com namespace "lei-seca-ponte-v1".
     * Suporta injeção de adaptador simulado para testes automatizados.
     */
    function criarPonteTampermonkey(opcoes = {}) {
        const canal = opcoes.canal || (typeof window !== "undefined" ? window : null);
        const adaptador = opcoes.adaptadorSimulado || null;
        const pendentes = new Map(); // requestId -> { resolve, reject, timer, cancelada, concluida }
        const concluidas = new Set(); // deduplicação de respostas duplicadas/atrasadas
        let statusAtual = "desconhecido";
        let onStatusCb = typeof opcoes.onStatus === "function" ? opcoes.onStatus : null;

        function notificarStatus(novoStatus) {
            statusAtual = novoStatus;
            if (onStatusCb) {
                try { onStatusCb(novoStatus); } catch {}
            }
        }

        function finalizarSolicitacao(requestId, tipo, payload) {
            if (concluidas.has(requestId)) {
                return { ignorada: true, motivo: "duplicada_ou_atrasada" };
            }
            const entry = pendentes.get(requestId);
            if (!entry || entry.cancelada || entry.concluida) {
                concluidas.add(requestId);
                return { ignorada: true, motivo: "cancelada_ou_expirada" };
            }
            entry.concluida = true;
            clearTimeout(entry.timer);
            pendentes.delete(requestId);
            concluidas.add(requestId);
            notificarStatus("ocioso");
            if (tipo === "erro") {
                entry.reject(new Error(payload?.erro || "Erro na ponte Tampermonkey"));
            } else {
                entry.resolve(payload);
            }
            return { ignorada: false };
        }

        function onMessage(ev) {
            const msg = ev?.data;
            if (!msg || msg.namespace !== "lei-seca-ponte-v1" || msg.direcao !== "ponte->site") {
                return;
            }
            if (msg.tipo === "PONG" || msg.tipo === "EXTRACAO_RESULTADO" || msg.tipo === "GERACAO_RESULTADO") {
                const resultado = finalizarSolicitacao(
                    msg.requestId, "ok", msg.payload
                );

                if (msg.tipo === "GERACAO_RESULTADO") {
                    console.log(
                        "[LEI SECA][FRONTEND] Resposta recebida",
                        {
                            requestId: msg.requestId,
                            resultado
                        }
                    );

                    if (!resultado.ignorada ||
                        resultado.motivo === "duplicada_ou_atrasada") {
                        canal.postMessage({
                            namespace: "lei-seca-ponte-v1",
                            direcao: "site->ponte",
                            tipo: "CONFIRMAR_RESPOSTA",
                            requestId: msg.requestId
                        }, canal.location?.origin || "*");
                    }
                }
            } else if (msg.tipo === "ERRO") {
                finalizarSolicitacao(msg.requestId, "erro", msg.payload);
            } else if (msg.tipo === "STATUS") {
                notificarStatus(msg.payload?.status || statusAtual);
            }
        }

        if (canal && typeof canal.addEventListener === "function" && !adaptador) {
            canal.addEventListener("message", onMessage);
        }

        function enviar(tipo, payload, timeoutMs = 180000, signal = null) {
            const requestId = payload.requestId || (
                typeof crypto !== "undefined" && crypto.randomUUID
                    ? crypto.randomUUID()
                    : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`
            );

            if (signal?.aborted) {
                concluidas.add(requestId);
                return Promise.reject(new Error("Solicitação cancelada pelo usuário."));
            }

            return new Promise((resolve, reject) => {
                const onAbort = () => {
                    cancelar(requestId);
                };

                const limparSignal = () => {
                    if (signal) signal.removeEventListener("abort", onAbort);
                };

                const timer = setTimeout(() => {
                    const entry = pendentes.get(requestId);
                    if (entry && !entry.concluida) {
                        entry.cancelada = true;
                        limparSignal();
                        pendentes.delete(requestId);
                        concluidas.add(requestId);
                        notificarStatus("timeout");
                        if (canal && typeof canal.postMessage === "function" && !adaptador) {
                            canal.postMessage({
                                namespace: "lei-seca-ponte-v1",
                                direcao: "site->ponte",
                                tipo: "CANCELAR",
                                requestId
                            }, canal.location?.origin || "*");
                        }
                        reject(new Error(`Timeout na ponte Tampermonkey (${timeoutMs}ms) para ${tipo}.`));
                    }
                }, timeoutMs + (
                    tipo === "GERAR_COM_GEMINI" ? 60000 : 0
                ));

                if (signal) {
                    signal.addEventListener("abort", onAbort, { once: true });
                }

                pendentes.set(requestId, {
                    resolve: (val) => { limparSignal(); resolve(val); },
                    reject: (err) => { limparSignal(); reject(err); },
                    timer,
                    cancelada: false,
                    concluida: false
                });
                notificarStatus(tipo === "PING" ? "verificando" : "aguardando_ponte");

                if (adaptador) {
                    Promise.resolve(adaptador.enviar({
                        namespace: "lei-seca-ponte-v1",
                        direcao: "site->ponte",
                        tipo,
                        requestId,
                        payload
                    }, (resposta) => {
                        if (resposta?.erro) {
                            return finalizarSolicitacao(requestId, "erro", resposta);
                        }
                        return finalizarSolicitacao(requestId, "ok", resposta);
                    })).catch(err => finalizarSolicitacao(requestId, "erro", { erro: err.message }));
                    return;
                }

                if (canal && typeof canal.postMessage === "function") {
                    canal.postMessage({
                        namespace: "lei-seca-ponte-v1",
                        direcao: "site->ponte",
                        tipo,
                        requestId,
                        payload
                    }, canal.location?.origin || "*");
                } else {
                    finalizarSolicitacao(requestId, "erro", { erro: "Canal de comunicação indisponível." });
                }
            });
        }

        function cancelar(requestId) {
            const entry = pendentes.get(requestId);
            if (entry) {
                entry.cancelada = true;
                clearTimeout(entry.timer);
                pendentes.delete(requestId);
                concluidas.add(requestId);
                notificarStatus("cancelado");
                entry.reject(new Error("Solicitação cancelada pelo usuário."));
            }
            if (adaptador && typeof adaptador.cancelar === "function") {
                try { adaptador.cancelar(requestId); } catch {}
            }
            if (canal && typeof canal.postMessage === "function" && !adaptador) {
                canal.postMessage({
                    namespace: "lei-seca-ponte-v1",
                    direcao: "site->ponte",
                    tipo: "CANCELAR",
                    requestId
                }, canal.location?.origin || "*");
            }
        }

        return {
            obterStatus: () => statusAtual,
            setOnStatus: (fn) => { onStatusCb = typeof fn === "function" ? fn : null; },
            verificarDisponibilidade: (timeoutMs = 2000) =>
                enviar("PING", {}, timeoutMs)
                    .then(r => ({ disponivel: true, versao: r?.versao || "desconhecida", extrator: Boolean(r?.extrator) }))
                    .catch(() => ({ disponivel: false, versao: null, extrator: false })),
            solicitarExtracao: ({ url, requestId, timeoutMs = 60000, signal = null }) =>
                enviar("EXTRAIR_LEGISLACAO", { url, requestId }, timeoutMs, signal),
            solicitarGeracao: ({ idLote, tipo, prompt, requestId, timeoutMs = TIMEOUT_GERACAO_PADRAO, signal = null }) =>
                enviar("GERAR_COM_GEMINI", { idLote, tipo, prompt, requestId, timeoutMs }, timeoutMs, signal),
            cancelar,
            _receberRespostaExterna: finalizarSolicitacao
        };
    }

    /**
     * Cliente de API e Gerenciador de Estado do Gerador (testável em Node.js e Browser).
     */
    function criarControladorGerador(opcoes = {}) {
        const apiBase = opcoes.apiBase ?? "/api";
        const fetcher = opcoes.fetcher || (typeof fetch !== "undefined" ? fetch.bind(globalThis) : null);
        const storage = opcoes.storage || (typeof localStorage !== "undefined" ? localStorage : {
            _m: new Map(),
            getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
            setItem(k, v) { this._m.set(k, String(v)); },
            removeItem(k) { this._m.delete(k); }
        });
        const ponte = opcoes.ponte || criarPonteTampermonkey();

        async function req(path, method = "GET", body = null, extraHeaders = {}) {
            const headers = { "Accept": "application/json", ...extraHeaders };
            if (body !== null) headers["Content-Type"] = "application/json";

            const r = await fetcher(apiBase + path, {
                method,
                headers,
                body: body === null ? undefined : JSON.stringify(body),
                credentials: "same-origin",
                cache: "no-store"
            });

            const data = await r.json();
            if (!r.ok) {
                const err = new Error(data?.erro || `Erro HTTP ${r.status}`);
                err.status = r.status;
                err.dados = data;
                throw err;
            }
            return data;
        }

        function lerPrompts() {
            try {
                const salvo = JSON.parse(storage.getItem(STORAGE_PROMPTS) || "null");
                return { ...PROMPTS_PADRAO, ...(salvo || {}) };
            } catch {
                return { ...PROMPTS_PADRAO };
            }
        }

        function salvarPrompts(prompts) {
            const merged = { ...PROMPTS_PADRAO, ...prompts };
            storage.setItem(STORAGE_PROMPTS, JSON.stringify(merged));
            return merged;
        }

        function restaurarPrompts() {
            storage.removeItem(STORAGE_PROMPTS);
            return { ...PROMPTS_PADRAO };
        }

        function lerConfigFluxo() {
            try {
                const salvo = JSON.parse(storage.getItem(STORAGE_CONFIG_FLUXO) || "null");
                return validarConfigFluxo(salvo || {});
            } catch {
                return { ...CONFIG_FLUXO_PADRAO };
            }
        }

        function salvarConfigFluxo(cfg) {
            const validada = validarConfigFluxo(cfg);
            storage.setItem(STORAGE_CONFIG_FLUXO, JSON.stringify(validada));
            return validada;
        }

        function restaurarConfigFluxo() {
            storage.removeItem(STORAGE_CONFIG_FLUXO);
            return { ...CONFIG_FLUXO_PADRAO };
        }

        function lerAuditoriasLocais() {
            try {
                return JSON.parse(storage.getItem(STORAGE_AUDITORIAS) || "{}") || {};
            } catch {
                return {};
            }
        }

        function lerAuditoriaLocal(idLote) {
            return lerAuditoriasLocais()[idLote] || null;
        }

        function salvarAuditoriaLocal(idLote, dados) {
            const todas = lerAuditoriasLocais();
            todas[idLote] = dados;
            storage.setItem(STORAGE_AUDITORIAS, JSON.stringify(todas));
            return dados;
        }

        function lerFilaRespostasLocais() {
            try {
                return JSON.parse(storage.getItem(STORAGE_FILA_RESPOSTAS) || "[]");
            } catch {
                return [];
            }
        }

        function salvarFilaRespostasLocais(fila) {
            storage.setItem(STORAGE_FILA_RESPOSTAS, JSON.stringify(fila));
        }

        /**
         * Persiste resposta da IA imediatamente no backend.
         * Em caso de falha de rede/conexão, guarda cópia local recuperável até confirmação.
         */
        async function persistirRespostaComFallback(idLote, payload) {
            try {
                const res = await req(`/gerador/lotes/${idLote}/resposta`, "POST", payload);
                // Remove da fila local se existia
                const fila = lerFilaRespostasLocais().filter(item => item.idLote !== idLote);
                salvarFilaRespostasLocais(fila);
                return { sincronizado: true, resposta: res };
            } catch (err) {
                // Se foi erro 422 (JSON inválido), o backend JÁ persistiu a resposta bruta!
                if (err.status === 422 && err.dados?.resposta_persistida) {
                    return { sincronizado: true, invalida: true, erro: err.message, dados: err.dados };
                }
                // Falha de rede ou 5xx -> guarda cópia local recuperável
                const fila = lerFilaRespostasLocais().filter(item => item.idLote !== idLote);
                fila.push({
                    idLote,
                    payload,
                    salvoEm: new Date().toISOString(),
                    ultimoErro: err.message
                });
                salvarFilaRespostasLocais(fila);
                return { sincronizado: false, salvoLocalmente: true, erro: err.message };
            }
        }

        async function sincronizarFilaLocal() {
            const fila = lerFilaRespostasLocais();
            const resultados = [];
            for (const item of fila) {
                const r = await persistirRespostaComFallback(item.idLote, item.payload);
                resultados.push({ idLote: item.idLote, ...r });
            }
            return resultados;
        }

        return {
            ponte,
            req,
            lerPrompts,
            salvarPrompts,
            restaurarPrompts,
            lerConfigFluxo,
            salvarConfigFluxo,
            restaurarConfigFluxo,
            lerAuditoriaLocal,
            salvarAuditoriaLocal,
            interpolarPrompt,
            gerarSlug,
            calcularPercentualConclusao,
            dividirEmLotesDeDispositivos,
            lerFilaRespostasLocais,
            persistirRespostaComFallback,
            sincronizarFilaLocal,
            salvarUltimaFonte: (idFonte) => storage.setItem(STORAGE_ULTIMA_FONTE, idFonte || ""),
            lerUltimaFonte: () => storage.getItem(STORAGE_ULTIMA_FONTE) || "",

            // Operações de API /gerador/
            cadastrarFonte: (payload) => req("/gerador/fontes", "POST", payload),
            listarFontes: (incluirIncompletas = false) =>
                req(`/gerador/fontes${incluirIncompletas ? "?incluir_incompletas=1" : ""}`),
            obterFonte: (idFonte, incluirBlocos = false) =>
                req(`/gerador/fontes/${idFonte}${incluirBlocos ? "?incluir_blocos=1" : ""}`),
            listarArtigos: (idFonte, filtros = {}) => {
                const qs = new URLSearchParams();
                if (filtros.estado) qs.set("estado", filtros.estado);
                if (filtros.ordem_inicio != null) qs.set("ordem_inicio", String(filtros.ordem_inicio));
                if (filtros.ordem_fim != null) qs.set("ordem_fim", String(filtros.ordem_fim));
                const s = qs.toString();
                return req(`/gerador/fontes/${idFonte}/artigos${s ? "?" + s : ""}`);
            },
            obterProgresso: (idFonte) => req(`/gerador/fontes/${idFonte}/progresso`),
            iniciarExecucao: (idFonte, { id_execucao, ttl_ms } = {}) =>
                req(`/gerador/fontes/${idFonte}/execucao/iniciar`, "POST", { id_execucao, ttl_ms }),
            heartbeatExecucao: (idFonte, { id_execucao, ttl_ms } = {}) =>
                req(`/gerador/fontes/${idFonte}/execucao/heartbeat`, "POST", { id_execucao, ttl_ms }),
            encerrarExecucao: (idFonte, { id_execucao, reconciliar = true } = {}) =>
                req(`/gerador/fontes/${idFonte}/execucao/encerrar`, "POST", { id_execucao, reconciliar }),
            obterResumoRecuperacao: (idFonte) =>
                req(`/gerador/fontes/${idFonte}/recuperacao/resumo`),
            recuperarProcessamentoInterrompido: (idFonte, { forcar = false } = {}) =>
                req(`/gerador/fontes/${idFonte}/recuperar`, "POST", { forcar }),
            obterResumoImportacaoGlobal: (idFonte) =>
                req(`/gerador/fontes/${idFonte}/importacao-global/resumo`),
            marcarArtigoSemQuestoes: (idArtigo, justificativa) =>
                req(`/gerador/artigos/${idArtigo}/sem-questoes`, "POST", { justificativa }),
            listarDispositivos: (idArtigo) => req(`/gerador/artigos/${idArtigo}/dispositivos`),
            classificarDispositivo: (idDispositivo, elegibilidade, justificativa = null) =>
                req(`/gerador/dispositivos/${idDispositivo}/classificar`, "POST", { elegibilidade, justificativa }),
            resolverAmbiguidade: (idDispositivo, acao, justificativa) =>
                req(`/gerador/dispositivos/${idDispositivo}/resolver-ambiguidade`, "POST", { acao, justificativa }),
            importarDispositivo: (idDispositivo, { novasLegislacoesAprovadas, chaveIdempotencia } = {}) =>
                req(`/gerador/dispositivos/${idDispositivo}/importar`, "POST", {
                    novas_legislacoes_aprovadas: novasLegislacoesAprovadas,
                    chave_idempotencia: chaveIdempotencia
                }, chaveIdempotencia ? { "Idempotency-Key": chaveIdempotencia } : {}),
            criarLote: (payload) => req("/gerador/lotes", "POST", payload),
            listarLotes: (idFonte, pendentes = false) => {
                const qs = new URLSearchParams();
                if (idFonte) qs.set("id_fonte", idFonte);
                if (pendentes) qs.set("pendentes", "1");
                return req(`/gerador/lotes?${qs.toString()}`);
            },
            obterLote: (idLote) => req(`/gerador/lotes/${idLote}`),
            registrarInventario: (idLote, dispositivos) =>
                req(`/gerador/lotes/${idLote}/inventario`, "POST", { dispositivos }),
            validarLote: (idLote) => req(`/gerador/lotes/${idLote}/validar`, "POST", {}),
            importarLote: (idLote, { novasLegislacoesAprovadas, chaveIdempotencia, ignorarJaImportados = false } = {}) =>
                req(`/gerador/lotes/${idLote}/importar`, "POST", {
                    novas_legislacoes_aprovadas: novasLegislacoesAprovadas,
                    chave_idempotencia: chaveIdempotencia,
                    ignorar_ja_importados: ignorarJaImportados
                }, chaveIdempotencia ? { "Idempotency-Key": chaveIdempotencia } : {}),
            executarImportacaoGlobal: async (idFonte, { onProgresso = () => {} } = {}) => {
                const resumo = await req(`/gerador/fontes/${idFonte}/importacao-global/resumo`);
                const lotes = resumo.lotes || [];
                const avulsos = resumo.dispositivos_avulsos_ids || [];
                const totalEtapas = lotes.length + avulsos.length;
                const consolidado = {
                    ok: true,
                    total_lotes: lotes.length,
                    lotes_importados: 0,
                    dispositivos_avulsos_importados: 0,
                    total_inseridas: 0,
                    total_duplicadas: 0,
                    falhas: [],
                    parcial: false
                };

                let etapaAtual = 0;
                for (const l of lotes) {
                    etapaAtual++;
                    onProgresso({
                        etapaAtual,
                        totalEtapas,
                        percentual: totalEtapas > 0 ? Math.round((etapaAtual / totalEtapas) * 100) : 100,
                        mensagem: `Importando lote ${l.id.slice(0, 8)} (${etapaAtual}/${totalEtapas})...`
                    });
                    try {
                        const r = await req(`/gerador/lotes/${l.id}/importar`, "POST", {
                            chave_idempotencia: l.chave_idempotencia || `global-${l.id}`,
                            ignorar_ja_importados: true
                        }, { "Idempotency-Key": l.chave_idempotencia || `global-${l.id}` });
                        consolidado.lotes_importados++;
                        consolidado.total_inseridas += Number(r.total_inseridas || r.inseridas || 0);
                        consolidado.total_duplicadas += Number(r.total_duplicadas || r.duplicadas || 0);
                    } catch (err) {
                        consolidado.falhas.push({ tipo: "lote", id: l.id, erro: err.message || String(err) });
                    }
                }

                for (const idDisp of avulsos) {
                    etapaAtual++;
                    onProgresso({
                        etapaAtual,
                        totalEtapas,
                        percentual: totalEtapas > 0 ? Math.round((etapaAtual / totalEtapas) * 100) : 100,
                        mensagem: `Importando dispositivo aprovado ${idDisp.slice(0, 8)} (${etapaAtual}/${totalEtapas})...`
                    });
                    try {
                        const r = await req(`/gerador/dispositivos/${idDisp}/importar`, "POST", {
                            chave_idempotencia: `global-disp-${idDisp}`
                        }, { "Idempotency-Key": `global-disp-${idDisp}` });
                        consolidado.dispositivos_avulsos_importados++;
                        consolidado.total_inseridas += Number(r.total_inseridas || r.inseridas || 0);
                        consolidado.total_duplicadas += Number(r.total_duplicadas || r.duplicadas || 0);
                    } catch (err) {
                        consolidado.falhas.push({ tipo: "dispositivo", id: idDisp, erro: err.message || String(err) });
                    }
                }

                consolidado.parcial = consolidado.falhas.length > 0;
                consolidado.ok = consolidado.falhas.length === 0;
                return consolidado;
            },
            recuperarLote: (idLote, acao = "retomar") =>
                req(`/gerador/lotes/${idLote}/recuperar`, "POST", { acao }),
            desfazerImportacao: (idImportacao) =>
                req(`/banco/importacoes/${idImportacao}/desfazer`, "POST", {})
        };
    }

    /**
     * Inicializador de Interface DOM (executado no browser dentro de index.html).
     */
    function criarUIGerador() {
        const ctrl = criarControladorGerador();
        let aoAtualizarBanco = async () => {};
        let fonteAtualId = "";
        let fonteAtualObj = null;
        let fontesCache = [];
        let artigosAtuais = [];
        let selecionados = new Set(); // UUIDs dos artigos selecionados
        let loteAtual = null;
        let extracaoAtual = null;
        let auditoriaAtual = null;
        let execucaoAtiva = null; // { cancelada, requestId }

        const $ = id => document.getElementById(id);

        function setStatus(msg, isErro = false) {
            const el = $("ger-status");
            if (!el) return;
            el.textContent = msg;
            el.style.color = isErro ? "var(--red, #c53c49)" : "";
        }

        const CORES_ESTADO_EXECUCAO = {
            processando: "var(--blue, #2563eb)",
            aguardando_importacao: "var(--orange, #d97706)",
            importando: "var(--blue, #0284c7)",
            importacao_concluida: "var(--green, #16a34a)",
            pausado: "var(--orange, #d97706)",
            cancelado: "var(--border, #64748b)",
            erro: "var(--red, #dc2626)"
        };

        function inferirEstadoVisual(etapaTxt = "", estadoFluxo = null) {
            if (estadoFluxo?.cancelado) return "cancelado";
            if (estadoFluxo?.pausado) return "pausado";
            const t = String(etapaTxt || estadoFluxo?.etapa || "").toLowerCase();
            if (/importa[çc][ãa]o conclu[íi]da/.test(t)) return "importacao_concluida";
            if (/importando/.test(t)) return "importando";
            if (/aguardando revis|aguardando importa/.test(t)) return "aguardando_importacao";
            if (/pausad/.test(t)) return "pausado";
            if (/cancelad/.test(t)) return "cancelado";
            if (/erro|falha/.test(t)) return "erro";
            return "processando";
        }

        function atualizarPainelExecucao({ visivel, etapa, gemini, progresso, estadoFluxo, estadoVisual, percentual } = {}) {
            const box = $("ger-execucao-box");
            if (!box) return;
            if (visivel === false) {
                box.hidden = true;
                return;
            }
            box.hidden = false;

            const tipoVisual = estadoVisual || inferirEstadoVisual(etapa, estadoFluxo);
            box.dataset.estado = tipoVisual;
            box.style.borderColor = CORES_ESTADO_EXECUCAO[tipoVisual] || CORES_ESTADO_EXECUCAO.processando;

            const btnPausar = $("ger-btn-pausar-execucao");
            const btnRetomar = $("ger-btn-retomar-execucao");
            const btnCancelar = $("ger-btn-cancelar-execucao");
            const btnReproc = $("ger-btn-reprocessar-pendencias");
            const concluidoOuParado = ["importacao_concluida", "aguardando_importacao", "cancelado", "erro"].includes(tipoVisual);
            if (btnPausar) btnPausar.disabled = tipoVisual !== "processando";
            if (btnRetomar) btnRetomar.disabled = tipoVisual !== "pausado";
            if (btnCancelar) btnCancelar.disabled = !["processando", "pausado"].includes(tipoVisual);
            if (btnReproc) btnReproc.disabled = ["processando", "importando", "importacao_concluida"].includes(tipoVisual);
            if (concluidoOuParado && gemini === undefined && $("ger-exec-gemini") && tipoVisual === "importacao_concluida") {
                $("ger-exec-gemini").textContent = "";
            }

            if (estadoFluxo) {
                const seg = Math.floor((estadoFluxo.tempoDecorridoMs || 0) / 1000);
                const min = Math.floor(seg / 60);
                const tempoFmt = `${min}m ${seg % 60}s`;
                if ($("ger-exec-etapa")) {
                    $("ger-exec-etapa").textContent = `${estadoFluxo.legislacao} — ${estadoFluxo.etapa} (Lote: ${estadoFluxo.loteAtual})`;
                }
                if ($("ger-exec-barra")) {
                    $("ger-exec-barra").value = estadoFluxo.percentual || 0;
                }
                if ($("ger-exec-progresso")) {
                    $("ger-exec-progresso").textContent =
                        `Artigos: ${estadoFluxo.artigosInventariados}/${estadoFluxo.artigosTotais} (restantes: ${estadoFluxo.artigosRestantes}) | ` +
                        `Dispositivos: ${estadoFluxo.dispositivosProcessados}/${estadoFluxo.dispositivosIdentificados} | ` +
                        `Questões: ${estadoFluxo.questoesGeradas} (aprov.: ${estadoFluxo.questoesAprovadas}, reprov.: ${estadoFluxo.questoesReprovadas}) | ` +
                        `Tempo: ${tempoFmt} | Última atividade: ${estadoFluxo.ultimaAtividade}`;
                }
                return;
            }
            if (percentual !== undefined && $("ger-exec-barra")) {
                $("ger-exec-barra").value = percentual;
            }
            if (etapa !== undefined && $("ger-exec-etapa")) {
                $("ger-exec-etapa").textContent = etapa;
            }
            if (gemini !== undefined && $("ger-exec-gemini")) {
                $("ger-exec-gemini").textContent = gemini;
            }
            if (progresso !== undefined && $("ger-exec-progresso")) {
                $("ger-exec-progresso").textContent = progresso;
            }
        }

        let fluxoCtrl = null;

        function sincronizarPainelExecucaoComProgresso(prog, { forcarExibir = false, parcial = false, falhas = [] } = {}) {
            const box = $("ger-execucao-box");
            if (!box || !prog) return;
            const estadoMaq = fluxoCtrl?.obterEstado?.()?.estado || "ocioso";
            if (["executando", "pausando", "pausado", "cancelando"].includes(estadoMaq)) return;

            const cd = prog.contadores_dispositivos || {};
            const aguardando = Number(cd.aguardando_importacao || 0);
            const importados = Number(cd.importados || 0);
            const nomeLei = prog.fonte?.nome || fonteAtualObj?.nome || fonteAtualId;

            if (!forcarExibir && box.hidden) return;

            if (parcial || falhas.length > 0) {
                atualizarPainelExecucao({
                    visivel: true,
                    estadoVisual: "aguardando_importacao",
                    etapa: `${nomeLei} — Importação parcial (${aguardando} pendente(s))`,
                    percentual: 100,
                    gemini: falhas.length ? `${falhas.length} falha(s) parcial(is) durante a importação.` : "",
                    progresso: `Importadas no D1: ${importados} | Aguardando importação: ${aguardando}.`
                });
            } else if (aguardando === 0 && importados > 0) {
                atualizarPainelExecucao({
                    visivel: true,
                    estadoVisual: "importacao_concluida",
                    etapa: `${nomeLei} — Importação concluída com sucesso`,
                    percentual: 100,
                    gemini: "Nenhuma questão aprovada aguardando importação.",
                    progresso: `Total importado no D1: ${importados} questão(ões).`
                });
            } else if (aguardando > 0) {
                atualizarPainelExecucao({
                    visivel: true,
                    estadoVisual: "aguardando_importacao",
                    etapa: `${nomeLei} — Aguardando importação`,
                    percentual: 100,
                    gemini: `${aguardando} questão(ões) aprovada(s) pronta(s) para confirmação manual.`,
                    progresso: `Importadas no D1: ${importados} | Aguardando importação: ${aguardando}.`
                });
            }
        }

        ctrl.ponte.setOnStatus((st) => {
            if (execucaoAtiva && $("ger-exec-gemini")) {
                $("ger-exec-gemini").textContent = `Gemini: ${st}`;
            }
        });

        function esc(str) {
            return String(str ?? "")
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;");
        }

        function criarRequestId() {
            return typeof crypto !== "undefined" && crypto.randomUUID
                ? crypto.randomUUID()
                : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        }

        async function enviarAoGeminiSequencial({ idLote, tipo, prompt }) {
            if (execucaoAtiva?.cancelada) {
                throw new Error("Execução cancelada pelo usuário.");
            }
            const requestId = criarRequestId();
            if (execucaoAtiva) execucaoAtiva.requestId = requestId;
            return await ctrl.ponte.solicitarGeracao({
                idLote,
                tipo,
                prompt,
                requestId,
                timeoutMs: TIMEOUT_GERACAO_PADRAO
            });
        }

        async function atualizarStatusPonte() {
            const el = $("ger-ponte-status");
            if (!el) return;
            el.textContent = "Verificando ponte Tampermonkey...";
            const info = await ctrl.ponte.verificarDisponibilidade(1500);
            el.textContent = info.disponivel
                ? `Ponte conectada (v${info.versao})`
                : "Ponte Tampermonkey não detectada (modo manual disponível)";
        }

        function renderizarPreviaExtracao() {
            const box = $("ger-extracao-previa");
            if (!box) return;
            if (!extracaoAtual) {
                box.hidden = true;
                return;
            }
            const adaptado = adaptarExtracaoParaFonte(extracaoAtual);
            const v = extracaoAtual.validacao || {};
            const meta = extracaoAtual.metadados || {};
            const resumo = $("ger-extracao-resumo");
            if (resumo) {
                resumo.innerHTML = `
                    <strong>Extração concluída:</strong> ${esc(adaptado.nome)}<br>
                    Blocos: <strong>${adaptado.blocos.length}</strong> · Artigos: <strong>${adaptado.artigos.length}</strong> ·
                    Blocos com texto riscado: <strong>${v.blocos_com_texto_riscado ?? 0}</strong> ·
                    Integridade textual: <strong>${v.integridade_textual ? "OK" : "Falha"}</strong> ·
                    Validação: <strong>${v.aprovado ? "Aprovada" : "Reprovada"}</strong>
                    ${meta.ementa ? `<br><span>Ementa: ${esc(String(meta.ementa).slice(0, 220))}</span>` : ""}
                `;
            }
            if ($("ger-cad-nome")) $("ger-cad-nome").value = adaptado.nome;
            if ($("ger-cad-slug")) $("ger-cad-slug").value = adaptado.legislacao;
            if ($("ger-cad-versao")) $("ger-cad-versao").value = adaptado.versao_fonte;
            box.hidden = false;
        }

        async function carregarFontes(selecionarId = "") {
            try {
                const incluir = Boolean($("ger-incluir-incompletas")?.checked);
                const res = await ctrl.listarFontes(incluir);
                fontesCache = res.fontes || [];
                const sel = $("ger-fonte-select");
                if (!sel) return;
                const alvo = selecionarId || fonteAtualId || ctrl.lerUltimaFonte();
                sel.innerHTML = `<option value="">Selecione uma legislação...</option>` +
                    fontesCache.map(f =>
                        `<option value="${esc(f.id)}">${esc(f.nome)} (${esc(f.legislacao)} · ${esc(f.versao_fonte)}) [${esc(f.estado_cadastro)}]</option>`
                    ).join("");
                if (alvo && fontesCache.some(f => f.id === alvo)) {
                    sel.value = alvo;
                    await selecionarFonte(alvo);
                }
            } catch (err) {
                setStatus("Erro ao carregar fontes: " + err.message, true);
            }
        }

        async function selecionarFonte(idFonte) {
            fonteAtualId = idFonte;
            fonteAtualObj = fontesCache.find(f => f.id === idFonte) || null;
            ctrl.salvarUltimaFonte(idFonte);
            selecionados.clear();
            loteAtual = null;
            auditoriaAtual = null;
            if ($("ger-lote-ativo")) $("ger-lote-ativo").hidden = true;
            fecharModalDispositivos();
            if (!idFonte) return;
            await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes()]);
        }

        async function carregarProgresso() {
            if (!fonteAtualId) return;
            const prog = await ctrl.obterProgresso(fonteAtualId);
            if (prog?.fonte) {
                fonteAtualObj = { ...(fonteAtualObj || {}), ...prog.fonte };
            }
            const pct = ctrl.calcularPercentualConclusao(prog);
            const ra = prog.resumo_artigos || {};
            const cd = prog.contadores_dispositivos || {};
            const rd = prog.resumo_dispositivos || {};
            const procAtivo = ra.processando_ativo ?? (prog.execucao_ativa ? (ra.processando || 0) : 0);
            const procInterrompido = ra.processando_interrompido ?? (prog.execucao_ativa ? 0 : (ra.processando || 0));

            const box = $("ger-progresso-box");
            if (box) {
                box.innerHTML = `
                    <div class="row" style="flex-wrap:wrap;gap:10px;margin-bottom:8px">
                        <strong>Progresso real (D1): ${pct}%</strong>
                        <span class="muted" style="font-size:12px">
                            Total de artigos: <strong>${prog.fonte.total_artigos}</strong> |
                            Pendentes: <strong>${ra.pendente || 0}</strong> |
                            Processamento ativo: <strong>${procAtivo}</strong> |
                            Processamento interrompido: <strong style="color:${procInterrompido > 0 ? "var(--orange, #d97706)" : "inherit"}">${procInterrompido}</strong> |
                            Inventariados: <strong>${ra.inventariados || 0}</strong> |
                            Com questões geradas: <strong>${ra.gerado || 0}</strong> |
                            Validados: <strong>${ra.validado || 0}</strong> |
                            Importados: <strong>${ra.importado || 0}</strong> |
                            Com erro: <strong>${ra.erro || 0}</strong> |
                            Concluídos sem questões: <strong>${ra.concluido_sem_questoes || 0}</strong>
                        </span>
                    </div>
                    <progress max="100" value="${pct}" style="width:100%;margin-bottom:8px"></progress>
                    <div class="muted" style="font-size:12px">
                        <strong>Dispositivos / Questões:</strong>
                        Inventariados: <strong>${cd.inventariados ?? ((rd.pendente || 0) + (rd.gerado || 0) + (rd.aprovado || 0) + (rd.importado || 0) + (rd.excluido || 0) + (rd.ambiguo || 0) + (rd.erro || 0))}</strong> |
                        Elegíveis: <strong>${cd.elegiveis ?? 0}</strong> |
                        Gerados: <strong>${cd.gerados ?? 0}</strong> |
                        Aprovados: <strong>${cd.aprovados ?? (rd.aprovado || 0)}</strong> |
                        Reprovados: <strong>${cd.reprovados ?? (rd.erro || 0)}</strong> |
                        Aguardando importação: <strong>${cd.aguardando_importacao ?? (rd.aprovado || 0)}</strong> |
                        Importados: <strong>${cd.importados ?? (rd.importado || 0)}</strong>
                        ${prog.proximo_artigo_pendente ? ` · Próximo pendente: <strong>${esc(prog.proximo_artigo_pendente.referencia)}</strong>` : " · Todos os artigos concluídos!"}
                    </div>
                `;
            }

            const banner = $("ger-banner-interrompido");
            const bannerMsg = $("ger-banner-interrompido-msg");
            if (banner && bannerMsg) {
                if (procInterrompido > 0) {
                    banner.hidden = false;
                    bannerMsg.innerHTML = `<strong>⚠ ${procInterrompido} artigo(s) com processamento interrompido detectado(s) no D1.</strong> Você pode recuperar o estado real sem perder inventários ou questões já salvas.`;
                } else {
                    banner.hidden = true;
                }
            }
            sincronizarPainelExecucaoComProgresso(prog);
            return prog;
        }

        async function carregarArtigos() {
            if (!fonteAtualId) return;
            const estado = $("ger-filtro-estado")?.value || "";
            const res = await ctrl.listarArtigos(fonteAtualId, { estado });
            artigosAtuais = res.artigos || [];
            renderizarArtigos();
        }

        function renderizarArtigos() {
            const tbody = $("ger-artigos-body");
            if (!tbody) return;
            if (!artigosAtuais.length) {
                tbody.innerHTML = `<tr><td colspan="6" class="muted">Nenhum artigo encontrado.</td></tr>`;
                return;
            }
            tbody.innerHTML = artigosAtuais.map(a => `
                <tr>
                    <td><input type="checkbox" class="ger-art-chk" data-id="${esc(a.id)}" ${selecionados.has(a.id) ? "checked" : ""}></td>
                    <td>${a.ordem}</td>
                    <td><strong>${esc(a.referencia)}</strong><br><span class="muted" style="font-size:11px">${esc(a.contexto_hierarquico || "—")}</span></td>
                    <td>${esc(a.estado)}</td>
                    <td style="font-size:12px">Inv: <strong>${a.total_dispositivos || 0}</strong> | Ger: <strong>${a.dispositivos_gerados || 0}</strong> | Aprov: <strong>${a.dispositivos_aprovados || 0}</strong> | Imp: <strong>${a.dispositivos_importados || 0}</strong>${(a.dispositivos_excluidos || a.dispositivos_ambiguos) ? ` <span class="muted">(excl: ${a.dispositivos_excluidos || 0}, amb: ${a.dispositivos_ambiguos || 0})</span>` : ""}</td>
                    <td>
                        <div class="tools" style="gap:6px">
                            <button type="button" class="ger-ver-disps" data-id="${esc(a.id)}" data-ref="${esc(a.referencia)}">Dispositivos</button>
                            ${!["importado", "concluido_sem_questoes"].includes(a.estado) ? `<button type="button" class="ger-sem-questoes" data-id="${esc(a.id)}">Sem questões</button>` : ""}
                        </div>
                    </td>
                </tr>
            `).join("");

            tbody.querySelectorAll(".ger-art-chk").forEach(chk => {
                chk.addEventListener("change", () => {
                    if (chk.checked) selecionados.add(chk.dataset.id);
                    else selecionados.delete(chk.dataset.id);
                });
            });
            tbody.querySelectorAll(".ger-ver-disps").forEach(btn => {
                btn.addEventListener("click", () => {
                    abrirDispositivosArtigo(btn.dataset.id, btn.dataset.ref).catch(err => {
                        setStatus("Erro ao abrir dispositivos: " + err.message, true);
                    });
                });
            });
            tbody.querySelectorAll(".ger-sem-questoes").forEach(btn => {
                btn.addEventListener("click", async () => {
                    const just = prompt("Informe a justificativa para concluir este artigo sem questões:");
                    if (!just) return;
                    try {
                        await ctrl.marcarArtigoSemQuestoes(btn.dataset.id, just);
                        await Promise.all([carregarArtigos(), carregarProgresso()]);
                        setStatus("Artigo concluído sem questões.");
                    } catch (err) {
                        setStatus("Erro ao concluir artigo sem questões: " + err.message, true);
                    }
                });
            });
        }

        function fecharModalDispositivos() {
            const modal = $("ger-dispositivos-modal");
            if (modal) {
                modal.hidden = true;
                modal.style.display = "none";
            }
        }

        async function abrirDispositivosArtigo(idArtigo, refArtigo = "") {
            const modal = $("ger-dispositivos-modal");
            const box = $("ger-dispositivos-box");
            const titulo = $("ger-dispositivos-titulo");
            if (!box) return;

            const artObj = artigosAtuais.find(a => a.id === idArtigo);
            const refLabel = refArtigo || artObj?.referencia || idArtigo;

            if (titulo) titulo.textContent = `Dispositivos — ${refLabel}`;
            box.hidden = false;
            box.style.display = "block";
            if (modal) {
                modal.hidden = false;
                modal.style.display = "flex";
            }
            box.innerHTML = `<p class="muted">Carregando dispositivos de ${esc(refLabel)}...</p>`;

            let res;
            try {
                res = await ctrl.listarDispositivos(idArtigo);
            } catch (err) {
                box.innerHTML = `<p style="color:var(--red, #dc2626)">Erro ao consultar dispositivos: ${esc(err.message || String(err))}</p>`;
                setStatus("Erro ao consultar dispositivos: " + (err.message || String(err)), true);
                return;
            }

            const disps = res?.dispositivos || [];
            if (titulo) titulo.textContent = `Dispositivos — ${refLabel} (${disps.length})`;

            box.innerHTML = disps.length === 0
                ? `<p class="muted">Nenhum dispositivo inventariado para este artigo ainda. Execute o inventário para extrair os dispositivos.</p>`
                : disps.map(d => {
                    const q = d.questao_gerada || null;
                    const gabaritoTxt = q && q.gabarito !== undefined
                        ? (q.gabarito === true || q.gabarito === 1 ? "Certo" : "Errado")
                        : "—";
                    const hist = Array.isArray(d.historico_revisao) ? d.historico_revisao : [];
                    const estadoImp = d.ativo_no_banco
                        ? `Importado (Questão #${d.id_questao_importada}${d.id_importacao ? ` · Lote imp: ${d.id_importacao.slice(0, 8)}` : ""})`
                        : (d.estado_revisao === "aprovado" ? "Aprovado (aguardando importação)" : "Não importado");
                    return `
                    <div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:10px;background:var(--soft)">
                        <div style="margin-bottom:4px">
                            <strong>${esc(d.referencia_hierarquica || d.dispositivo_rotulo)}</strong>
                            ${d.dispositivo_rotulo && d.dispositivo_rotulo !== d.referencia_hierarquica ? ` · <span>${esc(d.dispositivo_rotulo)}</span>` : ""}
                            · <code>${esc(d.chave_canonica)}</code>
                        </div>
                        <div class="muted" style="font-size:12px;margin-bottom:6px">
                            Elegibilidade: <strong>${esc(d.elegibilidade)}</strong> |
                            Validação/Revisão: <strong>${esc(d.estado_revisao)}</strong> |
                            Importação: <strong>${esc(estadoImp)}</strong>
                        </div>
                        <div style="margin:6px 0;font-size:13px;padding:8px;border-radius:6px;background:var(--panel);border:1px solid var(--border)">
                            <div class="muted" style="font-size:11px;margin-bottom:2px">Texto legal original:</div>
                            <div>${esc(d.texto_legal)}</div>
                        </div>
                        ${d.justificativa ? `<div class="muted" style="font-size:12px;margin:4px 0"><strong>Justificativa:</strong> ${esc(d.justificativa)}</div>` : ""}
                        ${q ? `
                            <div style="margin:8px 0;padding:8px;border-radius:6px;background:var(--panel);border:1px solid var(--blue)">
                                <div style="font-size:13px;margin-bottom:4px"><strong>Afirmativa gerada:</strong> ${esc(q.afirmativa || "—")}</div>
                                <div style="font-size:12px;margin-bottom:4px"><strong>Gabarito:</strong> ${esc(gabaritoTxt)}</div>
                                <div style="font-size:12px"><strong>Explicação:</strong> ${esc(q.explicacao || "—")}</div>
                            </div>
                        ` : `<div class="muted" style="font-size:12px;margin:4px 0">Nenhuma questão gerada para este dispositivo ainda.</div>`}
                        ${hist.length > 0 ? `
                            <details style="margin-top:6px;font-size:12px">
                                <summary class="muted">Histórico de revisão (${hist.length})</summary>
                                <ul style="margin:4px 0 0 18px;padding:0">
                                    ${hist.map(h => `<li>${esc(h.em || "")}: ${esc(h.de || h.elegibilidade_anterior || "")} → <strong>${esc(h.para || h.elegibilidade_nova || h.acao || "")}</strong>${h.justificativa ? ` (${esc(h.justificativa)})` : ""}</li>`).join("")}
                                </ul>
                            </details>
                        ` : ""}
                        ${!d.ativo_no_banco ? `
                            <div class="tools" style="margin-top:8px;flex-wrap:wrap;gap:6px">
                                ${d.estado_revisao === "aprovado" && q ? `
                                    <button type="button" class="ger-imp-disp-btn" data-id="${esc(d.id)}" style="border-color:var(--green, #16a34a);color:var(--green, #16a34a);font-weight:600">⬆ Importar esta questão</button>
                                ` : ""}
                                ${d.estado_revisao === "ambiguo" || d.elegibilidade === "ambiguo" ? `
                                    <button type="button" class="ger-amb-btn" data-id="${esc(d.id)}" data-acao="ignorar_ambiguidade">Ignorar ambiguidade (tornar elegível)</button>
                                    <button type="button" class="ger-amb-btn" data-id="${esc(d.id)}" data-acao="excluir_dispositivo">Excluir por ambiguidade</button>
                                ` : `
                                    <button type="button" class="ger-class-btn" data-id="${esc(d.id)}" data-eleg="elegivel">Marcar elegível</button>
                                    <button type="button" class="ger-class-btn" data-id="${esc(d.id)}" data-eleg="pendente">Marcar pendente</button>
                                    <button type="button" class="ger-class-btn" data-id="${esc(d.id)}" data-eleg="excluido">Excluir</button>
                                `}
                            </div>
                        ` : ""}
                    </div>`;
                }).join("");

            box.querySelectorAll(".ger-imp-disp-btn").forEach(btn => {
                btn.addEventListener("click", async () => {
                    if (!confirm("Confirmar a importação desta questão aprovada para o banco definitivo?")) return;
                    atualizarPainelExecucao({
                        visivel: true,
                        estadoVisual: "importando",
                        etapa: "Importando questão individual...",
                        gemini: "Sincronizando com o D1...",
                        progresso: "Aguarde a confirmação atômica no banco."
                    });
                    try {
                        const r = await ctrl.importarDispositivo(btn.dataset.id, {});
                        await abrirDispositivosArtigo(idArtigo, refLabel);
                        const [prog] = await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes(), aoAtualizarBanco()]);
                        sincronizarPainelExecucaoComProgresso(prog, { forcarExibir: true });
                        setStatus(`Questão importada com sucesso (${r.total_inseridas ?? 1} inserida).`);
                    } catch (err) {
                        atualizarPainelExecucao({ visivel: true, estadoVisual: "erro", etapa: "Erro na importação", gemini: err.message });
                        setStatus("Erro ao importar questão individual: " + err.message, true);
                    }
                });
            });

            box.querySelectorAll(".ger-class-btn").forEach(btn => {
                btn.addEventListener("click", async () => {
                    const eleg = btn.dataset.eleg;
                    let just = null;
                    if (eleg === "excluido") {
                        just = prompt("Informe a justificativa para exclusão do dispositivo:");
                        if (!just) return;
                    }
                    try {
                        await ctrl.classificarDispositivo(btn.dataset.id, eleg, just);
                        await abrirDispositivosArtigo(idArtigo, refLabel);
                        await Promise.all([carregarProgresso(), carregarArtigos()]);
                    } catch (err) {
                        setStatus("Erro ao classificar dispositivo: " + err.message, true);
                    }
                });
            });

            box.querySelectorAll(".ger-amb-btn").forEach(btn => {
                btn.addEventListener("click", async () => {
                    const just = prompt("Informe a justificativa para resolver a ambiguidade:");
                    if (!just) return;
                    try {
                        await ctrl.resolverAmbiguidade(btn.dataset.id, btn.dataset.acao, just);
                        await abrirDispositivosArtigo(idArtigo, refLabel);
                        await Promise.all([carregarProgresso(), carregarArtigos()]);
                        setStatus("Ambiguidade resolvida.");
                    } catch (err) {
                        setStatus("Erro ao resolver ambiguidade: " + err.message, true);
                    }
                });
            });
        }

        async function carregarLotesPendentes() {
            if (!fonteAtualId) return;
            const res = await ctrl.listarLotes(fonteAtualId, true);
            const box = $("ger-lotes-pendentes");
            if (!box) return;
            const lotes = res.lotes || [];
            if (!lotes.length) {
                box.innerHTML = `<p class="muted">Nenhum lote pendente ou interrompido.</p>`;
                return;
            }
            box.innerHTML = lotes.map(l => `
                <div class="row" style="border:1px solid var(--border);border-radius:8px;padding:8px;margin-bottom:6px;flex-wrap:wrap;gap:8px">
                    <span>Lote <code>${esc(l.id.slice(0, 8))}</code> · Estado: <strong>${esc(l.estado)}</strong> · Artigos: ${l.artigos_ids.length}${l.dispositivos_ids?.length ? ` · Dispositivos: ${l.dispositivos_ids.length}` : ""}</span>
                    <button type="button" class="ger-abrir-lote" data-id="${esc(l.id)}">Abrir / Retomar</button>
                </div>
            `).join("");
            box.querySelectorAll(".ger-abrir-lote").forEach(btn => {
                btn.addEventListener("click", async () => {
                    const r = await ctrl.obterLote(btn.dataset.id);
                    loteAtual = r.lote;
                    auditoriaAtual = ctrl.lerAuditoriaLocal(loteAtual.id);
                    renderizarLoteAtual();
                });
            });
        }

        async function obterArtigosDoLote(lote) {
            const todos = artigosAtuais.length
                ? artigosAtuais
                : ((await ctrl.listarArtigos(lote.id_fonte)).artigos || []);
            const setIds = new Set(lote.artigos_ids || []);
            return todos.filter(a => setIds.has(a.id));
        }

        async function obterDispositivosElegiveisDoLote(lote) {
            const lista = [];
            const filtroIds = Array.isArray(lote.dispositivos_ids) && lote.dispositivos_ids.length > 0
                ? new Set(lote.dispositivos_ids)
                : null;
            for (const idArt of (lote.artigos_ids || [])) {
                const res = await ctrl.listarDispositivos(idArt);
                for (const d of (res.dispositivos || [])) {
                    if (d.ativo_no_banco) continue;
                    if (d.elegibilidade !== "elegivel") continue;
                    if (filtroIds && !filtroIds.has(d.id)) continue;
                    lista.push(d);
                }
            }
            return lista;
        }

        async function executarInventarioDoLote(lote) {
            const artigosLote = await obterArtigosDoLote(lote);
            if (!artigosLote.length) {
                throw new Error("Nenhum artigo encontrado para inventariar neste lote.");
            }
            const nomeLei = fonteAtualObj?.nome || lote.legislacao;
            const contextoHier = [...new Set(artigosLote.map(a => a.contexto_hierarquico).filter(Boolean))].join(" | ");
            const resumoArtigos = artigosLote.map(a => ({
                id_artigo: a.id,
                ordem: a.ordem,
                referencia: a.referencia,
                contexto_hierarquico: a.contexto_hierarquico
            }));
            const textoLegal = artigosLote.map(a =>
                `[id_artigo: ${a.id}] ${a.referencia} (${a.contexto_hierarquico || "Sem contexto"})\n${a.texto_estruturado?.texto || ""}`
            ).join("\n\n");

            const prompts = ctrl.lerPrompts();
            const promptFinal = montarPromptComContrato("inventario", prompts.inventario, {
                nome_lei: nomeLei,
                slug: lote.legislacao,
                contexto_hierarquico: contextoHier,
                artigos_selecionados: resumoArtigos,
                texto_legal: textoLegal
            });

            atualizarPainelExecucao({
                visivel: true,
                etapa: `Inventário (Lote ${lote.id.slice(0, 8)})`,
                gemini: "Enviando prompt de inventário ao Gemini...",
                progresso: `Artigos no lote: ${artigosLote.length}`
            });

            const resGemini = await enviarAoGeminiSequencial({
                idLote: lote.id,
                tipo: "inventario",
                prompt: promptFinal
            });

            const parsed = extrairJsonSeguro(resGemini.json ?? resGemini.textoOriginal ?? resGemini.resposta_ia_bruta);
            if (!parsed.ok) {
                throw new Error("Resposta de inventário do Gemini não contém JSON válido: " + parsed.erro);
            }
            const dispositivos = Array.isArray(parsed.dados)
                ? parsed.dados
                : (Array.isArray(parsed.dados?.dispositivos) ? parsed.dados.dispositivos : null);
            if (!dispositivos || !dispositivos.length) {
                throw new Error("JSON de inventário não contém lista 'dispositivos'.");
            }

            const reg = await ctrl.registrarInventario(lote.id, dispositivos);
            loteAtual = (await ctrl.obterLote(lote.id)).lote;
            await Promise.all([carregarProgresso(), carregarArtigos()]);
            return reg;
        }

        async function executarGeracaoEmLotes(loteBase, opcoes = {}) {
            const elegiveis = await obterDispositivosElegiveisDoLote(loteBase);
            if (!elegiveis.length) {
                throw new Error("Nenhum dispositivo elegível encontrado para geração. Execute o inventário ou classifique dispositivos primeiro.");
            }

            const fatias = ctrl.dividirEmLotesDeDispositivos(elegiveis, LIMITE_LOTE_GERADOR);
            const lotesProcessados = [];
            const nomeLei = fonteAtualObj?.nome || loteBase.legislacao;
            const prompts = ctrl.lerPrompts();

            for (let i = 0; i < fatias.length; i++) {
                if (execucaoAtiva?.cancelada) {
                    throw new Error("Execução cancelada pelo usuário.");
                }
                const fatia = fatias[i];
                const artigosFatia = [...new Set(fatia.map(d => d.id_artigo))];

                // Não sobrescreve respostas de grupos diferentes no mesmo lote:
                // usa loteBase na 1ª fatia se ele ainda não tiver resposta; para fatias adicionais cria lote dedicado.
                let loteAlvo = loteBase;
                if (i > 0 || loteBase.resposta_ia_bruta || loteBase.estado === "importado") {
                    const novo = await ctrl.criarLote({
                        id_fonte: loteBase.id_fonte,
                        artigos_ids: artigosFatia,
                        dispositivos_ids: fatia.map(d => d.id),
                        permitir_reprocessamento: true
                    });
                    loteAlvo = novo.lote;
                }

                const dispositivosPayload = fatia.map(d => ({
                    chave_canonica: d.chave_canonica,
                    dispositivo_rotulo: d.dispositivo_rotulo,
                    referencia_hierarquica: d.referencia_hierarquica,
                    texto_legal: d.texto_legal
                }));
                const chavesCanonicas = fatia.map(d => d.chave_canonica);

                const promptFinal = montarPromptComContrato("geracao", prompts.geracao, {
                    nome_lei: nomeLei,
                    slug: loteAlvo.legislacao,
                    dispositivos_inventariados: dispositivosPayload,
                    chaves_canonicas: chavesCanonicas,
                    questoes_anteriores: "[]"
                });

                atualizarPainelExecucao({
                    visivel: true,
                    etapa: `Geração de questões (Lote ${i + 1}/${fatias.length})`,
                    gemini: "Enviando prompt de geração ao Gemini...",
                    progresso: `Dispositivos neste lote: ${fatia.length} (total elegíveis: ${elegiveis.length})`
                });

                const resGemini = await enviarAoGeminiSequencial({
                    idLote: loteAlvo.id,
                    tipo: "geracao",
                    prompt: promptFinal
                });

                const parsed = extrairJsonSeguro(resGemini.json ?? resGemini.textoOriginal ?? resGemini.resposta_ia_bruta);
                const questoesEstruturadas = parsed.ok
                    ? (Array.isArray(parsed.dados) ? parsed.dados : (Array.isArray(parsed.dados?.questoes) ? parsed.dados.questoes : null))
                    : null;

                const persist = await ctrl.persistirRespostaComFallback(loteAlvo.id, {
                    prompt_utilizado: promptFinal,
                    resposta_ia_bruta: resGemini.textoOriginal || resGemini.resposta_ia_bruta || JSON.stringify(resGemini.json || ""),
                    ...(questoesEstruturadas ? { questoes_estruturadas: questoesEstruturadas } : {})
                });

                if (opcoes.validarAoFinal && persist.sincronizado && !persist.invalida) {
                    atualizarPainelExecucao({
                        visivel: true,
                        etapa: `Validação estrutural (Lote ${i + 1}/${fatias.length})`,
                        gemini: "Validando no D1...",
                        progresso: `Lote ${loteAlvo.id.slice(0, 8)}`
                    });
                    try {
                        await ctrl.validarLote(loteAlvo.id);
                    } catch {
                        // Erros de validação ficam persistidos no lote para exibição detalhada na UI
                    }
                }

                lotesProcessados.push((await ctrl.obterLote(loteAlvo.id)).lote);
            }

            loteAtual = lotesProcessados[lotesProcessados.length - 1];
            await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes()]);
            return lotesProcessados;
        }

        async function executarAuditoriaDoLote(lote) {
            if (!Array.isArray(lote.questoes_estruturadas) || !lote.questoes_estruturadas.length) {
                throw new Error("O lote não possui questões estruturadas para auditar.");
            }
            const nomeLei = fonteAtualObj?.nome || lote.legislacao;
            const textoLegal = lote.questoes_estruturadas
                .map((it, idx) => `#${idx + 1} [${it.questao?.dispositivo || ""}]\n${it.questao?.texto_legal || ""}`)
                .join("\n\n");
            const prompts = ctrl.lerPrompts();
            const promptFinal = montarPromptComContrato("auditoria", prompts.auditoria, {
                nome_lei: nomeLei,
                slug: lote.legislacao,
                texto_legal: textoLegal,
                questoes_anteriores: lote.questoes_estruturadas
            });

            atualizarPainelExecucao({
                visivel: true,
                etapa: `Auditoria semântica (Lote ${lote.id.slice(0, 8)})`,
                gemini: "Enviando questões para auditoria no Gemini...",
                progresso: `Questões enviadas: ${lote.questoes_estruturadas.length}`
            });

            const resGemini = await enviarAoGeminiSequencial({
                idLote: lote.id,
                tipo: "auditoria",
                prompt: promptFinal
            });

            const parsed = extrairJsonSeguro(resGemini.json ?? resGemini.textoOriginal ?? resGemini.resposta_ia_bruta);
            auditoriaAtual = parsed.ok ? parsed.dados : { resumo: "Resposta bruta recebida (não JSON)", bruto: resGemini.textoOriginal };
            return auditoriaAtual;
        }

        function renderizarLoteAtual() {
            const box = $("ger-lote-ativo");
            if (!box || !loteAtual) return;
            box.hidden = false;
            const val = loteAtual.validacao;
            const questoes = Array.isArray(loteAtual.questoes_estruturadas) ? loteAtual.questoes_estruturadas : [];
            const errosVal = Array.isArray(val?.erros) ? val.erros : [];

            box.innerHTML = `
                <h4>Lote ativo: <code>${esc(loteAtual.id)}</code> (${esc(loteAtual.estado)})</h4>
                <p class="muted" style="font-size:12px">
                    Artigos: ${(loteAtual.artigos_ids || []).length} ·
                    Dispositivos no inventário do lote: ${Array.isArray(loteAtual.inventario) ? loteAtual.inventario.length : 0} ·
                    Questões geradas: ${questoes.length}
                </p>
                <p class="muted" style="font-size:12px">Atenção: validação estrutural verifica formato JSON, chaves canônicas e duplicações — revise juridicamente antes de confirmar a importação definitiva.</p>
                ${val ? `<p><strong>Validação estrutural:</strong> ${val.valido ? "Aprovada (" + val.total_validos + " questões)" : "Com erros (" + errosVal.length + ")"}</p>` : ""}
                ${errosVal.length ? `
                    <div style="border:1px solid var(--red);border-radius:8px;padding:10px;margin:8px 0;background:var(--panel)">
                        <strong class="red">Erros detalhados de validação (${errosVal.length}):</strong>
                        <ul style="margin:6px 0 0;padding-left:18px;font-size:12px">
                            ${errosVal.map(e => `<li><code>${esc(e.codigo || "ERRO")}</code>: ${esc(e.mensagem || JSON.stringify(e))}</li>`).join("")}
                        </ul>
                    </div>
                ` : ""}
                <div class="tools" style="margin-top:8px;flex-wrap:wrap">
                    <button type="button" id="ger-btn-inventariar-lote">1. Inventariar (Gemini)</button>
                    <button type="button" id="ger-btn-gerar-lote">2. Gerar questões (Gemini)</button>
                    <button type="button" id="ger-btn-validar-lote">3. Validar estruturalmente</button>
                    <button type="button" id="ger-btn-auditar-lote" ${questoes.length ? "" : "disabled"}>4. Auditar (Gemini)</button>
                    <button type="button" id="ger-btn-importar-lote" ${loteAtual.estado === "pronto_importacao" ? "" : "disabled"} style="border-color:var(--green);color:var(--green);font-weight:600">5. Confirmar importação definitiva</button>
                    <button type="button" id="ger-btn-recuperar-lote">Retomar lote</button>
                </div>

                <details style="margin-top:12px">
                    <summary>Alternativa manual: colar JSON de resposta (Inventário, Geração ou Auditoria)</summary>
                    <div style="margin-top:8px;display:grid;gap:8px">
                        <label>Tipo de resposta manual
                            <select id="ger-manual-tipo">
                                <option value="geracao">Geração de questões</option>
                                <option value="inventario">Inventário de dispositivos</option>
                                <option value="auditoria">Auditoria semântica</option>
                            </select>
                        </label>
                        <textarea id="ger-manual-json" rows="5" placeholder="Cole aqui o JSON retornado pelo Gemini..." style="width:100%;padding:8px;border:1px solid var(--border);border-radius:8px;background:var(--panel);color:var(--text);font-family:monospace;font-size:12px"></textarea>
                        <div class="tools">
                            <button type="button" id="ger-btn-aplicar-manual">Aplicar JSON manual</button>
                        </div>
                    </div>
                </details>

                ${auditoriaAtual ? `
                    <div id="ger-auditoria-resultado" style="border:1px solid var(--blue);border-radius:8px;padding:10px;margin-top:12px;background:var(--panel)">
                        <strong>Resultado da Auditoria Semântica (somente leitura):</strong>
                        <p class="muted" style="font-size:12px;margin:4px 0 8px">${esc(auditoriaAtual.resumo || "Auditoria concluída.")}</p>
                        ${Array.isArray(auditoriaAtual.achados) ? `
                            <ul style="margin:0;padding-left:18px;font-size:12px">
                                ${auditoriaAtual.achados.map(a => `
                                    <li style="margin-bottom:6px">
                                        <strong>#${esc(a.indice ?? "")} ${esc(a.dispositivo || "")} [${esc(a.severidade || "info")}]</strong>:
                                        ${esc(a.problema || "")}
                                        ${a.sugestao ? `<br><span class="muted">Sugestão: ${esc(a.sugestao)}</span>` : ""}
                                    </li>
                                `).join("")}
                            </ul>
                        ` : `<pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(auditoriaAtual, null, 2))}</pre>`}
                    </div>
                ` : ""}

                ${questoes.length ? `
                    <details open style="margin-top:12px">
                        <summary>Questões para revisão jurídica (${questoes.length})</summary>
                        <div style="margin-top:8px;display:grid;gap:8px">
                            ${questoes.map((it, idx) => {
                                const q = it.questao || {};
                                return `
                                    <div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--panel)">
                                        <div class="row" style="flex-wrap:wrap;gap:6px">
                                            <strong>#${idx + 1} · ${esc(q.dispositivo || "Sem dispositivo")}</strong>
                                            <span class="${q.gabarito ? "green" : "red"}" style="font-weight:700">${q.gabarito ? "CERTO" : "ERRADO"}</span>
                                        </div>
                                        <div class="muted" style="font-size:11px;margin-bottom:4px"><code>${esc(it.chave_canonica || "")}</code> · ${esc(q.bloco || "")} / ${esc(q.tema || "")}</div>
                                        <div style="margin:4px 0"><strong>Afirmativa:</strong> ${esc(q.afirmativa || "")}</div>
                                        <div style="margin:4px 0;font-size:13px"><strong>Explicação:</strong> ${esc(q.explicacao || "")}</div>
                                        <div class="muted" style="font-size:12px"><strong>Texto legal:</strong> ${esc(q.texto_legal || "")}</div>
                                    </div>
                                `;
                            }).join("")}
                        </div>
                    </details>
                ` : ""}
            `;

            $("ger-btn-inventariar-lote")?.addEventListener("click", async () => {
                execucaoAtiva = { cancelada: false, requestId: null };
                try {
                    const reg = await executarInventarioDoLote(loteAtual);
                    renderizarLoteAtual();
                    setStatus(`Inventário registrado (${reg.dispositivos?.length || 0} dispositivo(s)).`);
                } catch (err) {
                    setStatus("Erro no inventário: " + err.message, true);
                } finally {
                    execucaoAtiva = null;
                    atualizarPainelExecucao({ visivel: false });
                }
            });

            $("ger-btn-gerar-lote")?.addEventListener("click", async () => {
                execucaoAtiva = { cancelada: false, requestId: null };
                try {
                    const lotes = await executarGeracaoEmLotes(loteAtual, { validarAoFinal: false });
                    renderizarLoteAtual();
                    setStatus(`Geração concluída em ${lotes.length} lote(s). Execute a validação estrutural antes de importar.`);
                } catch (err) {
                    setStatus("Erro na geração: " + err.message, true);
                } finally {
                    execucaoAtiva = null;
                    atualizarPainelExecucao({ visivel: false });
                }
            });

            $("ger-btn-validar-lote")?.addEventListener("click", async () => {
                try {
                    await ctrl.validarLote(loteAtual.id);
                    loteAtual = (await ctrl.obterLote(loteAtual.id)).lote;
                    renderizarLoteAtual();
                    await carregarProgresso();
                    setStatus("Lote validado estruturalmente. Revise juridicamente antes de importar.");
                } catch (err) {
                    loteAtual = (await ctrl.obterLote(loteAtual.id)).lote;
                    renderizarLoteAtual();
                    setStatus("Falha na validação: " + err.message, true);
                }
            });

            $("ger-btn-auditar-lote")?.addEventListener("click", async () => {
                execucaoAtiva = { cancelada: false, requestId: null };
                try {
                    await executarAuditoriaDoLote(loteAtual);
                    renderizarLoteAtual();
                    setStatus("Auditoria semântica concluída (nenhuma questão foi alterada automaticamente).");
                } catch (err) {
                    setStatus("Erro na auditoria: " + err.message, true);
                } finally {
                    execucaoAtiva = null;
                    atualizarPainelExecucao({ visivel: false });
                }
            });

            $("ger-btn-importar-lote")?.addEventListener("click", async () => {
                const avalAud = auditoriaAtual?._avaliacao;
                if (avalAud && avalAud.aptoImportacao === false) {
                    setStatus(
                        `Importação bloqueada: a auditoria semântica sinalizou ${avalAud.reprovadas} questão(ões) reprovada(s). Revise antes de importar.`,
                        true
                    );
                    return;
                }
                if (!confirm("Confirma a importação definitiva deste lote para o banco D1?")) return;
                atualizarPainelExecucao({
                    visivel: true,
                    estadoVisual: "importando",
                    etapa: `Importando lote ${loteAtual.id.slice(0, 8)}...`,
                    gemini: "Sincronizando com o D1...",
                    progresso: "Executando importação atômica do lote."
                });
                try {
                    const r = await ctrl.importarLote(loteAtual.id, {
                        chaveIdempotencia: loteAtual.chave_idempotencia
                    });
                    loteAtual = (await ctrl.obterLote(loteAtual.id)).lote;
                    renderizarLoteAtual();
                    const prog = await carregarProgresso();
                    await carregarArtigos();
                    await carregarLotesPendentes();
                    await aoAtualizarBanco();
                    sincronizarPainelExecucaoComProgresso(prog, { forcarExibir: true });
                    setStatus(`Importação concluída (${r.total_inseridas} questões inseridas).`);
                } catch (err) {
                    atualizarPainelExecucao({ visivel: true, estadoVisual: "erro", etapa: "Erro ao importar lote", gemini: err.message });
                    setStatus("Erro ao importar: " + err.message, true);
                }
            });

            $("ger-btn-recuperar-lote")?.addEventListener("click", async () => {
                try {
                    await ctrl.recuperarLote(loteAtual.id, "retomar");
                    loteAtual = (await ctrl.obterLote(loteAtual.id)).lote;
                    renderizarLoteAtual();
                    setStatus("Lote retomado.");
                } catch (err) {
                    setStatus("Erro ao retomar lote: " + err.message, true);
                }
            });

            $("ger-btn-aplicar-manual")?.addEventListener("click", async () => {
                const tipo = $("ger-manual-tipo")?.value || "geracao";
                const texto = $("ger-manual-json")?.value || "";
                const parsed = extrairJsonSeguro(texto);
                if (!parsed.ok) {
                    setStatus("JSON manual inválido: " + parsed.erro, true);
                    return;
                }
                try {
                    if (tipo === "inventario") {
                        const disps = Array.isArray(parsed.dados) ? parsed.dados : parsed.dados?.dispositivos;
                        if (!Array.isArray(disps) || !disps.length) {
                            throw new Error("Informe um array ou objeto com campo 'dispositivos'.");
                        }
                        await ctrl.registrarInventario(loteAtual.id, disps);
                        loteAtual = (await ctrl.obterLote(loteAtual.id)).lote;
                        await Promise.all([carregarProgresso(), carregarArtigos()]);
                        renderizarLoteAtual();
                        setStatus(`Inventário manual registrado (${disps.length} dispositivo(s)).`);
                    } else if (tipo === "geracao") {
                        const qs = Array.isArray(parsed.dados) ? parsed.dados : parsed.dados?.questoes;
                        const r = await ctrl.persistirRespostaComFallback(loteAtual.id, {
                            resposta_ia_bruta: texto,
                            ...(Array.isArray(qs) ? { questoes_estruturadas: qs } : {})
                        });
                        loteAtual = (await ctrl.obterLote(loteAtual.id)).lote;
                        await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes()]);
                        renderizarLoteAtual();
                        setStatus(r.invalida ? ("Resposta salva com erro: " + r.erro) : "Resposta manual registrada no lote.", Boolean(r.invalida));
                    } else if (tipo === "auditoria") {
                        auditoriaAtual = parsed.dados;
                        renderizarLoteAtual();
                        setStatus("Resultado de auditoria manual exibido.");
                    }
                } catch (err) {
                    setStatus("Erro ao aplicar JSON manual: " + err.message, true);
                }
            });
        }

        function carregarPromptsUI() {
            const p = ctrl.lerPrompts();
            if ($("ger-prompt-inventario")) $("ger-prompt-inventario").value = p.inventario;
            if ($("ger-prompt-geracao")) $("ger-prompt-geracao").value = p.geracao;
            if ($("ger-prompt-auditoria")) $("ger-prompt-auditoria").value = p.auditoria;
        }

        function conectar(opcoes = {}) {
            if (typeof opcoes.aoAtualizarBanco === "function") {
                aoAtualizarBanco = opcoes.aoAtualizarBanco;
            }

            $("ger-ponte-verificar")?.addEventListener("click", atualizarStatusPonte);
            $("ger-atualizar-fontes")?.addEventListener("click", () => carregarFontes());
            $("ger-incluir-incompletas")?.addEventListener("change", () => carregarFontes());
            $("ger-fonte-select")?.addEventListener("change", e => selecionarFonte(e.target.value));
            $("ger-filtro-estado")?.addEventListener("change", carregarArtigos);

            $("ger-btn-extrair")?.addEventListener("click", async () => {
                const url = ($("ger-url-extracao")?.value || "").trim();
                if (!url) {
                    setStatus("Informe a URL da legislação para extração.", true);
                    return;
                }
                setStatus("Extraindo legislação pelo Tampermonkey...");
                try {
                    const res = await ctrl.ponte.solicitarExtracao({ url });
                    extracaoAtual = res;
                    renderizarPreviaExtracao();
                    setStatus(`Extração concluída (${res.validacao?.artigos_extraidos ?? 0} artigos). Revise os campos e cadastre no D1.`);
                } catch (err) {
                    setStatus("Falha na extração: " + err.message, true);
                }
            });

            $("ger-btn-limpar-extracao")?.addEventListener("click", () => {
                extracaoAtual = null;
                renderizarPreviaExtracao();
                setStatus("Prévia de extração descartada.");
            });

            $("ger-btn-cadastrar-fonte")?.addEventListener("click", async () => {
                if (!extracaoAtual) return;
                const payload = adaptarExtracaoParaFonte(extracaoAtual, {
                    nome: $("ger-cad-nome")?.value || "",
                    legislacao: $("ger-cad-slug")?.value || "",
                    versao_fonte: $("ger-cad-versao")?.value || ""
                });
                setStatus("Cadastrando legislação no D1...");
                try {
                    const res = await ctrl.cadastrarFonte(payload);
                    extracaoAtual = null;
                    renderizarPreviaExtracao();
                    await carregarFontes(res.fonte.id);
                    setStatus(`Legislação '${res.fonte.nome}' cadastrada e selecionada (${res.fonte.total_artigos} artigos).`);
                } catch (err) {
                    setStatus("Erro ao cadastrar fonte: " + err.message, true);
                }
            });

            fluxoCtrl = criarControladorFluxoAutomatico(ctrl, {
                onEstado: (snap) => {
                    const ativo = ["executando", "pausando", "cancelando"].includes(snap.estado);
                    const btnPausar = $("ger-btn-pausar-execucao");
                    const btnRetomar = $("ger-btn-retomar-execucao");
                    const btnReproc = $("ger-btn-reprocessar-pendencias");
                    const btnAuto = $("ger-executar-fluxo-auto");

                    if (btnPausar) {
                        btnPausar.disabled = snap.estado !== "executando";
                        btnPausar.textContent = snap.estado === "pausando" ? "⏸ Pausando..." : "⏸ Pausar";
                    }
                    if (btnRetomar) btnRetomar.disabled = ativo;
                    if (btnReproc) btnReproc.disabled = ativo;
                    if (btnAuto) btnAuto.disabled = ativo;

                    if (snap.estado === "ocioso") {
                        atualizarPainelExecucao({ visivel: false });
                        return;
                    }

                    if (snap.progresso) {
                        atualizarPainelExecucao({ visivel: true, estadoFluxo: snap.progresso });
                    }
                    if (snap.mensagem) {
                        atualizarPainelExecucao({ visivel: true, gemini: snap.mensagem });
                    }
                    if (snap.estado === "cancelando" || snap.estado === "cancelado") {
                        atualizarPainelExecucao({ visivel: true, etapa: "Cancelado pelo usuário" });
                    } else if (snap.estado === "pausado") {
                        atualizarPainelExecucao({ visivel: true, etapa: "Pausado com segurança" });
                    }
                }
            });

            $("ger-btn-cancelar-execucao")?.addEventListener("click", () => {
                if (execucaoAtiva && !fluxoCtrl.estaAtivo()) {
                    execucaoAtiva.cancelada = true;
                    if (execucaoAtiva.requestId) ctrl.ponte.cancelar(execucaoAtiva.requestId);
                    atualizarPainelExecucao({ visivel: false });
                    setStatus("Execução cancelada pelo usuário.", true);
                    return;
                }
                const snap = fluxoCtrl.cancelar();
                setStatus(snap.mensagem || "Execução cancelada pelo usuário.", snap.estado !== "ocioso");
            });

            $("ger-btn-pausar-execucao")?.addEventListener("click", () => {
                const snap = fluxoCtrl.pausar();
                if (snap.estado === "pausando") {
                    setStatus(snap.mensagem);
                }
            });

            async function iniciarOuRetomarFluxo(reprocessarPendencias = false) {
                if (!fonteAtualId) {
                    setStatus("Selecione uma legislação antes de iniciar o fluxo automático.", true);
                    return;
                }
                if (fluxoCtrl.estaAtivo() || execucaoAtiva) {
                    setStatus("Já existe uma execução em andamento.", true);
                    return;
                }

                const resArt = await ctrl.listarArtigos(fonteAtualId);
                const filaPrevia = selecionarArtigosParaFila(
                    resArt.artigos || [],
                    reprocessarPendencias ? [] : [...selecionados],
                    Boolean($("ger-permitir-reproc")?.checked)
                );
                if (!filaPrevia.length) {
                    setStatus("Nenhum artigo pendente encontrado para processar nesta legislação.");
                    return;
                }
                if (selecionados.size === 0 && !reprocessarPendencias) {
                    const ok = confirm(
                        `Nenhum artigo foi selecionado manualmente.\n` +
                        `Deseja enfileirar automaticamente todos os ${filaPrevia.length} artigo(s) pendente(s) desta legislação em pequenos lotes sequenciais?`
                    );
                    if (!ok) return;
                }

                try {
                    const cfg = ctrl.lerConfigFluxo();
                    const resultado = await fluxoCtrl.iniciar({
                        idFonte: fonteAtualId,
                        nomeLei: fonteAtualObj?.nome || "",
                        selecionadosIds: reprocessarPendencias ? [] : [...selecionados],
                        permitirReprocessamento: Boolean($("ger-permitir-reproc")?.checked),
                        config: cfg
                    });

                    await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes()]);
                    if (resultado.lotesCriados?.length > 0) {
                        const ultimoId = resultado.lotesCriados[resultado.lotesCriados.length - 1];
                        loteAtual = (await ctrl.obterLote(ultimoId)).lote;
                        auditoriaAtual = ctrl.lerAuditoriaLocal(ultimoId);
                        renderizarLoteAtual();
                    }

                    if (resultado.pausado) {
                        setStatus("Fluxo pausado com segurança. Clique em 'Retomar' quando desejar continuar (você pode abrir uma nova conversa no Gemini antes de retomar).");
                    } else if (resultado.cancelado) {
                        setStatus("Fluxo cancelado pelo usuário.", true);
                    } else {
                        setStatus(
                            `Fluxo concluído: ${resultado.lotesCriados.length} lote(s), ${resultado.questoesGeradas} questão(ões) ` +
                            `(aprovadas: ${resultado.questoesAprovadas}, reprovadas: ${resultado.questoesReprovadas}). Revise e confirme a importação.`
                        );
                    }
                } catch (err) {
                    await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes()]);
                    if (loteAtual) renderizarLoteAtual();
                    setStatus("Fluxo interrompido: " + err.message, true);
                }
            }

            $("ger-btn-retomar-execucao")?.addEventListener("click", () => iniciarOuRetomarFluxo(false));
            $("ger-btn-reprocessar-pendencias")?.addEventListener("click", () => iniciarOuRetomarFluxo(true));

            $("ger-sel-pendentes")?.addEventListener("click", () => {
                selecionados.clear();
                artigosAtuais.filter(a => a.estado === "pendente").forEach(a => selecionados.add(a.id));
                renderizarArtigos();
            });

            $("ger-sel-continuar")?.addEventListener("click", async () => {
                if (!fonteAtualId) return;
                const prog = await ctrl.obterProgresso(fonteAtualId);
                if (prog.proximo_artigo_pendente) {
                    selecionados.clear();
                    selecionados.add(prog.proximo_artigo_pendente.id);
                    renderizarArtigos();
                    setStatus(`Selecionado próximo pendente: ${prog.proximo_artigo_pendente.referencia}`);
                }
            });

            $("ger-criar-lote")?.addEventListener("click", async () => {
                if (!fonteAtualId || selecionados.size === 0) {
                    setStatus("Selecione uma fonte e ao menos um artigo.", true);
                    return;
                }
                try {
                    const res = await ctrl.criarLote({
                        id_fonte: fonteAtualId,
                        artigos_ids: [...selecionados],
                        permitir_reprocessamento: Boolean($("ger-permitir-reproc")?.checked)
                    });
                    loteAtual = res.lote;
                    auditoriaAtual = null;
                    renderizarLoteAtual();
                    await carregarLotesPendentes();
                    setStatus(`Lote criado: ${loteAtual.id}`);
                } catch (err) {
                    setStatus("Erro ao criar lote: " + err.message, true);
                }
            });

            $("ger-executar-fluxo-auto")?.addEventListener("click", () => iniciarOuRetomarFluxo(false));

            function carregarConfigFluxoUI() {
                const c = ctrl.lerConfigFluxo();
                if ($("ger-cfg-max-art-inv")) $("ger-cfg-max-art-inv").value = c.maxArtigosInventario;
                if ($("ger-cfg-max-chars-inv")) $("ger-cfg-max-chars-inv").value = c.maxCharsInventario;
                if ($("ger-cfg-max-disp-ger")) $("ger-cfg-max-disp-ger").value = c.maxDispositivosGeracao;
                if ($("ger-cfg-max-chars-ger")) $("ger-cfg-max-chars-ger").value = c.maxCharsGeracao;
                if ($("ger-cfg-intervalo-s")) $("ger-cfg-intervalo-s").value = Math.round(c.intervaloMs / 1000);
                if ($("ger-cfg-max-tent")) $("ger-cfg-max-tent").value = c.maxTentativas;
                if ($("ger-cfg-auditoria-auto")) $("ger-cfg-auditoria-auto").checked = c.auditoriaAutomatica;
            }

            $("ger-salvar-config-fluxo")?.addEventListener("click", () => {
                const salva = ctrl.salvarConfigFluxo({
                    maxArtigosInventario: $("ger-cfg-max-art-inv")?.value,
                    maxCharsInventario: $("ger-cfg-max-chars-inv")?.value,
                    maxDispositivosGeracao: $("ger-cfg-max-disp-ger")?.value,
                    maxCharsGeracao: $("ger-cfg-max-chars-ger")?.value,
                    intervaloMs: Number($("ger-cfg-intervalo-s")?.value || 0) * 1000,
                    maxTentativas: $("ger-cfg-max-tent")?.value,
                    auditoriaAutomatica: Boolean($("ger-cfg-auditoria-auto")?.checked)
                });
                carregarConfigFluxoUI();
                setStatus(`Configurações do fluxo salvas (Inv: ${salva.maxArtigosInventario} art / ${salva.maxCharsInventario} chars; Ger: ${salva.maxDispositivosGeracao} disp).`);
            });

            $("ger-restaurar-config-fluxo")?.addEventListener("click", () => {
                ctrl.restaurarConfigFluxo();
                carregarConfigFluxoUI();
                setStatus("Configurações do fluxo restauradas para o padrão.");
            });

            carregarConfigFluxoUI();

            $("ger-salvar-prompts")?.addEventListener("click", () => {
                ctrl.salvarPrompts({
                    inventario: $("ger-prompt-inventario")?.value || "",
                    geracao: $("ger-prompt-geracao")?.value || "",
                    auditoria: $("ger-prompt-auditoria")?.value || ""
                });
                setStatus("Prompts salvos localmente.");
            });

            $("ger-restaurar-prompts")?.addEventListener("click", () => {
                ctrl.restaurarPrompts();
                carregarPromptsUI();
                setStatus("Prompts restaurados para o padrão.");
            });

            $("ger-sincronizar-fila")?.addEventListener("click", async () => {
                const res = await ctrl.sincronizarFilaLocal();
                setStatus(`Sincronização da fila local concluída (${res.length} item(ns) processado(s)).`);
            });

            // Modal de Dispositivos: fechar pelo botão, backdrop ou tecla Escape
            $("ger-dispositivos-fechar")?.addEventListener("click", fecharModalDispositivos);
            $("ger-dispositivos-modal")?.addEventListener("click", (ev) => {
                if (ev.target === $("ger-dispositivos-modal")) fecharModalDispositivos();
            });
            document.addEventListener("keydown", (ev) => {
                if (ev.key === "Escape" && $("ger-dispositivos-modal") && !$("ger-dispositivos-modal").hidden) {
                    fecharModalDispositivos();
                }
            });

            // Recuperar processamento interrompido (resumo prévio + confirmação)
            async function abrirResumoRecuperacao() {
                if (!fonteAtualId) {
                    setStatus("Selecione uma legislação primeiro.", true);
                    return;
                }
                const box = $("ger-recuperacao-box");
                if (!box) return;
                box.hidden = false;
                box.innerHTML = `<p class="muted">Analisando registros interrompidos no D1...</p>`;
                try {
                    const resumo = await ctrl.obterResumoRecuperacao(fonteAtualId);
                    if (resumo.execucao_ativa) {
                        box.innerHTML = `
                            <h4 style="margin:0 0 6px">Execução ativa em andamento</h4>
                            <p style="font-size:13px">Existe uma execução ativa registrada no D1 (expira em ${new Date(resumo.execucao_expira_em).toLocaleTimeString()}). Aguarde a conclusão ou cancele a execução antes de recuperar.</p>
                            <div class="tools"><button type="button" id="ger-rec-fechar">Fechar</button></div>
                        `;
                        $("ger-rec-fechar")?.addEventListener("click", () => { box.hidden = true; });
                        return;
                    }
                    const arts = resumo.artigos_afetados || [];
                    const lotes = resumo.lotes_abandonados || [];
                    if (!arts.length && !lotes.length) {
                        box.innerHTML = `
                            <h4 style="margin:0 0 6px">Nenhum processamento interrompido</h4>
                            <p class="muted" style="font-size:13px">Não há artigos travados em 'processando' nem lotes abandonados para esta legislação.</p>
                            <div class="tools"><button type="button" id="ger-rec-fechar">Fechar</button></div>
                        `;
                        $("ger-rec-fechar")?.addEventListener("click", () => { box.hidden = true; });
                        return;
                    }
                    box.innerHTML = `
                        <h4 style="margin:0 0 6px">Resumo da recuperação de processamento interrompido</h4>
                        <p style="font-size:13px;margin:4px 0 8px">
                            Artigos afetados: <strong>${arts.length}</strong> | Lotes abandonados: <strong>${lotes.length}</strong>.<br>
                            <span class="muted">Todos os inventários, questões geradas, aprovadas e importadas serão preservados integralmente.</span>
                        </p>
                        ${arts.length ? `
                            <ul style="font-size:12px;margin:0 0 10px 18px;padding:0;max-height:180px;overflow-y:auto">
                                ${arts.map(a => `<li><strong>${esc(a.referencia)}</strong>: <code>${esc(a.estado_atual)}</code> → <code>${esc(a.estado_destino)}</code> — ${esc(a.motivo)}</li>`).join("")}
                            </ul>
                        ` : ""}
                        <div class="tools">
                            <button type="button" id="ger-rec-confirmar" style="border-color:var(--orange, #d97706);color:var(--orange, #d97706);font-weight:600">Confirmar recuperação</button>
                            <button type="button" id="ger-rec-fechar">Cancelar</button>
                        </div>
                    `;
                    $("ger-rec-fechar")?.addEventListener("click", () => { box.hidden = true; });
                    $("ger-rec-confirmar")?.addEventListener("click", async () => {
                        try {
                            const r = await ctrl.recuperarProcessamentoInterrompido(fonteAtualId);
                            box.hidden = true;
                            await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes()]);
                            setStatus(`Recuperação concluída: ${r.total_artigos_recuperados} artigo(s) e ${r.total_lotes_recuperados} lote(s) reconciliados.`);
                        } catch (err) {
                            setStatus("Erro ao recuperar processamento interrompido: " + err.message, true);
                        }
                    });
                } catch (err) {
                    box.innerHTML = `<p style="color:var(--red, #dc2626)">Erro ao diagnosticar recuperação: ${esc(err.message)}</p>`;
                    setStatus("Erro ao diagnosticar recuperação: " + err.message, true);
                }
            }

            $("ger-btn-recuperar-interrompidos")?.addEventListener("click", abrirResumoRecuperacao);
            $("ger-btn-recuperar-banner")?.addEventListener("click", abrirResumoRecuperacao);

            // Importação global de todas as questões aprovadas
            $("ger-btn-importar-global")?.addEventListener("click", async () => {
                if (!fonteAtualId) {
                    setStatus("Selecione uma legislação primeiro.", true);
                    return;
                }
                const box = $("ger-importacao-global-box");
                if (!box) return;
                box.hidden = false;
                box.innerHTML = `<p class="muted">Calculando resumo de importação global no D1...</p>`;
                try {
                    const r = await ctrl.obterResumoImportacaoGlobal(fonteAtualId);
                    if (!r.novas_questoes_para_importar) {
                        box.innerHTML = `
                            <h4 style="margin:0 0 6px">Importação global — nenhuma nova questão aprovada</h4>
                            <p class="muted" style="font-size:13px">
                                Questões disponíveis: ${r.questoes_disponiveis} | Aprovadas pendentes: 0 | Reprovadas/pendentes: ${r.questoes_reprovadas_ou_pendentes} | Já importadas: ${r.questoes_ja_importadas}.
                            </p>
                            <div class="tools"><button type="button" id="ger-imp-glob-fechar">Fechar</button></div>
                        `;
                        $("ger-imp-glob-fechar")?.addEventListener("click", () => { box.hidden = true; });
                        return;
                    }
                    box.innerHTML = `
                        <h4 style="margin:0 0 8px">Confirmar importação global — ${esc(r.fonte?.nome || fonteAtualId)}</h4>
                        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px;font-size:13px;margin-bottom:10px">
                            <div>Artigos envolvidos: <strong>${r.artigos_envolvidos}</strong></div>
                            <div>Lotes envolvidos: <strong>${r.lotes_envolvidos}</strong></div>
                            <div>Questões disponíveis: <strong>${r.questoes_disponiveis}</strong></div>
                            <div>Questões aprovadas: <strong>${r.questoes_aprovadas}</strong></div>
                            <div>Reprovadas ou pendentes: <strong>${r.questoes_reprovadas_ou_pendentes}</strong></div>
                            <div>Já importadas: <strong>${r.questoes_ja_importadas}</strong></div>
                            <div style="color:var(--green, #16a34a)">Novas questões a importar: <strong>${r.novas_questoes_para_importar}</strong></div>
                        </div>
                        <p class="muted" style="font-size:12px;margin:0 0 10px">Somente questões aprovadas e ainda não importadas serão enviadas ao banco definitivo. Questões reprovadas, pendentes ou canceladas serão ignoradas.</p>
                        <div id="ger-imp-glob-prog" hidden style="margin-bottom:10px">
                            <progress id="ger-imp-glob-barra" max="100" value="0" style="width:100%"></progress>
                            <div id="ger-imp-glob-msg" class="muted" style="font-size:12px"></div>
                        </div>
                        <div class="tools">
                            <button type="button" id="ger-imp-glob-confirmar" style="border-color:var(--green, #16a34a);color:var(--green, #16a34a);font-weight:600">Confirmar e importar ${r.novas_questoes_para_importar} questão(ões)</button>
                            <button type="button" id="ger-imp-glob-fechar">Cancelar</button>
                        </div>
                    `;
                    $("ger-imp-glob-fechar")?.addEventListener("click", () => { box.hidden = true; });
                    $("ger-imp-glob-confirmar")?.addEventListener("click", async () => {
                        const btnConf = $("ger-imp-glob-confirmar");
                        if (btnConf) btnConf.disabled = true;
                        const progBox = $("ger-imp-glob-prog");
                        if (progBox) progBox.hidden = false;
                        atualizarPainelExecucao({
                            visivel: true,
                            estadoVisual: "importando",
                            etapa: "Importando questões aprovadas...",
                            percentual: 0,
                            gemini: "Sincronizando lotes com o D1...",
                            progresso: "Iniciando importação global..."
                        });
                        try {
                            const res = await ctrl.executarImportacaoGlobal(fonteAtualId, {
                                onProgresso: (p) => {
                                    if ($("ger-imp-glob-barra")) $("ger-imp-glob-barra").value = p.percentual;
                                    if ($("ger-imp-glob-msg")) $("ger-imp-glob-msg").textContent = p.mensagem;
                                    atualizarPainelExecucao({
                                        visivel: true,
                                        estadoVisual: "importando",
                                        etapa: "Importando questões aprovadas...",
                                        percentual: p.percentual,
                                        gemini: p.mensagem,
                                        progresso: `${p.etapaAtual}/${p.totalEtapas} etapa(s)`
                                    });
                                }
                            });
                            const [prog] = await Promise.all([carregarProgresso(), carregarArtigos(), carregarLotesPendentes(), aoAtualizarBanco()]);
                            sincronizarPainelExecucaoComProgresso(prog, { forcarExibir: true, parcial: res.parcial, falhas: res.falhas });
                            box.innerHTML = `
                                <h4 style="margin:0 0 6px">${res.parcial ? "Importação global concluída com falhas parciais" : "Importação global concluída"}</h4>
                                <p style="font-size:13px;margin:0 0 8px">
                                    Lotes importados: <strong>${res.lotes_importados}/${res.total_lotes}</strong> |
                                    Novas questões inseridas: <strong>${res.total_inseridas}</strong> |
                                    Duplicadas ignoradas: <strong>${res.total_duplicadas}</strong>
                                    ${res.falhas.length ? ` | <span style="color:var(--red, #dc2626)">Falhas: ${res.falhas.length}</span>` : ""}
                                </p>
                                ${res.falhas.length ? `<ul style="font-size:12px;color:var(--red, #dc2626)">${res.falhas.map(f => `<li>${esc(f.tipo)} ${esc(f.id.slice(0, 8))}: ${esc(f.erro)}</li>`).join("")}</ul>` : ""}
                                <div class="tools"><button type="button" id="ger-imp-glob-fechar">Fechar</button></div>
                            `;
                            $("ger-imp-glob-fechar")?.addEventListener("click", () => { box.hidden = true; });
                            setStatus(`Importação global: ${res.total_inseridas} questão(ões) inserida(s)${res.parcial ? ` (${res.falhas.length} falha(s) parcial(is))` : ""}.`, res.parcial);
                        } catch (err) {
                            setStatus("Erro na importação global: " + err.message, true);
                        }
                    });
                } catch (err) {
                    box.innerHTML = `<p style="color:var(--red, #dc2626)">Erro ao preparar importação global: ${esc(err.message)}</p>`;
                    setStatus("Erro ao preparar importação global: " + err.message, true);
                }
            });

            carregarPromptsUI();
            atualizarStatusPonte();
            carregarFontes();
        }

        return {
            conectar,
            ctrl,
            carregarFontes
        };
    }

    const apiPublica = {
        PROMPTS_PADRAO,
        CONFIG_FLUXO_PADRAO,
        LIMITE_LOTE_GERADOR,
        TIMEOUT_GERACAO_PADRAO,
        validarConfigFluxo,
        interpolarPrompt,
        gerarSlug,
        calcularPercentualConclusao,
        dividirEmLotesDeDispositivos,
        selecionarArtigosParaFila,
        subdividirTextoArtigoExtenso,
        agruparArtigosParaInventario,
        agruparDispositivosParaGeracao,
        avaliarResultadoAuditoria,
        aguardarAbortavel,
        executarFluxoAutomatico,
        criarControladorFluxoAutomatico,
        extrairJsonSeguro,
        adaptarExtracaoParaFonte,
        montarPromptComContrato,
        criarPonteTampermonkey,
        criarControladorGerador,
        criarUIGerador
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = apiPublica;
    } else if (root) {
        root.LeiSecaGeradorCore = apiPublica;
        root.LeiSecaGerador = criarUIGerador();
    }
})(typeof globalThis !== "undefined" ? globalThis : window);
