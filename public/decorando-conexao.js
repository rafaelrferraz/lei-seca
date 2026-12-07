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
    let auditoriaPronta = false;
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
        if ($("dls4-copiar-prompt")) $("dls4-copiar-prompt").disabled = busy;
        if ($("dls4-copiar-auditoria")) $("dls4-copiar-auditoria").disabled = busy;
        if ($("dls4-importar-ia")) $("dls4-importar-ia").disabled = busy || !auditoriaPronta;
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
            <button type="button" id="dls4-copiar-prompt" title="Copia um prompt com as questões selecionadas para você responder na sua IA (sem limite de 20/dia)">📋 Copiar prompt p/ IA</button>
            <button type="button" id="dls4-retomar" hidden>Retomar</button>
            <button type="button" id="dls4-cancelar" disabled>Cancelar</button>
          </div>
          <details id="dls4-ia-box" style="margin-top:10px">
            <summary style="cursor:pointer;font-weight:600">Responder com minha IA (Resposta → Auditoria → Importar)</summary>
            <p class="muted" style="margin:6px 0">
              <strong>Passo 1:</strong> Clique em <strong>📋 Copiar prompt p/ IA</strong>, cole na sua IA e cole o JSON de respostas abaixo.<br>
              <strong>Passo 2:</strong> Clique em <strong>🔍 Copiar prompt de auditoria</strong>, cole na IA auditora e cole o JSON auditado no campo de auditoria.<br>
              <strong>Passo 3:</strong> Com a auditoria colada, clique em <strong>⬆ Autorizar e importar no D1</strong>.
            </p>
            <label style="display:block;margin-top:8px">
              <strong>1) JSON de respostas da IA</strong>
              <textarea id="dls4-ia-json" rows="4" placeholder='Cole aqui o JSON da 1ª IA: [{"id": 123, "gabarito": true, "explicacao": "...", "texto_legal": "..."}]' style="width:100%;font-family:monospace;font-size:12px;padding:8px;box-sizing:border-box;margin-top:4px"></textarea>
            </label>
            <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" id="dls4-copiar-auditoria">2. 🔍 Copiar prompt de auditoria</button>
              <button type="button" id="dls4-limpar-ia">Limpar tudo</button>
            </div>
            <label style="display:block;margin-top:10px">
              <strong>2) JSON auditado (obrigatório para liberar importação)</strong>
              <textarea id="dls4-ia-auditoria" rows="4" placeholder='Cole aqui o JSON final devolvido pela auditoria...' style="width:100%;font-family:monospace;font-size:12px;padding:8px;box-sizing:border-box;margin-top:4px"></textarea>
            </label>
            <p id="dls4-ia-aud-status" class="muted" style="margin:6px 0">Aguardando respostas e auditoria.</p>
            <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" id="dls4-importar-ia" disabled>3. ⬆ Autorizar e importar no D1</button>
            </div>
          </details>
          <label style="display:flex;gap:8px;align-items:flex-start;margin:10px 0">
            <input id="dls4-consent" type="checkbox">
            <span>Autorizo registrar respostas na minha conta do Decorando durante a etapa de importação para obter gabaritos e fundamentações.</span>
          </label>
          <p id="dls4-status" class="muted" aria-live="polite">Verificando conexão com o Tampermonkey…</p>
          <p id="dls4-resultado" aria-live="polite" hidden></p>
          <div id="dls4-pos-import" style="margin-top:8px" hidden>
            <button type="button" id="dls4-estudar-agora" class="btn-primary">▶ Estudar questões importadas agora</button>
          </div>`;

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

        let ultimasQuestoesPrompt = [];
        let questoesAuditadasProntas = [];

        function parseJsonIA(txt, campoEl = null) {
            const parser = window.LeiSecaJsonIA?.parseJsonSeguro;
            if (typeof parser !== "function") {
                return JSON.parse(String(txt || "").trim());
            }
            const res = parser(txt);
            if (!res.ok) {
                throw new Error(res.erro || "JSON inválido.");
            }
            if (res.normalizado && res.formatado && campoEl) {
                campoEl.value = res.formatado;
            }
            return res.dados;
        }

        function montarMapaBase(lei) {
            const baseMap = new Map();
            for (const q of ultimasQuestoesPrompt) baseMap.set(Number(q.id), q);
            for (const q of (window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(false) || [])) {
                const id = Number(q.id);
                if (!baseMap.has(id) && lei) {
                    baseMap.set(id, {
                        id,
                        legislacao: lei.slug,
                        nome_lei: lei.nome,
                        dispositivo: q.dispositivo || "Sem classificação",
                        afirmativa: q.afirmativa || "",
                        banca: q.banca || "Não identificada",
                        ano: q.ano || null,
                        titulo_original: q.titulo_original || ""
                    });
                }
            }
            return baseMap;
        }

        function mesclarRespostasIA(respostas, lei) {
            const baseMap = montarMapaBase(lei);
            return respostas.map(r => {
                const id = Number(r.id);
                const base = baseMap.get(id) || {};
                const gab = typeof r.gabarito === "boolean"
                    ? r.gabarito
                    : (/^(true|verdadeiro|certo|c|v)$/i.test(String(r.gabarito || "").trim())
                        ? true
                        : (/^(false|falso|errado|e|f)$/i.test(String(r.gabarito || "").trim()) ? false : null));
                return {
                    id,
                    legislacao: r.legislacao || base.legislacao || lei?.slug,
                    nome_lei: r.nome_lei || base.nome_lei || lei?.nome,
                    dispositivo: r.dispositivo || base.dispositivo || "Sem classificação",
                    afirmativa: r.afirmativa || base.afirmativa || "",
                    gabarito: gab,
                    explicacao: String(r.explicacao ?? r["explicação"] ?? "").trim(),
                    texto_legal: String(r.texto_legal || "").trim(),
                    bloco: String(r.bloco || ""),
                    tema: String(r.tema || ""),
                    banca: r.banca || base.banca || "Não identificada",
                    ano: r.ano ?? base.ano ?? null,
                    titulo_original: r.titulo_original || base.titulo_original || ""
                };
            });
        }

        function atualizarEstadoAuditoria() {
            const el = $("dls4-ia-aud-status");
            const rawAud = ($("dls4-ia-auditoria")?.value || "").trim();
            auditoriaPronta = false;
            questoesAuditadasProntas = [];

            if (!rawAud) {
                if (el) el.textContent = "Aguardando JSON da auditoria para liberar a importação.";
                atualizarBotoes();
                return;
            }

            try {
                const parsed = parseJsonIA(rawAud, $("dls4-ia-auditoria"));
                const lista = Array.isArray(parsed)
                    ? parsed
                    : (Array.isArray(parsed?.questoes) ? parsed.questoes : []);
                if (!lista.length) throw new Error("Array vazio");
                const lei = obterLeiSelecionada() || leiAtual;
                const completas = mesclarRespostasIA(lista, lei);
                const invalidas = completas.filter(q =>
                    !Number.isSafeInteger(q.id) || typeof q.gabarito !== "boolean" || !q.explicacao
                );
                if (invalidas.length) {
                    throw new Error(`${invalidas.length} item(ns) sem id, gabarito booleano ou explicação.`);
                }
                questoesAuditadasProntas = completas;
                auditoriaPronta = true;
                if (el) {
                    el.textContent = `Auditoria validada: ${completas.length} questão(ões) prontas. Clique em "3. Autorizar e importar no D1".`;
                }
            } catch (err) {
                if (el) el.textContent = "JSON da auditoria ainda inválido: " + err.message;
            }
            atualizarBotoes();
        }

        $("dls4-copiar-prompt").onclick = async () => {
            const lei = obterLeiSelecionada() || leiAtual;
            if (!lei) return status("Selecione uma legislação e carregue o inventário primeiro.");
            const selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
            if (!selecionadas.length) {
                return status("Selecione ao menos um grupo com questões ainda não importadas.");
            }
            leiAtual = lei;
            ultimasQuestoesPrompt = selecionadas.map(q => ({
                id: Number(q.id),
                legislacao: lei.slug,
                nome_lei: lei.nome,
                dispositivo: q.dispositivo || "Sem classificação",
                afirmativa: q.afirmativa || "",
                banca: q.banca || "Não identificada",
                ano: q.ano || null,
                titulo_original: q.titulo_original || ""
            }));

            const entradaIA = ultimasQuestoesPrompt.map(q => ({
                id: q.id,
                dispositivo: q.dispositivo,
                afirmativa: q.afirmativa
            }));

            const prompt = [
                `Analise as assertivas abaixo sobre "${lei.nome}" (Verdadeiro ou Falso) com base estrita na lei seca vigente.`,
                `Responda APENAS com um array JSON válido (sem texto antes ou depois), mantendo o mesmo "id" de cada item, no formato:`,
                `[{"id": 123, "gabarito": true, "explicacao": "Explicação objetiva citando o artigo e o erro/acerto.", "texto_legal": "Trecho literal do dispositivo legal."}]`,
                ``,
                `Regras:`,
                `- "gabarito" deve ser booleano (true para Verdadeiro/Certo, false para Falso/Errado).`,
                `- "explicacao" é obrigatória e não pode ser vazia.`,
                `- Responda todos os ${entradaIA.length} itens.`,
                ``,
                `Questões:`,
                JSON.stringify(entradaIA, null, 2)
            ].join("\n");

            try {
                await navigator.clipboard.writeText(prompt);
                status(`Passo 1: Prompt copiado com ${entradaIA.length} questões! Cole na IA e depois cole o JSON no campo 1.`);
            } catch {
                status(`Passo 1: Prompt gerado com ${entradaIA.length} questões.`);
            }
            const box = $("dls4-ia-box");
            if (box) box.open = true;
            $("dls4-ia-json")?.focus();
        };

        $("dls4-copiar-auditoria").onclick = async () => {
            const rawText = ($("dls4-ia-json")?.value || "").trim();
            if (!rawText) return status("Cole primeiro o JSON de respostas da 1ª IA no campo 1.");

            const lei = obterLeiSelecionada() || leiAtual;
            try {
                const parsed = parseJsonIA(rawText, $("dls4-ia-json"));
                const respostas = Array.isArray(parsed)
                    ? parsed
                    : (Array.isArray(parsed?.questoes) ? parsed.questoes : []);
                if (!respostas.length) {
                    throw new Error("JSON de respostas vazio ou inválido.");
                }

                const mescladas = mesclarRespostasIA(respostas, lei);
                const payloadAuditoria = mescladas.map(q => ({
                    id: q.id,
                    dispositivo: q.dispositivo,
                    afirmativa: q.afirmativa,
                    gabarito: q.gabarito,
                    explicacao: q.explicacao,
                    texto_legal: q.texto_legal
                }));

                const promptAud = [
                    `Você é um auditor jurídico rigoroso de lei seca ("${lei?.nome || "Legislação"}").`,
                    `Revise cada item abaixo verificando rigorosamente:`,
                    `1) Se o "gabarito" (true/false) está 100% correto conforme o texto vigente da lei seca.`,
                    `2) Se a "explicacao" e o "texto_legal" correspondem exatamente ao dispositivo citado, sem erros ou invenções.`,
                    `Corrija qualquer erro encontrado e devolva APENAS o array JSON final auditado (sem texto antes ou depois), mantendo todos os ${payloadAuditoria.length} itens no formato:`,
                    `[{"id": 123, "gabarito": true, "explicacao": "...", "texto_legal": "..."}]`,
                    ``,
                    `Itens para auditar:`,
                    JSON.stringify(payloadAuditoria, null, 2)
                ].join("\n");

                await navigator.clipboard.writeText(promptAud);
                status(`Passo 2: Prompt de auditoria copiado (${payloadAuditoria.length} questões)! Cole na IA auditora e cole o resultado no campo 2.`);
                $("dls4-ia-auditoria")?.focus();
            } catch (err) {
                status("Erro ao gerar prompt de auditoria: " + err.message);
            }
        };

        $("dls4-ia-auditoria").oninput = atualizarEstadoAuditoria;

        $("dls4-limpar-ia").onclick = () => {
            if ($("dls4-ia-json")) $("dls4-ia-json").value = "";
            if ($("dls4-ia-auditoria")) $("dls4-ia-auditoria").value = "";
            atualizarEstadoAuditoria();
        };

        $("dls4-importar-ia").onclick = async () => {
            atualizarEstadoAuditoria();
            if (!auditoriaPronta || !questoesAuditadasProntas.length) {
                return status("Cole um JSON de auditoria válido no campo 2 antes de autorizar a importação.");
            }

            const lei = obterLeiSelecionada() || leiAtual;
            setBusy(true);
            resultado("");
            try {
                const r = await window.LeiSecaDecorando.importarLista(questoesAuditadasProntas, msg => {
                    status(`Importando questões auditadas no D1: ${msg}`);
                });

                const slug = questoesAuditadasProntas[0]?.legislacao || lei?.slug;
                if (slug) {
                    const ids = await buscarIdsImportadosD1(slug);
                    window.LeiSecaDecorandoIntegracao?.definirImportadas?.(ids);
                }
                await carregarCatalogoD1();
                if ($("dls4-ia-json")) $("dls4-ia-json").value = "";
                if ($("dls4-ia-auditoria")) $("dls4-ia-auditoria").value = "";
                atualizarEstadoAuditoria();
                status("Importação auditada concluída.");
                resultado(
                    `Importação IA (auditada) finalizada: ${r.novas} novas · ${r.duplicadas} duplicadas · ${r.lotes} lote(s) enviados ao D1.`
                );
                if ($("dls4-pos-import")) $("dls4-pos-import").hidden = false;
            } catch (err) {
                status("Erro ao importar respostas auditadas: " + err.message);
            } finally {
                setBusy(false);
            }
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

        $("dls4-estudar-agora")?.addEventListener("click", () => {
            if (typeof showView === "function") {
                showView("decorando");
            } else {
                $("nav-decorando")?.click();
            }
        });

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
                    if ($("dls4-pos-import")) $("dls4-pos-import").hidden = false;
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
