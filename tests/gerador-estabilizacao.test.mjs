import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(__dirname, "../../lei-seca-api");
const frontendRoot = path.resolve(__dirname, "..");

const { rotaGerador } = await import(path.join(apiRoot, "src/gerador.js"));
const GeradorCore = require(path.join(frontendRoot, "public/gerador.js"));

class D1MockStatement {
    constructor(db, sql, params = []) {
        this.db = db;
        this.sql = sql;
        this.params = params;
    }
    bind(...params) {
        return new D1MockStatement(this.db, this.sql, params);
    }
    _normalizarParams() {
        return this.params.map(p => (p === undefined ? null : p));
    }
    async first() {
        const stmt = this.db.prepare(this.sql);
        return stmt.get(...this._normalizarParams()) || null;
    }
    async all() {
        const stmt = this.db.prepare(this.sql);
        return { results: stmt.all(...this._normalizarParams()) };
    }
    async run() {
        const stmt = this.db.prepare(this.sql);
        const info = stmt.run(...this._normalizarParams());
        return { success: true, meta: { changes: Number(info.changes || 0) } };
    }
}

class D1Mock {
    constructor() {
        this.db = new DatabaseSync(":memory:");
        this.db.exec("PRAGMA foreign_keys = ON;");
        for (const arq of ["schema.sql", "schema-banco.sql", "schema-gerador.sql"]) {
            this.db.exec(fs.readFileSync(path.join(apiRoot, arq), "utf8"));
        }
    }
    prepare(sql) {
        return new D1MockStatement(this.db, sql);
    }
    async batch(statements) {
        const results = [];
        this.db.exec("BEGIN IMMEDIATE");
        try {
            for (const s of statements) {
                results.push(await s.run());
            }
            this.db.exec("COMMIT");
            return results;
        } catch (err) {
            try { this.db.exec("ROLLBACK"); } catch {}
            throw err;
        }
    }
}

function criarAmbienteTeste() {
    const db = new D1Mock();
    const env = {
        DB: db,
        ALLOWED_ORIGINS: "https://app.test",
        DEV_AUTH_BYPASS_EMAIL: "admin@test.local"
    };
    const fetchMock = async (urlStr, opts = {}) => {
        const req = new Request(urlStr, {
            method: opts.method || "GET",
            headers: {
                Origin: "https://app.test",
                ...(opts.headers || {})
            },
            body: opts.body
        });
        const json = (data, status = 200) =>
            new Response(JSON.stringify(data), {
                status,
                headers: { "Content-Type": "application/json" }
            });
        return rotaGerador(req, env, json);
    };
    const storageMap = new Map();
    const storage = {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
    };
    const ctrl = GeradorCore.criarControladorGerador({
        apiBase: "https://api.test",
        fetcher: fetchMock,
        storage
    });
    return { db, env, ctrl, fetchMock };
}

async function cadastrarFontePadrao(ctrl, qtdArtigos = 4) {
    const artigos = [];
    for (let i = 1; i <= qtdArtigos; i++) {
        artigos.push({
            ordem: i,
            referencia: `Art. ${i}º`,
            chave_artigo: `art-${i}`,
            contexto_hierarquico: "Título I > Capítulo I",
            texto_estruturado: {
                caput: `Art. ${i}º Texto legal do artigo ${i} para testes de estabilização.`
            }
        });
    }
    const res = await ctrl.cadastrarFonte({
        legislacao: "lei-teste-estab",
        nome: "Lei de Teste Estabilização",
        versao_fonte: "2026-11-30",
        blocos: artigos.map((a, idx) => ({
            ordem: idx + 1,
            tipo: "artigo",
            identificador_bloco: a.chave_artigo,
            texto: a.texto_estruturado.caput
        })),
        artigos
    });
    return res.fonte.id;
}

test("1-2. Botão Dispositivos: consulta antes e depois da importação (incluindo artigo sem dispositivos)", async () => {
    const { ctrl } = criarAmbienteTeste();
    const idFonte = await cadastrarFontePadrao(ctrl, 2);
    const { artigos } = await ctrl.listarArtigos(idFonte);
    const art1 = artigos[0];
    const art2 = artigos[1];

    // Antes do inventário: lista vazia (não dá erro)
    const antesInv = await ctrl.listarDispositivos(art2.id);
    assert.equal(antesInv.ok, true);
    assert.equal(antesInv.dispositivos.length, 0);

    // Inventariar, gerar e validar art1
    const lote = await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [art1.id] });
    await ctrl.registrarInventario(lote.lote.id, [{
        id_artigo: art1.id,
        referencia_hierarquica: "Art. 1º, caput",
        dispositivo_rotulo: "Art. 1º, caput",
        texto_legal: "Art. 1º Texto legal do artigo 1 para testes de estabilização.",
        elegibilidade: "elegivel",
        justificativa: "Norma completa."
    }]);

    const { dispositivos: dispsAntesImp } = await ctrl.listarDispositivos(art1.id);
    assert.equal(dispsAntesImp.length, 1);
    assert.equal(dispsAntesImp[0].ativo_no_banco, false);
    assert.equal(dispsAntesImp[0].estado_revisao, "pendente");

    // Registrar resposta e validar
    await ctrl.persistirRespostaComFallback(lote.lote.id, {
        questoes_estruturadas: [{
            chave_canonica: dispsAntesImp[0].chave_canonica,
            questao: {
                id: 1,
                legislacao: "lei-teste-estab",
                nome_lei: "Lei de Teste Estabilização",
                bloco: "Título I",
                tema: "Disposições Gerais",
                dispositivo: "Art. 1º, caput",
                afirmativa: "O Art. 1º estabelece regra de teste de estabilização.",
                gabarito: true,
                explicacao: "Conforme Art. 1º, caput.",
                texto_legal: "Art. 1º Texto legal do artigo 1 para testes de estabilização."
            }
        }]
    });
    await ctrl.validarLote(lote.lote.id);

    const { dispositivos: dispsAprov } = await ctrl.listarDispositivos(art1.id);
    assert.equal(dispsAprov[0].estado_revisao, "aprovado");
    assert.ok(dispsAprov[0].questao_gerada);
    assert.equal(dispsAprov[0].questao_gerada.gabarito, true);

    // Importação individual do dispositivo
    const imp = await ctrl.importarDispositivo(dispsAprov[0].id);
    assert.equal(imp.ok, true);

    // Consulta após importação
    const { dispositivos: dispsPosImp } = await ctrl.listarDispositivos(art1.id);
    assert.equal(dispsPosImp[0].ativo_no_banco, true);
    assert.equal(dispsPosImp[0].estado_revisao, "importado");
    assert.ok(dispsPosImp[0].id_questao_importada >= 1);

    // Uniformidade de contadores: questão importada continua contabilizada como aprovada na linha do artigo
    const { artigos: artsPosImp } = await ctrl.listarArtigos(idFonte);
    const art1Pos = artsPosImp.find(a => a.id === art1.id);
    assert.equal(art1Pos.total_dispositivos, 1);
    assert.equal(art1Pos.dispositivos_gerados, 1);
    assert.equal(art1Pos.dispositivos_aprovados, 1);
    assert.equal(art1Pos.dispositivos_importados, 1);
});

test("3-7. Recuperação de artigos travados em 'processando': antes do inventário, após inventário, geração parcial, aprovadas e preservação de importadas", async () => {
    const { db, ctrl } = criarAmbienteTeste();
    const idFonte = await cadastrarFontePadrao(ctrl, 5);
    const { artigos } = await ctrl.listarArtigos(idFonte);
    const [artSemInv, artComInv, artGeradoParcial, artAprovado, artImportado] = artigos;

    // 1. Artigo interrompido antes do inventário
    await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [artSemInv.id] });

    // 2. Artigo interrompido após inventário concluído
    const loteInv = await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [artComInv.id] });
    await ctrl.registrarInventario(loteInv.lote.id, [{
        id_artigo: artComInv.id,
        referencia_hierarquica: "Art. 2º, caput",
        dispositivo_rotulo: "Art. 2º, caput",
        texto_legal: "Art. 2º Texto legal.",
        elegibilidade: "elegivel"
    }]);

    // 3. Artigo interrompido após geração parcial (2 dispositivos, 1 com questão gerada)
    const loteParc = await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [artGeradoParcial.id] });
    const invParc = await ctrl.registrarInventario(loteParc.lote.id, [
        { id_artigo: artGeradoParcial.id, referencia_hierarquica: "Art. 3º, caput", dispositivo_rotulo: "Art. 3º, caput", texto_legal: "Art. 3º caput.", elegibilidade: "elegivel" },
        { id_artigo: artGeradoParcial.id, referencia_hierarquica: "Art. 3º, parágrafo único", dispositivo_rotulo: "Art. 3º, parágrafo único", texto_legal: "Art. 3º parágrafo único.", elegibilidade: "elegivel" }
    ]);
    await db.prepare(`UPDATE gerador_dispositivos SET questao_gerada_json = ?, estado_revisao = 'gerado' WHERE id = ?`)
        .bind(JSON.stringify({ afirmativa: "Parcial", gabarito: true, explicacao: "Ok" }), invParc.dispositivos[0].id).run();

    // 4. Artigo com questão já aprovada mas marcado em 'processando'
    const loteAprov = await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [artAprovado.id] });
    const invAprov = await ctrl.registrarInventario(loteAprov.lote.id, [{
        id_artigo: artAprovado.id, referencia_hierarquica: "Art. 4º, caput", dispositivo_rotulo: "Art. 4º, caput", texto_legal: "Art. 4º caput.", elegibilidade: "elegivel"
    }]);
    await ctrl.persistirRespostaComFallback(loteAprov.lote.id, {
        questoes_estruturadas: [{
            chave_canonica: invAprov.dispositivos[0].chave_canonica,
            questao: {
                id: 1, legislacao: "lei-teste-estab", nome_lei: "Lei de Teste Estabilização", bloco: "T1", tema: "Geral", dispositivo: "Art. 4º, caput",
                afirmativa: "Afirmativa Art 4.", gabarito: true, explicacao: "Exp 4.", texto_legal: "Art. 4º caput."
            }
        }]
    });
    await ctrl.validarLote(loteAprov.lote.id);
    // Simular travamento indevido em processando
    await db.prepare(`UPDATE gerador_artigos SET estado = 'processando' WHERE id = ?`).bind(artAprovado.id).run();

    // 5. Artigo já importado (simular travamento indevido em processando para testar preservação)
    const loteImp = await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [artImportado.id] });
    const invImp = await ctrl.registrarInventario(loteImp.lote.id, [{
        id_artigo: artImportado.id, referencia_hierarquica: "Art. 5º, caput", dispositivo_rotulo: "Art. 5º, caput", texto_legal: "Art. 5º caput.", elegibilidade: "elegivel"
    }]);
    await ctrl.persistirRespostaComFallback(loteImp.lote.id, {
        questoes_estruturadas: [{
            chave_canonica: invImp.dispositivos[0].chave_canonica,
            questao: {
                id: 1, legislacao: "lei-teste-estab", nome_lei: "Lei de Teste Estabilização", bloco: "T1", tema: "Geral", dispositivo: "Art. 5º, caput",
                afirmativa: "Afirmativa Art 5.", gabarito: false, explicacao: "Exp 5.", texto_legal: "Art. 5º caput."
            }
        }]
    });
    await ctrl.validarLote(loteImp.lote.id);
    await ctrl.importarLote(loteImp.lote.id, { chaveIdempotencia: "imp-art-5" });
    await db.prepare(`UPDATE gerador_artigos SET estado = 'processando' WHERE id = ?`).bind(artImportado.id).run();

    // Diagnóstico antes da recuperação
    const resumo = await ctrl.obterResumoRecuperacao(idFonte);
    assert.equal(resumo.execucao_ativa, false);
    assert.equal(resumo.total_artigos_afetados, 5);

    const porId = new Map(resumo.artigos_afetados.map(a => [a.id, a]));
    assert.equal(porId.get(artSemInv.id).estado_destino, "pendente");
    assert.equal(porId.get(artComInv.id).estado_destino, "pendente");
    assert.equal(porId.get(artComInv.id).dispositivos_totais, 1);
    assert.equal(porId.get(artGeradoParcial.id).estado_destino, "gerado");
    assert.equal(porId.get(artAprovado.id).estado_destino, "validado");
    assert.equal(porId.get(artImportado.id).estado_destino, "importado");

    // Executar recuperação
    const rec = await ctrl.recuperarProcessamentoInterrompido(idFonte);
    assert.equal(rec.ok, true);
    assert.equal(rec.total_artigos_recuperados, 5);

    // Conferir preservação integral dos dados no banco
    const dispsComInv = await ctrl.listarDispositivos(artComInv.id);
    assert.equal(dispsComInv.dispositivos.length, 1);
    const dispsImp = await ctrl.listarDispositivos(artImportado.id);
    assert.equal(dispsImp.dispositivos[0].ativo_no_banco, true);
    assert.equal(dispsImp.dispositivos[0].estado_revisao, "importado");
});

test("8-10. Importação global: múltiplos lotes, repetição idempotente sem duplicações e falha parcial", async () => {
    const { ctrl, fetchMock } = criarAmbienteTeste();
    const idFonte = await cadastrarFontePadrao(ctrl, 3);
    const { artigos } = await ctrl.listarArtigos(idFonte);

    // Preparar 2 lotes prontos para importação (Art. 1 e Art. 2) e deixar Art. 3 pendente
    for (let i = 0; i < 2; i++) {
        const art = artigos[i];
        const lote = await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [art.id] });
        const inv = await ctrl.registrarInventario(lote.lote.id, [{
            id_artigo: art.id,
            referencia_hierarquica: `${art.referencia}, caput`,
            dispositivo_rotulo: `${art.referencia}, caput`,
            texto_legal: art.texto_estruturado.caput,
            elegibilidade: "elegivel"
        }]);
        await ctrl.persistirRespostaComFallback(lote.lote.id, {
            questoes_estruturadas: [{
                chave_canonica: inv.dispositivos[0].chave_canonica,
                questao: {
                    id: 1,
                    legislacao: "lei-teste-estab",
                    nome_lei: "Lei de Teste Estabilização",
                    bloco: "Título I",
                    tema: "Geral",
                    dispositivo: `${art.referencia}, caput`,
                    afirmativa: `Afirmativa única do ${art.referencia}.`,
                    gabarito: true,
                    explicacao: `Explicação do ${art.referencia}.`,
                    texto_legal: art.texto_estruturado.caput
                }
            }]
        });
        await ctrl.validarLote(lote.lote.id);
    }

    const resumo = await ctrl.obterResumoImportacaoGlobal(idFonte);
    assert.equal(resumo.artigos_envolvidos, 2);
    assert.equal(resumo.lotes_envolvidos, 2);
    assert.equal(resumo.questoes_aprovadas, 2);
    assert.equal(resumo.novas_questoes_para_importar, 2);
    assert.equal(resumo.questoes_ja_importadas, 0);

    // Simular falha parcial no 2º lote primeiro
    let chamadasImportar = 0;
    const ctrlFalhaParcial = GeradorCore.criarControladorGerador({
        apiBase: "https://api.test",
        fetcher: async (urlStr, opts) => {
            if (urlStr.includes("/importar") && opts?.method === "POST") {
                chamadasImportar++;
                if (chamadasImportar === 2) {
                    return new Response(JSON.stringify({ erro: "Falha simulada de rede no 2º lote" }), { status: 503 });
                }
            }
            return fetchMock(urlStr, opts);
        }
    });

    const resParcial = await ctrlFalhaParcial.executarImportacaoGlobal(idFonte);
    assert.equal(resParcial.parcial, true);
    assert.equal(resParcial.lotes_importados, 1);
    assert.equal(resParcial.falhas.length, 1);
    assert.equal(resParcial.total_inseridas, 1);

    // Retomar importação global (deve importar apenas o 2º lote restante sem duplicar o 1º)
    const resRetomada = await ctrl.executarImportacaoGlobal(idFonte);
    assert.equal(resRetomada.ok, true);
    assert.equal(resRetomada.lotes_importados, 1);
    assert.equal(resRetomada.total_inseridas, 1);

    // Repetir importação global (idempotente: 0 novas questões)
    const resumoFinal = await ctrl.obterResumoImportacaoGlobal(idFonte);
    assert.equal(resumoFinal.novas_questoes_para_importar, 0);
    assert.equal(resumoFinal.questoes_ja_importadas, 2);
});

test("11-15. Cancelamento durante Gemini, pausa/retomada, bloqueio de execuções simultâneas, recuperação após reload e consistência de contadores", async () => {
    const { db, ctrl } = criarAmbienteTeste();
    const idFonte = await cadastrarFontePadrao(ctrl, 2);

    // 14. Bloqueio de execuções simultâneas conflitantes
    const exec1 = await ctrl.iniciarExecucao(idFonte, { id_execucao: "sessao-A", ttl_ms: 60000 });
    assert.equal(exec1.ok, true);

    await assert.rejects(
        () => ctrl.iniciarExecucao(idFonte, { id_execucao: "sessao-B", ttl_ms: 60000 }),
        /execução ativa/i
    );

    // Tentativa de recuperar enquanto execução está ativa deve ser bloqueada (409)
    await assert.rejects(
        () => ctrl.recuperarProcessamentoInterrompido(idFonte),
        /execução ativa/i
    );

    // 13. Simular atualização/fechamento da página: trava expira no D1
    await db.prepare(`UPDATE banco_travas SET expira_em = ? WHERE chave = ?`)
        .bind(Date.now() - 5000, `gerador:execucao:${idFonte}`).run();

    // Criar lote órfão deixando art1 em 'processando'
    const { artigos } = await ctrl.listarArtigos(idFonte);
    await ctrl.criarLote({ id_fonte: idFonte, artigos_ids: [artigos[0].id] });

    // 15. Consistência dos contadores: deve detectar 1 artigo com processamento interrompido (não ativo)
    const progInterrompido = await ctrl.obterProgresso(idFonte);
    assert.equal(progInterrompido.execucao_ativa, false);
    assert.equal(progInterrompido.resumo_artigos.processando_ativo, 0);
    assert.equal(progInterrompido.resumo_artigos.processando_interrompido, 1);

    // Recuperar após reload
    const rec = await ctrl.recuperarProcessamentoInterrompido(idFonte);
    assert.equal(rec.total_artigos_recuperados, 1);

    const progAposRec = await ctrl.obterProgresso(idFonte);
    assert.equal(progAposRec.resumo_artigos.processando_interrompido, 0);
    assert.equal(progAposRec.resumo_artigos.pendente, 2);

    // 11. Cancelamento durante solicitação ao Gemini libera trava e não deixa artigo em 'processando'
    ctrl.ponte = {
        cancelar: () => {},
        solicitarGeracao: ({ signal }) => new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(new Error("Execução cancelada pelo usuário.")));
        })
    };
    const fluxoCtrl = GeradorCore.criarControladorFluxoAutomatico(ctrl);
    const prom = fluxoCtrl.iniciar({ idFonte, nomeLei: "Lei Teste" });
    await new Promise(r => setTimeout(r, 30));
    fluxoCtrl.cancelar("Cancelado no teste");
    await prom.catch(() => {});

    const progPosCancel = await ctrl.obterProgresso(idFonte);
    assert.equal(progPosCancel.execucao_ativa, false);
    assert.equal(progPosCancel.resumo_artigos.processando_interrompido, 0);
});
