import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const GeradorFE = require("../public/gerador.js");

import { rotaGerador } from "../../lei-seca-api/src/gerador.js";
import { rotaBancoAdmin, rotaBancoPublica } from "../../lei-seca-api/src/banco.js";

const API_ROOT = path.resolve(import.meta.dirname, "../../lei-seca-api");
const SCHEMA_BANCO = fs.readFileSync(path.join(API_ROOT, "schema-banco.sql"), "utf8");
const SCHEMA_GERADOR = fs.readFileSync(path.join(API_ROOT, "schema-gerador.sql"), "utf8");

function criarD1Local() {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(SCHEMA_BANCO);
    db.exec(SCHEMA_GERADOR);

    function executarStmt(sql, params) {
        const stmt = db.prepare(sql);
        const trimUpper = sql.trim().toUpperCase();
        if (trimUpper.startsWith("SELECT") || trimUpper.startsWith("PRAGMA")) {
            return { results: stmt.all(...params), meta: { changes: 0 } };
        }
        const info = stmt.run(...params);
        return { results: [], meta: { changes: Number(info.changes || 0) } };
    }

    return {
        prepare(sql) {
            function makeBound(bound) {
                return {
                    _sql: sql,
                    _bound: bound,
                    bind(...args) { return makeBound(args); },
                    async run() { return executarStmt(sql, bound); },
                    async first() { return db.prepare(sql).get(...bound) ?? null; },
                    async all() { return { results: db.prepare(sql).all(...bound) }; }
                };
            }
            return makeBound([]);
        },
        async batch(statements) {
            const res = [];
            db.exec("BEGIN");
            try {
                for (const s of statements) {
                    res.push(executarStmt(s._sql, s._bound));
                }
                db.exec("COMMIT");
                return res;
            } catch (err) {
                db.exec("ROLLBACK");
                throw err;
            }
        }
    };
}

function criarFetcherIntegrado(env, opcoes = {}) {
    return async (urlStr, init = {}) => {
        if (opcoes.falharRede && opcoes.falharRede()) {
            throw new Error("Failed to fetch (simulação offline)");
        }
        const pathname = urlStr.replace(/^\/api/, "");
        const req = new Request(`https://api.local${pathname}`, {
            method: init.method || "GET",
            headers: init.headers || {},
            body: init.body
        });
        const json = (data, status = 200) =>
            new Response(JSON.stringify(data), {
                status,
                headers: { "Content-Type": "application/json" }
            });

        if (pathname.startsWith("/gerador/")) {
            return await rotaGerador(req, env, json);
        }
        if (pathname === "/banco/catalogo" || pathname === "/banco/questoes") {
            return await rotaBancoPublica(req, env, json);
        }
        return await rotaBancoAdmin(req, env, json);
    };
}

function criarStorageMemoria() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k)
    };
}

test("1. Ponte Tampermonkey simulada: disponibilidade, extração, geração, timeout, cancelamento e duplicatas/atrasos", async () => {
    let responderAtrasada = null;
    const ponte = GeradorFE.criarPonteTampermonkey({
        adaptadorSimulado: {
            enviar(msg, responder) {
                if (msg.tipo === "PING") {
                    responder({ versao: "0.3-simulada", extrator: true });
                } else if (msg.tipo === "EXTRAIR_LEGISLACAO") {
                    responder({
                        nome: "Lei Orgânica Simulada",
                        versao_fonte: "2026-11-29",
                        blocos: [{ ordem: 1, tipo: "artigo", texto: "Art. 1º..." }],
                        artigos: [{ ordem: 1, referencia: "Art. 1º", contexto_hierarquico: "Título I", texto: "Art. 1º..." }]
                    });
                } else if (msg.tipo === "GERAR_COM_GEMINI") {
                    if (msg.payload.tipo === "timeout") {
                        responderAtrasada = responder;
                        return; // não responde -> força timeout
                    }
                    // Simula resposta normal seguida de resposta duplicada
                    const r1 = responder({ resposta_ia_bruta: "[]", questoes_estruturadas: [] });
                    const r2 = responder({ resposta_ia_bruta: "[duplicada]", questoes_estruturadas: [] });
                    assert.equal(r1.ignorada, false);
                    assert.equal(r2.ignorada, true);
                }
            }
        }
    });

    const disp = await ponte.verificarDisponibilidade();
    assert.equal(disp.disponivel, true);
    assert.equal(disp.versao, "0.3-simulada");

    const ext = await ponte.solicitarExtracao({ url: "https://leismunicipais.com.br/exemplo" });
    assert.equal(ext.nome, "Lei Orgânica Simulada");

    const ger = await ponte.solicitarGeracao({ idLote: "lote-1", tipo: "geracao", prompt: "teste" });
    assert.deepEqual(ger.questoes_estruturadas, []);

    // Timeout + resposta atrasada ignorada
    await assert.rejects(
        () => ponte.solicitarGeracao({ idLote: "lote-2", tipo: "timeout", prompt: "teste", timeoutMs: 30 }),
        /Timeout na ponte/
    );
    const atrasada = responderAtrasada({ resposta_ia_bruta: "tarde demais" });
    assert.equal(atrasada.ignorada, true);
});

test("2. Prompts: configuração, salvamento, restauração e interpolação de variáveis", () => {
    const ctrl = GeradorFE.criarControladorGerador({ storage: criarStorageMemoria() });
    const padrao = ctrl.lerPrompts();
    assert.ok(padrao.inventario.includes("{{nome_lei}}"));

    ctrl.salvarPrompts({ geracao: "Lei: {{nome_lei}} ({{slug}}) - {{chaves_canonicas}}" });
    assert.equal(
        ctrl.interpolarPrompt(ctrl.lerPrompts().geracao, {
            nome_lei: "Lei Teste",
            slug: "lei-teste",
            chaves_canonicas: ["k1"]
        }),
        'Lei: Lei Teste (lei-teste) - [\n  "k1"\n]'
    );

    const restaurado = ctrl.restaurarPrompts();
    assert.equal(restaurado.geracao, GeradorFE.PROMPTS_PADRAO.geracao);
});

test("3. Integração ponta a ponta: cadastro, retomada em outro navegador, falha de rede, fila local, importação idempotente e desfazimento", async () => {
    const env = { DB: criarD1Local() };
    let offline = false;
    const fetcher = criarFetcherIntegrado(env, { falharRede: () => offline });

    // Navegador A
    const navA = GeradorFE.criarControladorGerador({ fetcher, storage: criarStorageMemoria() });

    // Cadastra fonte com artigos de numeração repetida em contextos distintos
    const rFonte = await navA.cadastrarFonte({
        legislacao: "lei-fe",
        nome: "Lei Frontend Teste",
        versao_fonte: "v1",
        blocos: [
            { ordem: 1, tipo: "titulo", texto: "TÍTULO I" },
            { ordem: 2, tipo: "artigo", texto: "Art. 1º Permanente" },
            { ordem: 3, tipo: "artigo", texto: "Art. 1º Transitório" }
        ],
        artigos: [
            { ordem: 1, referencia: "Art. 1º", contexto_hierarquico: "Permanente", texto: "Art. 1º Permanente" },
            { ordem: 2, referencia: "Art. 1º", contexto_hierarquico: "ADCT", texto: "Art. 1º Transitório" }
        ]
    });
    const idFonte = rFonte.fonte.id;

    // Navegador B (outro computador, storage vazio) consulta progresso e artigos no D1
    const navB = GeradorFE.criarControladorGerador({ fetcher, storage: criarStorageMemoria() });
    const artsB = (await navB.listarArtigos(idFonte)).artigos;
    assert.equal(artsB.length, 2);
    assert.notEqual(artsB[0].id, artsB[1].id);

    // Cria lote para o Art. 1º Permanente
    const lote = (await navB.criarLote({ id_fonte: idFonte, artigos_ids: [artsB[0].id] })).lote;
    const inv = await navB.registrarInventario(lote.id, [
        { id_artigo: artsB[0].id, caminho_dispositivo: "caput", dispositivo_rotulo: "Art. 1º, caput", texto_legal: "Art. 1º Permanente", elegibilidade: "elegivel" }
    ]);
    const chave = inv.dispositivos[0].chave_canonica;

    // Simula falha de conexão ao persistir resposta -> salva na fila local recuperável
    offline = true;
    const payloadResp = {
        prompt_utilizado: "prompt-teste",
        questoes_estruturadas: [{
            chave_canonica: chave,
            questao: {
                id: 1,
                legislacao: "lei-fe",
                nome_lei: "Lei Frontend Teste",
                bloco: "Permanente",
                tema: "Geral",
                dispositivo: "Art. 1º, caput",
                afirmativa: "Afirmativa de integração frontend.",
                gabarito: true,
                explicacao: "Conforme Art. 1º.",
                texto_legal: "Art. 1º Permanente"
            }
        }]
    };
    const rOffline = await navB.persistirRespostaComFallback(lote.id, payloadResp);
    assert.equal(rOffline.sincronizado, false);
    assert.equal(rOffline.salvoLocalmente, true);
    assert.equal(navB.lerFilaRespostasLocais().length, 1);

    // Reconecta e sincroniza fila local
    offline = false;
    const rSync = await navB.sincronizarFilaLocal();
    assert.equal(rSync[0].sincronizado, true);
    assert.equal(navB.lerFilaRespostasLocais().length, 0);

    // Valida e importa com idempotência
    const rVal = await navB.validarLote(lote.id);
    assert.equal(rVal.ok, true);

    const rImp1 = await navB.importarLote(lote.id, { chaveIdempotencia: lote.chave_idempotencia });
    assert.equal(rImp1.total_inseridas, 1);

    const rImp2 = await navB.importarLote(lote.id, { chaveIdempotencia: lote.chave_idempotencia });
    assert.equal(rImp2.idempotente, true);

    // Percentual real de conclusão: 1 de 2 artigos = 50%
    const prog1 = await navB.obterProgresso(idFonte);
    assert.equal(navB.calcularPercentualConclusao(prog1), 50);

    // Desfaz importação -> progresso volta para 0%
    await navB.desfazerImportacao(rImp1.id_importacao);
    const prog2 = await navB.obterProgresso(idFonte);
    assert.equal(navB.calcularPercentualConclusao(prog2), 0);
});

test("4. Divisão automática de lotes (>25 dispositivos) e resposta inválida persistida sem descarte", async () => {
    const env = { DB: criarD1Local() };
    const ctrl = GeradorFE.criarControladorGerador({
        fetcher: criarFetcherIntegrado(env),
        storage: criarStorageMemoria()
    });

    const disps = Array.from({ length: 30 }, (_, i) => ({ id: `d${i + 1}` }));
    const fatias = ctrl.dividirEmLotesDeDispositivos(disps);
    assert.equal(fatias.length, 2);
    assert.equal(fatias[0].length, 25);
    assert.equal(fatias[1].length, 5);

    const rFonte = await ctrl.cadastrarFonte({
        legislacao: "lei-inv",
        nome: "Lei Inválida",
        versao_fonte: "v1",
        artigos: [{ ordem: 1, referencia: "Art. 1º", texto: "Art. 1º" }]
    });
    const arts = (await ctrl.listarArtigos(rFonte.fonte.id)).artigos;
    const lote = (await ctrl.criarLote({ id_fonte: rFonte.fonte.id, artigos_ids: [arts[0].id] })).lote;

    const rInvalida = await ctrl.persistirRespostaComFallback(lote.id, {
        resposta_ia_bruta: "{ json invalido"
    });
    assert.equal(rInvalida.sincronizado, true);
    assert.equal(rInvalida.invalida, true);
    const loteSalvo = (await ctrl.obterLote(lote.id)).lote;
    assert.equal(loteSalvo.resposta_ia_bruta, "{ json invalido");
});


// ============================================================================
// Testes do Fluxo Automático Aperfeiçoado (Seção 15 — 18 cenários)
// ============================================================================

test("5. Seleção automática (sem artigos selecionados), seleção manual, exclusão de concluídos e limites de inventário/geração", () => {
    const artigos = [
        { id: "a3", ordem: 3, estado: "pendente", referencia: "Art. 3º", texto_estruturado: { texto: "Art. 3º " + "x".repeat(4000) } },
        { id: "a1", ordem: 1, estado: "importado", referencia: "Art. 1º", texto_estruturado: { texto: "Art. 1º concluído" } },
        { id: "a2", ordem: 2, estado: "concluido_sem_questoes", referencia: "Art. 2º", texto_estruturado: { texto: "Art. 2º sem questões" } },
        { id: "a4", ordem: 4, estado: "processando", referencia: "Art. 4º", texto_estruturado: { texto: "Art. 4º " + "y".repeat(4000) } },
        { id: "a5", ordem: 5, estado: "pendente", referencia: "Art. 5º", texto_estruturado: { texto: "Art. 5º " + "z".repeat(4000) } },
        { id: "a6", ordem: 6, estado: "pendente", referencia: "Art. 6º", texto_estruturado: { texto: "Art. 6º curto" } }
    ];

    // 1 e 3: Sem artigos selecionados -> inclui apenas não concluídos em ordem crescente
    const filaAuto = GeradorFE.selecionarArtigosParaFila(artigos, []);
    assert.deepEqual(filaAuto.map(a => a.id), ["a3", "a4", "a5", "a6"]);

    // 2: Com seleção manual -> apenas os selecionados não concluídos
    const filaManual = GeradorFE.selecionarArtigosParaFila(artigos, ["a1", "a5"]);
    assert.deepEqual(filaManual.map(a => a.id), ["a5"]);

    // 5 e 6: Inventário fracionado respeitando simultaneamente maxArtigos e maxChars
    const lotesInv = GeradorFE.agruparArtigosParaInventario(filaAuto, { maxArtigosInventario: 2, maxCharsInventario: 5000 });
    assert.equal(lotesInv.length, 3); // a3 (4k), a4 (4k), a5+a6 (4k+curto)
    assert.ok(lotesInv.every(g => g.length <= 2));

    // 8: Subdivisão de artigo excepcionalmente extenso
    const artGigante = {
        id: "ag",
        ordem: 10,
        referencia: "Art. 10",
        texto_estruturado: { texto: "Art. 10 Caput\n" + Array.from({ length: 40 }, (_, i) => `§ ${i + 1}º ` + "texto ".repeat(30)).join("\n") }
    };
    const partes = GeradorFE.subdividirTextoArtigoExtenso(artGigante, 1500);
    assert.ok(partes.length > 1);
    assert.ok(partes[1]._texto_parte.includes("[Contexto: Art. 10 Caput]"));

    // 7: Geração com >25 dispositivos respeita teto absoluto de 25 e limite configurável (15)
    const disps30 = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, texto_legal: "Texto curto", referencia_hierarquica: "Art. 1" }));
    const cfgClamp = GeradorFE.validarConfigFluxo({ maxDispositivosGeracao: 99 });
    assert.equal(cfgClamp.maxDispositivosGeracao, 25);
    const lotesGer15 = GeradorFE.agruparDispositivosParaGeracao(disps30, { maxDispositivosGeracao: 15, maxCharsGeracao: 50000 });
    assert.equal(lotesGer15.length, 2);
    assert.equal(lotesGer15[0].length, 15);
    assert.equal(lotesGer15[1].length, 15);
});

test("6. Fluxo automático completo: inventário fracionado, retomada parcial, auditoria por lote, prompts personalizados e bloqueio de importação automática", async () => {
    const env = { DB: criarD1Local() };
    const fetcher = criarFetcherIntegrado(env);
    const storage = criarStorageMemoria();
    const promptsEnviados = [];

    const ponte = GeradorFE.criarPonteTampermonkey({
        adaptadorSimulado: {
            enviar(msg, responder) {
                if (msg.tipo !== "GERAR_COM_GEMINI") return responder({ versao: "1.4", extrator: true });
                promptsEnviados.push({ tipo: msg.payload.tipo, prompt: msg.payload.prompt });
                if (msg.payload.tipo === "inventario") {
                    const ids = [...msg.payload.prompt.matchAll(/\[id_artigo:\s*([0-9a-f-]+)\]/gi)].map(m => m[1]);
                    return responder({
                        json: {
                            dispositivos: ids.map((idArt, idx) => ({
                                id_artigo: idArt,
                                caminho_dispositivo: "caput",
                                dispositivo_rotulo: `Art. ${idx + 1}º, caput`,
                                texto_legal: `Texto do artigo ${idx + 1}`,
                                elegibilidade: "elegivel"
                            }))
                        },
                        textoOriginal: "{}"
                    });
                }
                if (msg.payload.tipo === "geracao") {
                    const chaves = [...msg.payload.prompt.matchAll(/"([a-z0-9-]+::[^"]+)"/g)].map(m => m[1]);
                    const unicas = [...new Set(chaves)];
                    return responder({
                        json: unicas.map((ch, idx) => ({
                            chave_canonica: ch,
                            questao: {
                                id: idx + 1,
                                legislacao: "lom-auto",
                                nome_lei: "LOM Auto",
                                bloco: "Título I",
                                tema: "Tema",
                                dispositivo: `Art. ${idx + 1}º, caput`,
                                afirmativa: `Afirmativa única ${ch}`,
                                gabarito: true,
                                explicacao: "Explicação objetiva.",
                                texto_legal: `Texto do artigo ${idx + 1}`
                            }
                        })),
                        textoOriginal: "[]"
                    });
                }
                if (msg.payload.tipo === "auditoria") {
                    return responder({
                        json: { resumo: "OK", achados: [{ indice: 1, dispositivo: "Art. 1º", severidade: "ok", problema: "Nenhum", sugestao: "Manter" }] },
                        textoOriginal: "{}"
                    });
                }
            }
        }
    });

    const ctrl = GeradorFE.criarControladorGerador({ fetcher, storage, ponte });
    // 15: Preservação de prompts personalizados
    ctrl.salvarPrompts({
        inventario: "DIRETRIZ_CUSTOM_INV {{nome_lei}}\n{{texto_legal}}",
        geracao: "DIRETRIZ_CUSTOM_GER {{nome_lei}}\n{{chaves_canonicas}}",
        auditoria: "DIRETRIZ_CUSTOM_AUD {{nome_lei}}\n{{questoes_anteriores}}"
    });

    const rFonte = await ctrl.cadastrarFonte({
        legislacao: "lom-auto",
        nome: "LOM Auto",
        versao_fonte: "v1",
        artigos: [
            { ordem: 1, referencia: "Art. 1º", texto: "Art. 1º texto" },
            { ordem: 2, referencia: "Art. 2º", texto: "Art. 2º texto" },
            { ordem: 3, referencia: "Art. 3º", texto: "Art. 3º texto" }
        ]
    });

    // Executa sem selecionar artigos manualmente
    const res = await GeradorFE.executarFluxoAutomatico(ctrl, {
        idFonte: rFonte.fonte.id,
        nomeLei: "LOM Auto",
        selecionadosIds: [],
        config: { maxArtigosInventario: 2, maxDispositivosGeracao: 2, intervaloMs: 0, auditoriaAutomatica: true }
    });

    // 9 e 10: 2 lotes de inventário + 2 lotes de geração + 2 auditorias individuais
    assert.equal(res.lotesCriados.length, 2);
    assert.equal(res.questoesGeradas, 3);
    assert.equal(res.questoesAprovadas, 3);
    assert.equal(res.questoesReprovadas, 0);
    assert.equal(Object.keys(res.auditorias).length, 2);

    // 15: Prompts personalizados preservados
    assert.ok(promptsEnviados.some(p => p.tipo === "inventario" && p.prompt.includes("DIRETRIZ_CUSTOM_INV")));
    assert.ok(promptsEnviados.some(p => p.tipo === "geracao" && p.prompt.includes("DIRETRIZ_CUSTOM_GER")));
    assert.ok(promptsEnviados.some(p => p.tipo === "auditoria" && p.prompt.includes("DIRETRIZ_CUSTOM_AUD")));

    // 16: Bloqueio de importação automática sem confirmação -> nenhuma questão importada no D1
    const prog = await ctrl.obterProgresso(rFonte.fonte.id);
    assert.equal(prog.resumo_artigos.importado || 0, 0);
});

test("7. Pausa, cancelamento, falha no meio do processamento, resposta inválida e compatibilidade com Tampermonkey v1.4", async () => {
    const env = { DB: criarD1Local() };
    const fetcher = criarFetcherIntegrado(env);
    const storage = criarStorageMemoria();
    let chamadas = 0;

    const ponteFalha = GeradorFE.criarPonteTampermonkey({
        adaptadorSimulado: {
            enviar(msg, responder) {
                chamadas++;
                if (chamadas === 1) return responder({ json: null, textoOriginal: "nao-e-json" });
                return responder({ json: {}, textoOriginal: "{}" });
            }
        }
    });

    const ctrl = GeradorFE.criarControladorGerador({ fetcher, storage, ponte: ponteFalha });
    const rFonte = await ctrl.cadastrarFonte({
        legislacao: "lei-falha",
        nome: "Lei Falha",
        versao_fonte: "v1",
        artigos: [
            { ordem: 1, referencia: "Art. 1º", texto: "Art. 1º" },
            { ordem: 2, referencia: "Art. 2º", texto: "Art. 2º" }
        ]
    });

    // 11 e 14: Resposta inválida do Gemini interrompe com segurança
    await assert.rejects(
        () => GeradorFE.executarFluxoAutomatico(ctrl, {
            idFonte: rFonte.fonte.id,
            config: { maxArtigosInventario: 1, intervaloMs: 0, maxTentativas: 0 }
        }),
        /JSON inválido/
    );

    // 13: Pausa controlada
    const resPausa = await GeradorFE.executarFluxoAutomatico(ctrl, {
        idFonte: rFonte.fonte.id,
        config: { maxArtigosInventario: 1, intervaloMs: 0 },
        devePausar: () => true
    });
    assert.equal(resPausa.pausado, true);

    // 13: Cancelamento controlado
    const resCancel = await GeradorFE.executarFluxoAutomatico(ctrl, {
        idFonte: rFonte.fonte.id,
        config: { maxArtigosInventario: 1, intervaloMs: 0 },
        deveCancelar: () => true
    });
    assert.equal(resCancel.cancelado, true);

    // 17 e 18: Compatibilidade com Tampermonkey v1.4 e URLs (lei orgânica, ordinária, complementar)
    const userScript = fs.readFileSync(path.resolve(import.meta.dirname, "../lei-seca-integracao.user.js"), "utf8");
    assert.match(userScript, /@version\s+(?:1\.[4-9]|2\.\d+)/);
    const m = userScript.match(/function endpoint\(input\) \{[\s\S]*?\n    \}/);
    const endpointFn = eval("(" + m[0] + ")");
    assert.equal(
        endpointFn("https://leis.org/municipais/pr/curitiba/lei-organica"),
        "https://api.v2.leismunicipais.com.br/v2/municipais/normas/curitiba-pr/lei-organica"
    );
    assert.equal(
        endpointFn("https://leis.org/municipais/pr/curitiba/lei/lei-ordinaria/2020/15600/x"),
        "https://api.v2.leismunicipais.com.br/v2/municipais/normas/lei-ordinaria-n-15600-2020-curitiba-pr"
    );
    assert.equal(
        endpointFn("https://leis.org/municipais/pr/curitiba/lei/lei-complementar/2017/101/x"),
        "https://api.v2.leismunicipais.com.br/v2/municipais/normas/lei-complementar-n-101-2017-curitiba-pr"
    );
});


test("8. Controlador centralizado de fluxo: cancelamento assíncrono com AbortController, resposta tardia ignorada, pausa segura e timeout de pausa", async () => {
    const env = { DB: criarD1Local() };
    const fetcher = criarFetcherIntegrado(env);
    const storage = criarStorageMemoria();

    // Cenário A: Cancelamento durante Promise pendente da ponte + propagação de CANCELAR + resposta tardia ignorada
    let responderPendente = null;
    const canceladosNaPonte = [];
    const transicoesA = [];
    const ponteAsync = GeradorFE.criarPonteTampermonkey({
        adaptadorSimulado: {
            enviar(msg, responder) {
                if (msg.tipo === "GERAR_COM_GEMINI") {
                    responderPendente = responder;
                    return; // mantém pendente
                }
            },
            cancelar(requestId) {
                canceladosNaPonte.push(requestId);
            }
        }
    });

    const ctrlA = GeradorFE.criarControladorGerador({ fetcher, storage, ponte: ponteAsync });
    const rFonte = await ctrlA.cadastrarFonte({
        legislacao: "lei-ctrl",
        nome: "Lei Controle",
        versao_fonte: "v1",
        artigos: [
            { ordem: 1, referencia: "Art. 1º", texto: "Art. 1º texto" },
            { ordem: 2, referencia: "Art. 2º", texto: "Art. 2º texto" }
        ]
    });

    const fluxoA = GeradorFE.criarControladorFluxoAutomatico(ctrlA, {
        onEstado: (s) => transicoesA.push(s.estado)
    });

    const promA = fluxoA.iniciar({
        idFonte: rFonte.fonte.id,
        nomeLei: "Lei Controle",
        config: { maxArtigosInventario: 1, intervaloMs: 5000 }
    });

    // Impede execução simultânea
    await assert.rejects(() => fluxoA.iniciar({ idFonte: rFonte.fonte.id }), /Já existe uma execução em andamento/);

    // Aguarda a solicitação chegar à ponte
    for (let i = 0; i < 20 && !responderPendente; i++) {
        await new Promise(r => setTimeout(r, 10));
    }
    assert.ok(responderPendente, "Solicitação deveria estar pendente na ponte");

    // Simula clique no botão Cancelar
    fluxoA.cancelar();
    const resA = await promA;

    assert.equal(resA.cancelado, true);
    assert.equal(fluxoA.obterEstado().estado, "cancelado");
    assert.ok(transicoesA.includes("executando") && transicoesA.includes("cancelando") && transicoesA.includes("cancelado"));
    assert.equal(canceladosNaPonte.length, 1, "CANCELAR deve ser propagado para a ponte");

    // Resposta tardia após cancelamento deve ser ignorada
    const tardia = responderPendente({ json: { dispositivos: [] }, textoOriginal: "{}" });
    assert.equal(tardia.ignorada, true);

    // Cenário B: Pausa com timeout definido quando solicitação trava
    let responderTravada = null;
    const ponteTravada = GeradorFE.criarPonteTampermonkey({
        adaptadorSimulado: {
            enviar(msg, responder) {
                if (msg.tipo === "GERAR_COM_GEMINI") {
                    responderTravada = responder;
                }
            }
        }
    });
    const ctrlB = GeradorFE.criarControladorGerador({ fetcher, storage, ponte: ponteTravada });
    const transicoesB = [];
    const fluxoB = GeradorFE.criarControladorFluxoAutomatico(ctrlB, {
        pausaTimeoutMs: 40,
        onEstado: (s) => transicoesB.push(s.estado)
    });

    const promB = fluxoB.iniciar({
        idFonte: rFonte.fonte.id,
        nomeLei: "Lei Controle",
        config: { maxArtigosInventario: 1, intervaloMs: 0 }
    });
    for (let i = 0; i < 20 && !responderTravada; i++) {
        await new Promise(r => setTimeout(r, 10));
    }

    // Simula clique no botão Pausar -> entra em 'pausando' e após 40ms força pausa segura
    fluxoB.pausar();
    assert.equal(fluxoB.obterEstado().estado, "pausando");
    const resB = await promB;
    assert.equal(resB.pausado, true);
    assert.equal(fluxoB.obterEstado().estado, "pausado");
    assert.ok(transicoesB.includes("pausando") && transicoesB.includes("pausado"));
});
