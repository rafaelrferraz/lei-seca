import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const decorandoJs = fs.readFileSync(path.join(ROOT, "public/decorando.js"), "utf8");
const userscriptJs = fs.readFileSync(path.join(ROOT, "lei-seca-decorando-v4.user.js"), "utf8");

test("userscript inicia sem caractere indevido e cobre todas as origens", () => {
    assert.ok(userscriptJs.startsWith("// ==UserScript=="), "Deve iniciar com // ==UserScript==");
    assert.match(userscriptJs, /@version\s+4\.5\.1/);
    assert.match(userscriptJs, /@match\s+https:\/\/leiseca\.rrferraz-server\.com\.br\/\*/);
    assert.match(userscriptJs, /@match\s+https:\/\/lei-seca\.pages\.dev\/\*/);
    assert.match(userscriptJs, /@match\s+https:\/\/app\.decorandoaleiseca\.app\/\*/);
    assert.doesNotMatch(userscriptJs, /sleep\(60000\)/, "Não deve presumir pausa fixa de 60s");
});

test("distribuirLotes gera distribuição equilibrada (50, 53, 101, 497) e respeita limite de bytes", () => {
    const sandbox = { window: {}, fetch: async () => { throw Error("unused"); }, TextEncoder };
    vm.runInNewContext(decorandoJs, sandbox);
    const { distribuirLotes } = sandbox.window.LeiSecaDecorando;

    const tamanhos = n => Array.from(distribuirLotes(Array.from({ length: n }, (_, i) => ({ id: i + 1 }))), l => l.length);

    assert.deepEqual(tamanhos(50), [50]);
    assert.deepEqual(tamanhos(53), [26, 27]);
    assert.deepEqual(tamanhos(101), [33, 34, 34]);

    const t497 = tamanhos(497);
    assert.equal(t497.length, 10);
    assert.equal(t497.filter(x => x === 50).length, 7);
    assert.equal(t497.filter(x => x === 49).length, 3);
    assert.equal(t497.reduce((a, b) => a + b, 0), 497);

    // Limite de bytes: força divisão quando o payload ultrapassa maxBytes
    const grandes = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, texto: "x".repeat(500) }));
    const lotesBytes = distribuirLotes(grandes, 50, 1500);
    assert.ok(lotesBytes.length > 1, "Deve dividir lotes que excedam maxBytes");
    assert.equal(lotesBytes.flat().length, 10);
});

function criarAmbienteGM(fetchImpl) {
    const store = new Map();
    const listeners = new Map();
    const abasAbertas = [];
    const mensagensRecebidas = [];

    function GM_getValue(k, def = null) {
        return store.has(k) ? structuredClone(store.get(k)) : def;
    }

    function GM_setValue(k, v) {
        const old = store.get(k);
        store.set(k, structuredClone(v));
        for (const fn of (listeners.get(k) || [])) {
            fn(k, old, structuredClone(v), true);
        }
    }

    function GM_addValueChangeListener(k, fn) {
        if (!listeners.has(k)) listeners.set(k, []);
        listeners.get(k).push(fn);
        return fn;
    }

    function GM_removeValueChangeListener() {}

    function montarAbaDecorando(urlStr) {
        let fechada = false;
        const tab = {
            url: urlStr,
            get closed() { return fechada; },
            close() { fechada = true; }
        };
        abasAbertas.push(tab);

        class FakeDOMParser {
            parseFromString(html) {
                return { body: { textContent: String(html).replace(/<[^>]+>/g, " ") } };
            }
        }

        const decWin = {
            location: { origin: "https://app.decorandoaleiseca.app", href: urlStr },
            document: { readyState: "complete" },
            URL,
            URLSearchParams,
            DOMParser: FakeDOMParser,
            console: { log() {} },
            setTimeout: (fn, ms) => setTimeout(fn, ms > 5000 ? ms : 1),
        clearTimeout,
            clearTimeout,
            setInterval: (fn, ms) => setInterval(fn, ms),
            clearInterval,
            fetch: fetchImpl,
            GM_getValue,
            GM_setValue,
            GM_addValueChangeListener,
            GM_removeValueChangeListener
        };
        decWin.window = decWin;
        decWin.unsafeWindow = decWin;

        vm.runInNewContext(userscriptJs, decWin);
        return tab;
    }

    const siteListeners = [];
    const siteWin = {
        location: { origin: "https://leiseca.rrferraz-server.com.br", href: "https://leiseca.rrferraz-server.com.br/" },
        document: { readyState: "complete" },
        crypto: { randomUUID: () => "job-" + Math.random().toString(16).slice(2) },
        URL,
        URLSearchParams,
        console: { log() {} },
        setTimeout: (fn, ms) => setTimeout(fn, ms > 5000 ? ms : 1),
        clearTimeout,
        addEventListener(ev, fn) {
            if (ev === "message") siteListeners.push(fn);
        },
        postMessage(data, origin) {
            mensagensRecebidas.push({ data, origin });
        },
        GM_openInTab(urlStr) {
            return montarAbaDecorando(urlStr);
        },
        GM_getValue,
        GM_setValue,
        GM_addValueChangeListener,
        GM_removeValueChangeListener
    };
    const siteCtx = vm.createContext(siteWin);
    vm.runInContext("window = globalThis; unsafeWindow = globalThis;", siteCtx);
    vm.runInContext(userscriptJs, siteCtx);

    function enviarDoSite(payload) {
        const winRef = vm.runInContext("window", siteCtx);
        for (const fn of siteListeners) {
            fn({ source: winRef, origin: siteWin.location.origin, data: payload });
        }
    }

    async function aguardarMensagem(predicate, timeoutMs = 2000) {
        const inicio = Date.now();
        while (Date.now() - inicio < timeoutMs) {
            const found = mensagensRecebidas.find(m => predicate(m.data));
            if (found) return found.data;
            await new Promise(r => setTimeout(r, 10));
        }
        throw new Error("Timeout aguardando mensagem. Recebidas: " + JSON.stringify(mensagensRecebidas.map(m => m.data.type)));
    }

    return { enviarDoSite, aguardarMensagem, mensagensRecebidas, abasAbertas, store };
}

test("fluxo completo: PING/PONG, CATALOGO, INVENTARIO (com cache) e fechamento automático de aba", async () => {
    const env = criarAmbienteGM(async (url) => {
        if (url.includes("/filter/general")) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({
                    disciplines: [
                        { id: 43, name: "Lei de Responsabilidade Fiscal" },
                        { id: 10, name: "Constituição Federal" }
                    ]
                })
            };
        }
        if (url.includes("/question/1?")) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({
                    questions: [[
                        { id: 101, title: "[Art. 1º] CESPE 2024", description: "<p>Afirmativa 1</p>" },
                        { id: 102, title: "[Art. 2º] FGV 2023", description: "<p>Afirmativa 2</p>" }
                    ]],
                    questionTotal: 3,
                    nextPage: 2,
                    seed: "abc123"
                })
            };
        }
        if (url.includes("/question/2?")) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({
                    questions: [[
                        { id: 103, title: "[Art. 3º] FCC 2022", description: "<p>Afirmativa 3</p>" }
                    ]],
                    questionTotal: 3,
                    nextPage: null,
                    seed: "abc123"
                })
            };
        }
        throw new Error("URL inesperada: " + url);
    });

    // Etapa A: PING -> PONG
    env.enviarDoSite({ ns: "lei-seca-decorando-v4", origin: "lei-seca", type: "PING" });
    const pong = await env.aguardarMensagem(m => m.type === "PONG");
    assert.equal(pong.version, "4.5.1");

    // Etapa B: CATALOGO
    env.enviarDoSite({ ns: "lei-seca-decorando-v4", origin: "lei-seca", type: "CATALOGO", jobId: "job-cat" });
    const cat = await env.aguardarMensagem(m => m.type === "CATALOGO" && m.jobId === "job-cat");
    assert.equal(cat.catalogo.length, 2);
    assert.equal(cat.catalogo[0].nome, "Constituição Federal");
    await env.aguardarMensagem(m => m.type === "DONE" && m.jobId === "job-cat");
    assert.equal(env.abasAbertas[0].closed, true, "Aba do catálogo deve fechar automaticamente");

    // Etapa C: INVENTARIO (1ª vez abre aba)
    env.enviarDoSite({
        ns: "lei-seca-decorando-v4",
        origin: "lei-seca",
        type: "INVENTARIO",
        jobId: "job-inv-1",
        lei: { id: "43", nome: "LRF", slug: "lrf" }
    });
    const inv1 = await env.aguardarMensagem(m => m.type === "INVENTARIO" && m.jobId === "job-inv-1");
    assert.equal(inv1.questoes.length, 3);
    assert.equal(inv1.fromCache, false);
    await env.aguardarMensagem(m => m.type === "DONE" && m.jobId === "job-inv-1");
    assert.equal(env.abasAbertas[1].closed, true, "Aba do inventário deve fechar automaticamente");

    // Etapa C: INVENTARIO (2ª vez usa cache, não abre nova aba)
    const qtdAbasAntes = env.abasAbertas.length;
    env.enviarDoSite({
        ns: "lei-seca-decorando-v4",
        origin: "lei-seca",
        type: "INVENTARIO",
        jobId: "job-inv-2",
        lei: { id: "43", nome: "LRF", slug: "lrf" }
    });
    const inv2 = await env.aguardarMensagem(m => m.type === "INVENTARIO" && m.jobId === "job-inv-2");
    assert.equal(inv2.fromCache, true);
    assert.equal(env.abasAbertas.length, qtdAbasAntes, "Não deve abrir aba quando houver cache válido");
});

test("Etapa D: COLETAR trata HTTP 429 preservando questões já coletadas e pendentes para retomada", async () => {
    let postCount = 0;
    const env = criarAmbienteGM(async (url, opts) => {
        if (url.endsWith("/question") && opts.method === "POST") {
            postCount++;
            const body = JSON.parse(opts.body);
            if (postCount === 1) {
                return {
                    ok: true,
                    status: 200,
                    headers: new Headers(),
                    json: async () => ({
                        questionId: body.questionId,
                        isCorrect: false,
                        answerHtml: "<p>Gabarito: Verdadeiro. Art. 1º da LRF.</p>",
                        answerResponse: "Texto legal art. 1º"
                    })
                };
            }
            return {
                ok: false,
                status: 429,
                headers: new Headers({ "Retry-After": "120" }),
                json: async () => ({})
            };
        }
        throw new Error("URL inesperada: " + url);
    });

    env.enviarDoSite({
        ns: "lei-seca-decorando-v4",
        origin: "lei-seca",
        type: "COLETAR",
        jobId: "job-col-429",
        lei: { id: "43", nome: "LRF", slug: "lrf" },
        questoes: [
            { id: 201, title: "[Art. 1º] CESPE 2024", description: "Afirmativa 201" },
            { id: 202, title: "[Art. 2º] FGV 2024", description: "Afirmativa 202" }
        ]
    });

    const parcial = await env.aguardarMensagem(m => m.type === "QUESTOES_COLETADAS" && m.jobId === "job-col-429");
    assert.equal(parcial.questoes.length, 1);
    assert.equal(parcial.questoes[0].id, 201);
    assert.equal(parcial.questoes[0].gabarito, true);
    assert.equal(parcial.pendentes.length, 1);
    assert.equal(parcial.pendentes[0].id, 202);

    const erro = await env.aguardarMensagem(m => m.type === "ERROR" && m.jobId === "job-col-429");
    assert.match(erro.message, /429/);
    assert.match(erro.message, /120/);
    assert.equal(env.abasAbertas[0].closed, true, "Aba deve fechar após HTTP 429");
});

test("backend decorando: normalizar e importação idempotente no D1", async () => {
    const { rotaDecorando } = await import("/home/rrferraz/lei-seca-api/src/decorando.js");

    const dbRows = new Map();
    const fakeEnv = {
        DB: {
            prepare(sql) {
                return {
                    bind(...args) {
                        return { sql, args };
                    }
                };
            },
            async batch(stmts) {
                return stmts.map(s => {
                    const key = `${s.args[0]}:${s.args[1]}`;
                    if (dbRows.has(key)) return { meta: { changes: 0 } };
                    dbRows.set(key, s.args);
                    return { meta: { changes: 1 } };
                });
            }
        }
    };

    const json = (data, status = 200) => ({ status, data });
    const q = {
        id: 201,
        legislacao: "lrf",
        nome_lei: "LRF",
        dispositivo: "Art. 1º",
        afirmativa: "Afirmativa válida",
        gabarito: true,
        explicacao: "Fundamentação válida",
        banca: "CESPE/CEBRASPE",
        ano: 2024
    };

    const makeReq = () => ({
        url: "https://api.example/decorando/importar",
        method: "POST",
        text: async () => JSON.stringify({ questoes: [q] })
    });

    const r1 = await rotaDecorando(makeReq(), fakeEnv, json);
    assert.equal(r1.status, 200);
    assert.equal(r1.data.inseridas, 1);
    assert.equal(r1.data.duplicadas, 0);

    const r2 = await rotaDecorando(makeReq(), fakeEnv, json);
    assert.equal(r2.status, 200);
    assert.equal(r2.data.inseridas, 0);
    assert.equal(r2.data.duplicadas, 1);
});
