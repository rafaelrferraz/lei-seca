(() => {
    "use strict";

    const NS = "lei-seca-decorando-v4";
    const $ = id => document.getElementById(id);
    const RESUME_KEY = "dls4_retomada";
    const LAST_LAW_KEY = "dls4_ultima_lei";

    let pedido = null;
    let operacao = null;
    let conectado = false;
    let versaoScript = null;
    let catalogo = [];
    let catalogoD1 = [];
    let leiAtual = null;
    let busy = false;
    let resumoImportacao = {novas: 0, duplicadas: 0, lotes: 0};
    let retomada = carregarRetomada();

    function carregarRetomada() {
        try {
            const raw = localStorage.getItem(RESUME_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    }

    function salvarRetomada(estado) {
        retomada = estado;
        try {
            if (estado && estado.questoes?.length) {
                localStorage.setItem(RESUME_KEY, JSON.stringify(estado));
            } else {
                localStorage.removeItem(RESUME_KEY);
            }
        } catch {}
        atualizarBotoes();
    }

    function slugify(s) {
        return String(s || "decorando")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")
            .slice(0, 85) || "decorando";
    }

    function resolverSlugD1(nomeLei, idDecorando) {
        const normNome = slugify(nomeLei);
        for (const item of catalogoD1) {
            const slugExistente = String(item.id || "").replace(/^decorando-/, "");
            if (
                slugify(item.nome) === normNome ||
                slugExistente === normNome
            ) {
                return slugExistente;
            }
        }
        // Preserva LRF se o nome indicar Lei de Responsabilidade Fiscal
        if (String(idDecorando) === "43" || normNome.includes("responsabilidade-fiscal")) {
            const lrf = catalogoD1.find(x =>
                String(x.id || "").includes("lrf") ||
                slugify(x.nome).includes("responsabilidade-fiscal")
            );
            if (lrf) return String(lrf.id).replace(/^decorando-/, "");
        }
        return normNome;
    }

    function enviar(type, dados = {}) {
        window.postMessage(
            {ns: NS, origin: "lei-seca", type, ...dados},
            location.origin
        );
    }

    function status(msg) {
        const el = $("dls4-status");
        if (el) el.textContent = msg;
    }

    function resultado(msg) {
        const el = $("dls4-resultado");
        if (el) {
            el.textContent = msg || "";
            el.hidden = !msg;
        }
    }

    function atualizarConexaoUI() {
        const el = $("dls4-conexao-estado");
        if (!el) return;
        if (conectado) {
            el.textContent = `Tampermonkey conectado · v${versaoScript || "?"}`;
            el.style.color = "var(--ok, #16a34a)";
        } else {
            el.textContent = "Tampermonkey não detectado (instale ou ative o userscript v4.2+)";
            el.style.color = "var(--err, #dc2626)";
        }
    }

    function atualizarBotoes() {
        if ($("dls4-catalogo")) $("dls4-catalogo").disabled = busy;
        if ($("dls4-inventario")) $("dls4-inventario").disabled = busy;
        if ($("dls4-importar")) $("dls4-importar").disabled = busy;
        if ($("dls4-cancelar")) $("dls4-cancelar").disabled = !busy;
        if ($("dls4-retomar")) {
            const temRetomada = Boolean(retomada?.questoes?.length);
            $("dls4-retomar").hidden = !temRetomada;
            $("dls4-retomar").disabled = busy || !temRetomada;
            if (temRetomada) {
                $("dls4-retomar").textContent =
                    `Retomar (${retomada.questoes.length} pendentes)`;
            }
        }
    }

    function setBusy(v) {
        busy = v;
        atualizarBotoes();
    }

    function renderCatalogo() {
        const sel = $("dls-lei");
        if (!sel) return;
        const anterior = sel.value || localStorage.getItem(LAST_LAW_KEY) || "";
        const busca = ($("dls-busca")?.value || "").toLocaleLowerCase("pt-BR");
        sel.replaceChildren(new Option("Selecione a legislação", ""));
        for (const lei of catalogo) {
            if (!busca || lei.nome.toLocaleLowerCase("pt-BR").includes(busca)) {
                const rotulo = lei.total != null ? `${lei.nome} (${lei.total})` : lei.nome;
                sel.add(new Option(rotulo, String(lei.id)));
            }
        }
        if ([...sel.options].some(o => o.value === anterior)) sel.value = anterior;
        renderAtalhosD1();
    }

    function renderAtalhosD1() {
        const box = $("dls4-atalhos");
        if (!box) return;
        box.replaceChildren();
        if (!catalogoD1.length) {
            box.hidden = true;
            return;
        }
        box.hidden = false;
        const lbl = document.createElement("span");
        lbl.className = "muted";
        lbl.textContent = "Já importadas no D1: ";
        box.append(lbl);

        for (const item of catalogoD1) {
            const slugD1 = String(item.id || "").replace(/^decorando-/, "");
            const match = catalogo.find(c =>
                resolverSlugD1(c.nome, c.id) === slugD1 ||
                slugify(c.nome) === slugify(item.nome)
            );
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = `${item.nome} (${item.total})`;
            btn.style.cssText = "padding:4px 10px;font-size:12px";
            btn.onclick = () => {
                if (!match) {
                    status("Atualize o catálogo primeiro para vincular esta legislação.");
                    return;
                }
                if ($("dls-busca")) $("dls-busca").value = "";
                renderCatalogo();
                const sel = $("dls-lei");
                if (sel) sel.value = String(match.id);
                try { localStorage.setItem(LAST_LAW_KEY, String(match.id)); } catch {}
                $("dls4-inventario")?.click();
            };
            box.append(btn);
        }
    }

    function obterLeiSelecionada() {
        const sel = $("dls-lei");
        const id = sel?.value;
        if (!id) return null;
        const item = catalogo.find(x => String(x.id) === String(id));
        const nome = item?.nome || sel.options[sel.selectedIndex]?.textContent || "Legislação";
        return {
            id: String(id),
            nome,
            slug: resolverSlugD1(nome, id)
        };
    }

    async function carregarCatalogoD1() {
        try {
            if (window.LeiSecaDecorando?.catalogo) {
                catalogoD1 = await window.LeiSecaDecorando.catalogo();
                renderAtalhosD1();
            }
        } catch {}
    }

    async function buscarIdsImportadosD1(slug) {
        try {
            if (!window.LeiSecaDecorando?.questoes) return [];
            const qs = await window.LeiSecaDecorando.questoes("decorando-" + slug);
            return qs.map(q => Number(q.id)).filter(Number.isSafeInteger);
        } catch {
            return [];
        }
    }

    function pedir(type, payload = {}) {
        if (!conectado) {
            enviar("PING");
            status("Tampermonkey não detectado. Verifique se o script v4.2+ está ativo.");
            return false;
        }
        pedido = crypto.randomUUID();
        operacao = type;
        setBusy(true);
        resultado("");
        enviar(type, {jobId: pedido, ...payload});
        status("Aguardando resposta do Tampermonkey…");
        return true;
    }

    async function importarLoteRecebido(d) {
        const qs = Array.isArray(d.questoes) ? d.questoes : [];
        if (!qs.length) return;
        try {
            const r = await window.LeiSecaDecorando.importarLista(qs, msg => {
                status(`Importando no D1: ${msg}`);
            });
            resumoImportacao.novas += r.novas;
            resumoImportacao.duplicadas += r.duplicadas;
            resumoImportacao.lotes += r.lotes;

            if (leiAtual?.slug) {
                const ids = await buscarIdsImportadosD1(leiAtual.slug);
                window.LeiSecaDecorandoIntegracao?.definirImportadas?.(ids);
            }
        } catch (err) {
            status("Erro ao importar no D1: " + err.message);
        }
    }

    function iniciar() {
        const host = $("dls-analise");
        if (!host || $("dls4-conexao")) return;

        const painel = document.createElement("div");
        painel.id = "dls4-conexao";
        painel.className = "panel";
        painel.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
            <strong>Integração Decorando a Lei Seca</strong>
            <span id="dls4-conexao-estado" class="muted">Verificando Tampermonkey…</span>
          </div>
          <div id="dls4-atalhos" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px" hidden></div>
          <div class="filters" style="margin-top:10px">
            <label>Pesquisar legislação
              <input id="dls-busca" placeholder="Digite o nome da lei">
            </label>
            <label>Legislação
              <select id="dls-lei"><option value="">Atualize o catálogo</option></select>
            </label>
          </div>
          <div class="dls-acoes" style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px">
            <button type="button" id="dls4-catalogo">1. Atualizar catálogo</button>
            <button type="button" id="dls4-inventario">2. Carregar inventário</button>
            <button type="button" id="dls4-importar">3. Importar selecionadas</button>
            <button type="button" id="dls4-retomar" hidden>Retomar</button>
            <button type="button" id="dls4-cancelar" disabled>Cancelar</button>
          </div>
          <label style="display:flex;gap:8px;align-items:flex-start;margin:10px 0">
            <input id="dls4-consent" type="checkbox">
            <span>Autorizo registrar respostas na minha conta do Decorando durante a etapa de importação para obter gabaritos e fundamentações.</span>
          </label>
          <p id="dls4-status" class="muted" aria-live="polite">Verificando conexão com o Tampermonkey…</p>
          <p id="dls4-resultado" aria-live="polite" hidden></p>`;

        host.prepend(painel);

        $("dls-busca").oninput = renderCatalogo;
        $("dls-lei").onchange = () => {
            try {
                if ($("dls-lei").value) localStorage.setItem(LAST_LAW_KEY, $("dls-lei").value);
            } catch {}
        };

        $("dls4-catalogo").onclick = () => {
            pedir("CATALOGO");
        };

        $("dls4-inventario").onclick = async () => {
            await carregarCatalogoD1();
            const lei = obterLeiSelecionada();
            if (!lei) return status("Selecione uma legislação primeiro.");
            leiAtual = lei;
            pedir("INVENTARIO", {lei});
        };

        $("dls4-importar").onclick = async () => {
            await carregarCatalogoD1();
            const lei = obterLeiSelecionada();
            if (!lei) return status("Selecione uma legislação primeiro.");
            if (!$("dls4-consent").checked) {
                return status("Marque a autorização acima antes de iniciar a importação.");
            }
            const selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
            if (!selecionadas.length) {
                return status("Selecione ao menos um grupo com questões ainda não importadas.");
            }
            leiAtual = lei;
            resumoImportacao = {novas: 0, duplicadas: 0, lotes: 0};
            salvarRetomada({lei, questoes: selecionadas});
            pedir("COLETAR", {lei, questoes: selecionadas});
        };

        $("dls4-retomar").onclick = () => {
            if (!retomada?.questoes?.length) return;
            if (!$("dls4-consent").checked) {
                return status("Marque a autorização acima antes de retomar a importação.");
            }
            leiAtual = retomada.lei;
            resumoImportacao = {novas: 0, duplicadas: 0, lotes: 0};
            pedir("COLETAR", {lei: retomada.lei, questoes: retomada.questoes});
        };

        $("dls4-cancelar").onclick = () => {
            if (pedido) enviar("CANCELAR", {jobId: pedido});
            status("Cancelamento solicitado… preservando resultados já obtidos.");
        };

        window.addEventListener("message", async e => {
            const d = e.data;
            if (
                e.source !== window ||
                e.origin !== location.origin ||
                !d ||
                (d.ns !== NS && d.ns !== "lei-seca-decorando-v3") ||
                d.origin !== "decorando"
            ) return;

            const tipo = d.type || d.tipo;

            if (tipo === "PONG") {
                conectado = true;
                versaoScript = d.version || d.versao || "4.x";
                atualizarConexaoUI();
                if (Array.isArray(d.catalogo) && d.catalogo.length) {
                    catalogo = d.catalogo;
                    renderCatalogo();
                    status(`Conectado (v${versaoScript}). ${catalogo.length} legislações em cache.`);
                } else {
                    status(`Conectado (v${versaoScript}). Clique em "1. Atualizar catálogo".`);
                }
                return;
            }

            const msgJobId = d.jobId || d.id;
            if (pedido && msgJobId && msgJobId !== pedido) return;

            if (tipo === "STATUS") {
                status(d.message || d.mensagem || "Processando…");
                return;
            }

            if (tipo === "CATALOGO") {
                catalogo = Array.isArray(d.catalogo) ? d.catalogo : [];
                renderCatalogo();
                status(d.message || d.mensagem || `${catalogo.length} legislações carregadas.`);
                return;
            }

            if (tipo === "INVENTARIO" || tipo === "QUESTOES") {
                try {
                    const idsImp = leiAtual?.slug
                        ? await buscarIdsImportadosD1(leiAtual.slug)
                        : [];
                    window.LeiSecaDecorandoIntegracao?.carregar(d.questoes, idsImp);
                    const origemCache = d.fromCache ? " (cache)" : "";
                    status(
                        `${d.questoes.length} questões carregadas${origemCache}. ` +
                        `${idsImp.length} já importadas no D1.`
                    );
                } catch (err) {
                    status("Erro ao processar inventário: " + err.message);
                }
                return;
            }

            if (tipo === "QUESTOES_COLETADAS") {
                await importarLoteRecebido(d);
                if (Array.isArray(d.pendentes)) {
                    if (d.pendentes.length) {
                        salvarRetomada({lei: leiAtual, questoes: d.pendentes});
                    } else {
                        salvarRetomada(null);
                    }
                }
                return;
            }

            if (tipo === "DONE" || tipo === "FINALIZADO") {
                const opConcluida = operacao;
                pedido = null;
                operacao = null;
                setBusy(false);

                if (Array.isArray(d.pendentes) && d.pendentes.length) {
                    salvarRetomada({lei: leiAtual, questoes: d.pendentes});
                } else if (opConcluida === "COLETAR") {
                    salvarRetomada(null);
                }

                status(d.message || d.mensagem || "Operação concluída.");

                if (opConcluida === "COLETAR") {
                    resultado(
                        `Importação finalizada: ${resumoImportacao.novas} novas · ` +
                        `${resumoImportacao.duplicadas} duplicadas · ` +
                        `${resumoImportacao.lotes} lote(s) enviados ao D1.`
                    );
                    await carregarCatalogoD1();
                }
                return;
            }

            if (tipo === "ERROR" || tipo === "ERRO") {
                pedido = null;
                operacao = null;
                setBusy(false);
                if (Array.isArray(d.pendentes) && d.pendentes.length) {
                    salvarRetomada({lei: leiAtual, questoes: d.pendentes});
                }
                status("Erro: " + (d.message || d.mensagem || "falha na operação."));
            }
        });

        carregarCatalogoD1();
        atualizarConexaoUI();
        atualizarBotoes();
        enviar("PING");
        setTimeout(() => { if (!conectado) enviar("PING"); }, 1200);
        setTimeout(() => { if (!conectado) enviar("PING"); }, 3000);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", iniciar);
    } else {
        iniciar();
    }
})();
