"use strict";

const LEI_SECA_EPOCH = "2026-11-29-d1-v1";
const LEI_SECA_EPOCH_KEY = "lei-seca-epoch-v1";

const LeiSecaAPI = (() => {
    const URL = "/api";

    async function request(path, method = "GET", body = null) {
        const controller = new AbortController();

        const timeout = setTimeout(
            () => controller.abort(), 15000
        );

        try {
            const headers = {
                "Accept": "application/json"
            };

            if (body !== null) {
                headers["Content-Type"] = "application/json";
            }

            const response = await fetch(URL + path, {
                method,
                headers,
                body: body === null
                    ? undefined
                    : JSON.stringify(body),
                credentials: "same-origin",
                redirect: "manual",
                signal: controller.signal,
                cache: "no-store"
            });

            if (
                response.type === "opaqueredirect" ||
                response.status === 401 ||
                response.status === 403
            ) {
                throw new Error("Sessão expirada. Recarregue a página para entrar novamente.");
            }

            const ct = response.headers.get("Content-Type") || "";
            if (!ct.includes("application/json")) {
                throw new Error("Sessão expirada. Recarregue a página para entrar novamente.");
            }

            const data = await response.json();

            if (!response.ok || !data.ok) {
                throw new Error(data.erro || ("Erro HTTP " + response.status));
            }

            return data;

        } finally {
            clearTimeout(timeout);
        }
    }

    async function enviar(respostas) {
        if (!Array.isArray(respostas) ||
            respostas.length > 100 ||
            respostas.length === 0) {
            throw new Error("Lote inválido");
        }

        return request("/respostas", "POST", {
            epoch: LEI_SECA_EPOCH,
            respostas
        });
    }

    async function receber(desde = 0, limite = 500) {
        return request(
            "/respostas?desde=" + encodeURIComponent(desde) +
            "&limite=" + encodeURIComponent(limite)
        );
    }

    return {
        enviar,
        receber
    };
})();

const LeiSecaDB = (() => {
    const DB_NAME = "lei-seca-sync-v1";
    const DB_VERSION = 2;

    let abertura = null;

    function abrir() {
        if (abertura) return abertura;

        abertura = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);

            req.onupgradeneeded = () => {
                const db = req.result;

                if (!db.objectStoreNames.contains("tentativas")) {
                    const store = db.createObjectStore(
                        "tentativas",
                        {keyPath: "id_tentativa"}
                    );

                    store.createIndex(
                        "pendente",
                        "pendente",
                        {unique: false}
                    );

                    store.createIndex(
                        "questao",
                        ["legislacao", "id_questao"],
                        {unique: false}
                    );
                }

                if (!db.objectStoreNames.contains("meta")) {
                    db.createObjectStore(
                        "meta",
                        {keyPath: "chave"}
                    );
                }

                if (!db.objectStoreNames.contains("catalogo")) {
                    db.createObjectStore(
                        "catalogo",
                        {keyPath: "id"}
                    );
                }

                if (!db.objectStoreNames.contains("questoes")) {
                    const qStore = db.createObjectStore(
                        "questoes",
                        {keyPath: ["legislacao", "id"]}
                    );

                    qStore.createIndex(
                        "por_legislacao",
                        "legislacao",
                        {unique: false}
                    );
                }
            };

            req.onsuccess = () => {
                const db = req.result;

                db.onversionchange = () => {
                    db.close();
                    abertura = null;
                };

                resolve(db);
            };

            req.onerror = () => {
                abertura = null;
                reject(req.error);
            };
        });

        return abertura;
    }

    async function transacao(stores, modo, executar) {
        const db = await abrir();

        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores, modo);
            let resultado;

            tx.oncomplete = () => resolve(resultado);

            tx.onerror = () => reject(
                tx.error || new Error("Erro no IndexedDB")
            );

            tx.onabort = () => reject(
                tx.error || new Error("Transação cancelada")
            );

            try {
                executar(tx, valor => {
                    resultado = valor;
                });
            } catch (erro) {
                tx.abort();
                reject(erro);
            }
        });
    }

    async function registrar(tentativas) {
        return transacao(
            ["tentativas"],
            "readwrite",
            tx => {
                const store = tx.objectStore("tentativas");

                for (const tentativa of tentativas) {
                    const req = store.get(tentativa.id_tentativa);

                    req.onsuccess = () => {
                        if (!req.result) {
                            store.add({
                                ...tentativa,
                                pendente: 1
                            });
                        }
                    };
                }
            }
        );
    }

    async function pendentes(limite = 100) {
        return transacao(
            ["tentativas"],
            "readonly",
            (tx, resultado) => {
                const req = tx.objectStore("tentativas")
                    .index("pendente")
                    .getAll(IDBKeyRange.only(1), limite);

                req.onsuccess = () => resultado(req.result);
            }
        );
    }

    async function contarPendentes() {
        return transacao(
            ["tentativas"],
            "readonly",
            (tx, resultado) => {
                const req = tx.objectStore("tentativas")
                    .index("pendente")
                    .count(IDBKeyRange.only(1));

                req.onsuccess = () => resultado(req.result);
            }
        );
    }

    async function confirmar(ids) {
        return transacao(
            ["tentativas"],
            "readwrite",
            tx => {
                const store = tx.objectStore("tentativas");

                for (const id of ids) {
                    const req = store.get(id);

                    req.onsuccess = () => {
                        if (req.result) {
                            store.put({
                                ...req.result,
                                pendente: 0
                            });
                        }
                    };
                }
            }
        );
    }

    async function importarPagina(respostas, cursor) {
        return transacao(
            ["tentativas", "meta"],
            "readwrite",
            tx => {
                const store = tx.objectStore("tentativas");
                const meta = tx.objectStore("meta");

                for (const resposta of respostas) {
                    store.put({
                        ...resposta,
                        pendente: 0
                    });
                }

                const req = meta.get("cursor");

                req.onsuccess = () => {
                    meta.put({
                        chave: "cursor",
                        valor: Math.max(
                            req.result?.valor || 0,
                            cursor
                        )
                    });
                };
            }
        );
    }

    async function todas() {
        return transacao(
            ["tentativas"],
            "readonly",
            (tx, resultado) => {
                const req = tx.objectStore("tentativas").getAll();

                req.onsuccess = () => resultado(req.result);
            }
        );
    }

    async function lerMeta(chave, padrao = null) {
        return transacao(
            ["meta"],
            "readonly",
            (tx, resultado) => {
                const req = tx.objectStore("meta").get(chave);

                req.onsuccess = () => {
                    resultado(req.result?.valor ?? padrao);
                };
            }
        );
    }

    async function salvarMeta(chave, valor) {
        return transacao(
            ["meta"],
            "readwrite",
            tx => {
                tx.objectStore("meta").put({chave, valor});
            }
        );
    }

    async function lerCatalogo() {
        return transacao(
            ["catalogo"],
            "readonly",
            (tx, resultado) => {
                const req = tx.objectStore("catalogo").getAll();
                req.onsuccess = () => resultado(req.result || []);
            }
        );
    }

    async function salvarCatalogo(legislacoes) {
        return transacao(
            ["catalogo"],
            "readwrite",
            tx => {
                const store = tx.objectStore("catalogo");
                store.clear();
                for (const leg of legislacoes) {
                    store.put(leg);
                }
            }
        );
    }

    async function lerQuestoes(legislacao) {
        return transacao(
            ["questoes"],
            "readonly",
            (tx, resultado) => {
                const req = tx.objectStore("questoes")
                    .index("por_legislacao")
                    .getAll(IDBKeyRange.only(legislacao));
                req.onsuccess = () => {
                    const lista = req.result || [];
                    lista.sort((a, b) => a.id - b.id);
                    resultado(lista);
                };
            }
        );
    }

    async function substituirQuestoes(legislacao, questoes, versao) {
        return transacao(
            ["questoes", "meta"],
            "readwrite",
            tx => {
                const store = tx.objectStore("questoes");
                const idx = store.index("por_legislacao");
                const cur = idx.openKeyCursor(IDBKeyRange.only(legislacao));

                cur.onsuccess = () => {
                    const cursor = cur.result;
                    if (cursor) {
                        store.delete(cursor.primaryKey);
                        cursor.continue();
                    } else {
                        for (const q of questoes) {
                            store.put({ ...q, legislacao });
                        }
                    }
                };

                tx.objectStore("meta").put({
                    chave: "versao_leg:" + legislacao,
                    valor: versao
                });
            }
        );
    }

    async function limparTudo() {
        return transacao(
            ["tentativas", "meta", "catalogo", "questoes"],
            "readwrite",
            tx => {
                tx.objectStore("tentativas").clear();
                tx.objectStore("meta").clear();
                tx.objectStore("catalogo").clear();
                tx.objectStore("questoes").clear();
            }
        );
    }

    return {
        abrir,
        registrar,
        pendentes,
        contarPendentes,
        confirmar,
        importarPagina,
        todas,
        lerMeta,
        salvarMeta,
        lerCatalogo,
        salvarCatalogo,
        lerQuestoes,
        substituirQuestoes,
        limparTudo
    };
})();

const LeiSecaSync = (() => {
    const INTERVALO_ENVIO = 15000;
    const INTERVALO_LEITURA = 60000;
    const LIMITE_ENVIO = 100;
    const LIMITE_LEITURA = 500;

    let ocupada = false;
    let iniciada = false;
    let ultimoErro = "";
    let ultimaSincronizacao = null;
    let timerEnvio = null;
    let timerLeitura = null;

    let aoAtualizar = () => {};
    let aoStatus = () => {};

    async function status() {
        aoStatus({
            configurada: true,
            online: navigator.onLine,
            sincronizando: ocupada,
            pendentes: await LeiSecaDB.contarPendentes(),
            erro: ultimoErro,
            ultimaSincronizacao
        });
    }

    async function uuidDeterministico(texto) {
        const bytes = new TextEncoder().encode(texto);

        const hash = new Uint8Array(
            await crypto.subtle.digest("SHA-256", bytes)
        ).slice(0, 16);

        hash[6] = (hash[6] & 0x0f) | 0x50;
        hash[8] = (hash[8] & 0x3f) | 0x80;

        const hex = Array.from(
            hash,
            b => b.toString(16).padStart(2, "0")
        ).join("");

        return [
            hex.slice(0, 8),
            hex.slice(8, 12),
            hex.slice(12, 16),
            hex.slice(16, 20),
            hex.slice(20)
        ].join("-");
    }

    async function migrar(progresso) {
        const lote = [];
        let ignoradas = 0;

        for (const [chave, registro] of Object.entries(progresso)) {
            const separador = chave.lastIndexOf(":");

            if (separador < 1) continue;

            const legislacao = chave.slice(0, separador);
            const idQuestao = Number(chave.slice(separador + 1));

            if (
                !/^[a-z0-9-]{1,100}$/.test(legislacao) ||
                !Number.isSafeInteger(idQuestao) ||
                idQuestao <= 0 ||
                !Array.isArray(registro?.attempts)
            ) continue;

            const ocorrencias = new Map();

            for (const a of registro.attempts) {
                if (
                    typeof a?.answer !== "boolean" ||
                    typeof a.correct !== "boolean" ||
                    !Number.isFinite(Date.parse(a.date))
                ) {
                    ignoradas++;
                    continue;
                }

                const data = new Date(a.date).toISOString();

                const assinatura = JSON.stringify([
                    legislacao,
                    idQuestao,
                    a.answer,
                    a.correct,
                    data
                ]);

                const numero = ocorrencias.get(assinatura) || 0;

                ocorrencias.set(assinatura, numero + 1);

                const id = a.id_tentativa ||
                    await uuidDeterministico(
                        assinatura + ":" + numero
                    );

                lote.push({
                    id_tentativa: id,
                    legislacao,
                    id_questao: idQuestao,
                    resposta: a.answer,
                    gabarito: a.correct
                        ? a.answer
                        : !a.answer,
                    tempo_ms: a.tempo_ms ?? null,
                    respondido_em: data
                });
            }
        }

        for (let i = 0; i < lote.length; i += 500) {
            await LeiSecaDB.registrar(lote.slice(i, i + 500));
        }

        return {
            processadas: lote.length,
            ignoradas
        };
    }

    async function registrar(tentativa) {
        await LeiSecaDB.registrar([tentativa]);

        await status();

        const quantidade = await LeiSecaDB.contarPendentes();

        if (quantidade >= 20) {
            void sincronizar(false);
        }
    }

    async function enviarPendentes() {
        while (true) {
            const lote = await LeiSecaDB.pendentes(LIMITE_ENVIO);

            if (!lote.length) break;

            const respostas = lote.map(r => ({
                id_tentativa: r.id_tentativa,
                legislacao: r.legislacao,
                id_questao: r.id_questao,
                resposta: r.resposta,
                gabarito: r.gabarito,
                tempo_ms: r.tempo_ms ?? null,
                respondido_em: r.respondido_em
            }));

            const resultado = await LeiSecaAPI.enviar(respostas);

            const esperadas = new Set(
                respostas.map(r => r.id_tentativa)
            );

            const confirmadas = [...new Set(
                resultado.confirmadas || []
            )].filter(id => esperadas.has(id));

            if (confirmadas.length !== esperadas.size) {
                throw new Error("Confirmação incompleta do servidor");
            }

            await LeiSecaDB.confirmar(confirmadas);
        }
    }

    async function receberNovidades() {
        let cursor = await LeiSecaDB.lerMeta("cursor", 0);
        let alteradas = 0;

        while (true) {
            const pagina = await LeiSecaAPI.receber(
                cursor,
                LIMITE_LEITURA
            );

            if (
                !Array.isArray(pagina.respostas) ||
                !Number.isSafeInteger(pagina.cursor) ||
                pagina.cursor < cursor ||
                (pagina.tem_mais && pagina.cursor <= cursor)
            ) {
                throw new Error("Página de sincronização inválida");
            }

            await LeiSecaDB.importarPagina(
                pagina.respostas,
                pagina.cursor
            );

            alteradas += pagina.respostas.length;
            cursor = pagina.cursor;

            if (!pagina.tem_mais) break;
        }

        return alteradas;
    }

    async function sincronizar(receber = true) {
        if (
            ocupada ||
            !navigator.onLine
        ) return false;

        ocupada = true;
        ultimoErro = "";

        try {
            await status();

            await enviarPendentes();

            if (receber) {
                const alteradas = await receberNovidades();

                if (alteradas) {
                    await aoAtualizar();
                }
            }

            ultimaSincronizacao = new Date().toISOString();

            return true;

        } catch (erro) {
            ultimoErro = erro.message || String(erro);
            console.error("LeiSecaSync:", erro);

            return false;

        } finally {
            ocupada = false;
            await status();
        }
    }

    async function iniciar(opcoes = {}) {
        if (iniciada) return;

        aoAtualizar = opcoes.aoAtualizar || (() => {});
        aoStatus = opcoes.aoStatus || (() => {});

        await LeiSecaDB.abrir();

        iniciada = true;

        timerEnvio = setInterval(async () => {
            if (await LeiSecaDB.contarPendentes()) {
                await sincronizar(false);
            }
        }, INTERVALO_ENVIO);

        timerLeitura = setInterval(() => {
            if (!document.hidden) {
                void sincronizar(true);
            }
        }, INTERVALO_LEITURA);

        window.addEventListener("online", () => {
            void sincronizar(true);
        });

        window.addEventListener("offline", () => {
            void status();
        });

        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) {
                void sincronizar(true);
            } else {
                void sincronizar(false);
            }
        });

        await status();

        void sincronizar(true);
    }

    async function garantirEpochAtual() {
        // Remove eventual token Bearer legado do navegador
        localStorage.removeItem("lei-seca-api-token-v1");

        if (localStorage.getItem(LEI_SECA_EPOCH_KEY) === LEI_SECA_EPOCH) {
            return false;
        }

        // Remove apenas dados vinculados às questões antigas.
        // Preserva: lei-seca-theme, lei-seca-ia-modelo-v1.
        localStorage.removeItem("lei-seca-progress-v1");
        localStorage.removeItem("lei-seca-last-law");

        await LeiSecaDB.abrir();
        await LeiSecaDB.limparTudo();

        localStorage.setItem(LEI_SECA_EPOCH_KEY, LEI_SECA_EPOCH);
        return true;
    }

    return {
        garantirEpochAtual,
        migrar,
        registrar,
        sincronizar,
        iniciar,
        status
    };
})();

const LeiSecaInterface = (() => {
    let pronta = false;

    async function atualizarHistorico() {
        const registros = await LeiSecaDB.todas();
        const grupos = new Map();

        for (const r of registros) {
            const chave = r.legislacao + ":" + r.id_questao;

            if (!grupos.has(chave)) grupos.set(chave, []);

            grupos.get(chave).push({
                id_tentativa: r.id_tentativa,
                answer: r.resposta,
                correct: r.resposta === r.gabarito,
                date: r.respondido_em,
                tempo_ms: r.tempo_ms ?? null
            });
        }

        for (const [chave, tentativas] of grupos) {
            const atual = progress[chave] || {
                attempts: [],
                favorite: false
            };

            const mapa = new Map(
                tentativas.map(a => [a.id_tentativa, a])
            );

            for (const a of atual.attempts) {
                if (a.id_tentativa) {
                    if (!mapa.has(a.id_tentativa)) {
                        mapa.set(a.id_tentativa, a);
                    }
                } else if (!Number.isFinite(Date.parse(a.date))) {
                    mapa.set(Symbol(), a);
                }
            }

            atual.attempts = [...mapa.values()].sort((a, b) =>
                (Date.parse(a.date) || 0) -
                (Date.parse(b.date) || 0) ||
                String(a.id_tentativa || "").localeCompare(
                    String(b.id_tentativa || "")
                )
            );

            progress[chave] = atual;
        }

        save();
        render();
    }

    function atualizarStatus(s) {
        const el = document.getElementById("syncStatus");

        if (!el) return;

        const pendentes = s.pendentes
            ? ` · ${s.pendentes} pendentes`
            : "";

        if (!s.configurada) {
            el.textContent = "Sincronização não configurada" + pendentes;
            el.style.color = "var(--muted)";
        } else if (!s.online) {
            el.textContent = "Offline" + pendentes;
            el.style.color = "var(--muted)";
        } else if (s.sincronizando) {
            el.textContent = "Sincronizando..." + pendentes;
            el.style.color = "var(--blue)";
        } else if (s.erro) {
            el.textContent = s.erro + pendentes;
            el.style.color = "var(--red)";
        } else if (s.pendentes) {
            el.textContent = `${s.pendentes} respostas pendentes`;
            el.style.color = "var(--blue)";
        } else if (s.ultimaSincronizacao) {
            el.textContent = "Sincronizado às " +
                new Date(s.ultimaSincronizacao).toLocaleTimeString("pt-BR");
            el.style.color = "var(--green)";
        } else {
            el.textContent = "Aguardando sincronização";
            el.style.color = "var(--muted)";
        }
    }

    async function registrar(q, value, tentativa, legislacao) {
        await LeiSecaSync.registrar({
            id_tentativa: tentativa.id_tentativa,
            legislacao,
            id_questao: q.id,
            resposta: value,
            gabarito: q.gabarito,
            tempo_ms: tentativa.tempo_ms ?? null,
            respondido_em: tentativa.date
        });
    }

    async function migrar() {
        const resultado = await LeiSecaSync.migrar(progress);

        console.info("Migração Lei Seca:", resultado);

        await atualizarHistorico();

        return resultado;
    }

    async function iniciar() {
        if (pronta) return;

        await LeiSecaDB.abrir();
        await migrar();

        document.getElementById("syncNow").onclick = async () => {
            await migrar();
            await LeiSecaSync.sincronizar(true);
        };

        await LeiSecaSync.iniciar({
            aoAtualizar: atualizarHistorico,
            aoStatus: atualizarStatus
        });

        pronta = true;
    }

    return {
        iniciar,
        registrar,
        migrar,
        atualizarHistorico
    };
})();
