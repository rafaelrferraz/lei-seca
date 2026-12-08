window.LeiSecaGestaoConteudo = (() => {
    "use strict";
    const $ = id => document.getElementById(id);

    const MODELOS = [
        { id: "gemini-4-neon-low", nome: "Rápido (Gemini 4 Neon · Low)" },
        { id: "gemini-4-neon-medium", nome: "Equilibrado (Gemini 4 Neon · Medium)" },
        { id: "gemini-4-neon-high", nome: "Profundo (Gemini 4 Neon · High)" },
        { id: "gemini-4-hydrogen-low", nome: "Econômico (Gemini 4 Hydrogen · Low)" },
        { id: "claude-sonnet-5-5-low", nome: "Auditoria padrão (Claude Sonnet 5.5 · Low)" },
        { id: "claude-sonnet-5-5-medium", nome: "Auditoria rigorosa (Claude Sonnet 5.5 · Medium)" }
    ];

    let jobsCache = [];
    let servidorOnline = false;
    let pollTimer = null;
    const instancias = [];

    async function api(path, opts = {}) {
        const resp = await fetch("/api" + path, {
            credentials: "same-origin",
            cache: "no-store",
            method: opts.method || "GET",
            headers: opts.body ? { "Content-Type": "application/json" } : undefined,
            body: opts.body ? JSON.stringify(opts.body) : undefined
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.erro || `HTTP ${resp.status}`);
        return data;
    }

    function opcoesModelos(padrao) {
        return MODELOS.map(m => `<option value="${m.id}"${m.id === padrao ? " selected" : ""}>${m.nome}</option>`).join("");
    }

    function slugify(s) {
        return String(s || "legislacao")
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 85) || "legislacao";
    }

    // Adaptadores de origem: única diferença entre Lei Seca e Decorando
    const ADAPTADORES = {
        leiseca: {
            titulo: "Conteúdo Lei Seca",
            rotuloOrigem: "Lei Seca",
            tabelaDestino: "questoes",
            async listarLegislacoes() {
                const [resFontes, resBanco] = await Promise.all([
                    api("/gerador/fontes?incluir_incompletas=1").catch(() => ({ fontes: [] })),
                    api("/banco/catalogo").catch(() => ({ legislacoes: [] }))
                ]);
                const mapa = new Map();
                for (const f of (resFontes.fontes || [])) {
                    const slug = slugify(f.legislacao || f.nome || f.id);
                    mapa.set(slug, {
                        id: f.id,
                        slug,
                        nome: f.nome || f.legislacao || f.id,
                        total: Number(f.total_questoes || f.total_artigos || 0),
                        temFonteGerador: true,
                        meta: f
                    });
                }
                for (const b of (resBanco.legislacoes || [])) {
                    const slug = slugify(b.id || b.nome);
                    if (mapa.has(slug)) {
                        const existente = mapa.get(slug);
                        if (Number(b.total || 0) > existente.total) existente.total = Number(b.total || 0);
                    } else {
                        mapa.set(slug, {
                            id: b.id,
                            slug,
                            nome: b.nome || b.id,
                            total: Number(b.total || 0),
                            temFonteGerador: false,
                            meta: b
                        });
                    }
                }
                return [...mapa.values()];
            },
            abrirModalAdicionar(aoConcluir) {
                const modal = $("modal-add-legislacao-ls");
                if (modal && typeof modal.showModal === "function") {
                    modal.showModal();
                    $("ger-url-extracao")?.focus();
                    modal.addEventListener("close", () => aoConcluir(), { once: true });
                }
            },
            async iniciarAutomatico(item, cfg) {
                await api("/gerador/jobs", {
                    method: "POST",
                    body: {
                        fonte_id: item.id,
                        escopo: cfg.escopo,
                        quantidade_dispositivos: cfg.quantidade,
                        modelo_geracao: cfg.modeloGeracao,
                        modelo_auditoria: cfg.modeloAuditoria,
                        auto_importar: cfg.autoImportar
                    }
                });
            },
            irParaEstudo() {
                if (typeof showView === "function") showView("study");
                else $("nav-study")?.click();
            }
        },
        decorando: {
            titulo: "Conteúdo Decorando",
            rotuloOrigem: "Decorando",
            tabelaDestino: "decorando_questoes",
            async listarLegislacoes() {
                const lista = window.LeiSecaDecorando?.catalogo
                    ? await window.LeiSecaDecorando.catalogo().catch(() => [])
                    : [];
                return (lista || []).map(l => ({
                    id: String(l.id || "").replace(/^decorando-/, ""),
                    nome: l.nome || l.id,
                    total: Number(l.total || 0),
                    meta: l
                }));
            },
            abrirModalAdicionar(aoConcluir) {
                const modal = $("modal-add-legislacao-dec");
                if (modal && typeof modal.showModal === "function") {
                    modal.dataset.ultimaSelecionada = "";
                    modal.showModal();
                    modal.dispatchEvent(new CustomEvent("open-sync"));
                    $("modal-dec-busca")?.focus();
                    modal.addEventListener("close", () => {
                        let recem = null;
                        try { recem = modal.dataset.ultimaSelecionada ? JSON.parse(modal.dataset.ultimaSelecionada) : null; } catch {}
                        aoConcluir(recem);
                    }, { once: true });
                }
            },
            async iniciarAutomatico(item, cfg) {
                let selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                if (!selecionadas.length) {
                    $("dls-todos")?.click();
                    selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                }
                if (!selecionadas.length) {
                    // Carrega o inventário da lei selecionada automaticamente em segundo plano
                    const selDls = $("dls-lei");
                    if (selDls && selDls.options.length <= 1) {
                        $("dls4-catalogo")?.click();
                        for (let t = 0; t < 20 && selDls.options.length <= 1; t++) {
                            await new Promise(r => setTimeout(r, 300));
                        }
                    }
                    if (selDls) {
                        const alvoSlug = slugify(item.id || item.nome);
                        const matchOpt = [...selDls.options].find(o =>
                            o.value && (slugify(o.textContent.replace(/\s*\(\d+\)\s*$/, "")) === alvoSlug || o.value === String(item.id))
                        );
                        if (matchOpt) {
                            selDls.value = matchOpt.value;
                            selDls.dispatchEvent(new Event("change"));
                            $("dls4-inventario")?.click();
                            for (let t = 0; t < 40; t++) {
                                await new Promise(r => setTimeout(r, 350));
                                $("dls-todos")?.click();
                                selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                                if (selecionadas.length) break;
                            }
                        }
                    }
                }
                const alvo = selecionadas.length
                    ? (cfg.quantidade > 0 ? selecionadas.slice(0, cfg.quantidade) : selecionadas)
                    : [];
                if (!alvo.length) {
                    throw new Error("Não há questões novas disponíveis no inventário do Decorando para esta legislação (verifique se o Tampermonkey do Decorando está ativo).");
                }
                const slug = slugify(item.id || item.nome);
                await api("/gerador/jobs", {
                    method: "POST",
                    body: {
                        fonte_id: slug,
                        escopo: "decorando",
                        quantidade_dispositivos: alvo.length,
                        lei_decorando: { id: item.id, slug, nome: item.nome },
                        questoes_decorando: alvo,
                        modelo_geracao: cfg.modeloGeracao,
                        modelo_auditoria: cfg.modeloAuditoria,
                        auto_importar: cfg.autoImportar
                    }
                });
            },
            irParaEstudo() {
                if (typeof showView === "function") showView("decorando");
                else $("nav-decorando")?.click();
            }
        }
    };

    function montarComponente(container, origem) {
        const adapt = ADAPTADORES[origem];
        if (!container || !adapt) return null;

        const pfx = `gc-${origem}`;
        if ($(`${pfx}-root`)) return null;

        // Oculta o HTML legado dentro do container (mantendo os IDs no DOM para adaptadores/Tampermonkey)
        const legadoWrap = document.createElement("div");
        legadoWrap.id = `${pfx}-legado-bridge`;
        legadoWrap.hidden = true;
        while (container.firstChild) {
            legadoWrap.appendChild(container.firstChild);
        }
        container.appendChild(legadoWrap);

        // Move o modal do Lei Seca para document.body (nunca dentro de um ancestral hidden!)
        if (origem === "leiseca") {
            const modalLS = $("modal-add-legislacao-ls");
            if (modalLS && modalLS.parentElement !== document.body) {
                document.body.appendChild(modalLS);
            }
            const fecharModalLS = () => modalLS?.close();
            $("modal-add-ls-fechar")?.addEventListener("click", fecharModalLS);
            $("modal-add-ls-cancelar")?.addEventListener("click", fecharModalLS);
            let extracaoTimer = null;
            let extracaoInicio = 0;
            const logDebugExtracao = (tag, info) => {
                const pre = $("gc-leiseca-extracao-debug");
                if (!pre) return;
                const ts = new Date().toLocaleTimeString("pt-BR");
                const linha = `[${ts}] [${tag}] ${typeof info === "string" ? info : JSON.stringify(info).slice(0, 320)}`;
                pre.textContent = (pre.textContent ? pre.textContent + "\n" : "") + linha;
                pre.scrollTop = pre.scrollHeight;
            };

            window.addEventListener("message", ev => {
                if (ev.origin !== location.origin || !ev.data || typeof ev.data !== "object") return;
                if ($("gc-leiseca-extracao-bar") && !$("gc-leiseca-extracao-bar").hidden) {
                    const tipo = ev.data.tipo || ev.data.type || "";
                    const payload = ev.data.payload || ev.data.dados || null;
                    logDebugExtracao("postMessage", {
                        ns: ev.data.ns || ev.data.namespace || "",
                        tipo,
                        erro: ev.data.erro || ev.data.error || payload?.erro || payload?.mensagem || "",
                        resumo: payload ? JSON.stringify(payload).slice(0, 220) : ""
                    });
                    if (tipo === "EXTRACAO_RESULTADO" && payload) {
                        clearInterval(extracaoTimer);
                        if ($("gc-leiseca-extracao-prog")) $("gc-leiseca-extracao-prog").style.width = "100%";
                        if (payload.ok === false || payload.erro) {
                            if ($("gc-leiseca-extracao-titulo")) $("gc-leiseca-extracao-titulo").textContent = "⚠ Falha na extração";
                            if ($("gc-leiseca-extracao-msg")) {
                                $("gc-leiseca-extracao-msg").textContent = payload.erro || payload.mensagem || "O extrator retornou erro.";
                            }
                        } else if (payload.metadados || payload.blocos) {
                            const tit = payload.metadados?.titulo || $("ger-cad-nome")?.value || "Legislação extraída";
                            const qtdBlocos = Array.isArray(payload.blocos) ? payload.blocos.length : 0;
                            if ($("gc-leiseca-extracao-titulo")) $("gc-leiseca-extracao-titulo").textContent = "✓ Extração concluída!";
                            if ($("gc-leiseca-extracao-msg")) {
                                $("gc-leiseca-extracao-msg").textContent = `${tit}${qtdBlocos ? ` (${qtdBlocos} blocos/artigos)` : ""} pronta para cadastro.`;
                            }
                            if ($("gc-leiseca-extracao-acoes")) $("gc-leiseca-extracao-acoes").hidden = false;
                        }
                    } else if (tipo === "ERRO") {
                        clearInterval(extracaoTimer);
                        if ($("gc-leiseca-extracao-titulo")) $("gc-leiseca-extracao-titulo").textContent = "⚠ Falha na extração";
                        if ($("gc-leiseca-extracao-prog")) $("gc-leiseca-extracao-prog").style.width = "100%";
                        if ($("gc-leiseca-extracao-msg")) {
                            $("gc-leiseca-extracao-msg").textContent = ev.data.erro || payload?.erro || "Erro retornado pelo extrator.";
                        }
                    }
                }
            });

            $("ger-btn-extrair")?.addEventListener("click", () => {
                const url = ($("ger-url-extracao")?.value || "").trim();
                modalLS?.close();
                const bar = $("gc-leiseca-extracao-bar");
                if ($("gc-leiseca-hist-details")) $("gc-leiseca-hist-details").open = true;
                if ($("gc-leiseca-extracao-debug")) $("gc-leiseca-extracao-debug").textContent = "";
                logDebugExtracao("CLICK", `Extrair clicado | URL=${url || "(vazia)"} | ponte=${($("ger-ponte-status")?.textContent || "").trim()}`);
                if (bar) {
                    bar.hidden = false;
                    $("gc-leiseca-extracao-titulo").textContent = "Extraindo legislação em segundo plano…";
                    $("gc-leiseca-extracao-msg").textContent = url ? `Fonte: ${url}` : "Aguardando resposta do extrator…";
                    $("gc-leiseca-extracao-prog").style.width = "15%";
                    $("gc-leiseca-extracao-acoes").hidden = true;
                    extracaoInicio = Date.now();
                    clearInterval(extracaoTimer);
                    extracaoTimer = setInterval(() => {
                        const seg = Math.floor((Date.now() - extracaoInicio) / 1000);
                        if ($("gc-leiseca-extracao-tempo")) $("gc-leiseca-extracao-tempo").textContent = `${seg}s`;
                        const pct = Math.min(88, 15 + seg * 4);
                        if ($("gc-leiseca-extracao-prog")) $("gc-leiseca-extracao-prog").style.width = `${pct}%`;
                    }, 1000);
                }
            });
            $("gc-leiseca-extracao-confirmar")?.addEventListener("click", () => {
                if (modalLS && typeof modalLS.showModal === "function") modalLS.showModal();
            });
            const cancelarExtracaoUI = () => {
                clearInterval(extracaoTimer);
                if ($("gc-leiseca-extracao-bar")) $("gc-leiseca-extracao-bar").hidden = true;
                $("ger-btn-limpar-extracao")?.click();
            };
            // Listeners de #gc-leiseca-extracao-* são vinculados após root entrar no DOM (abaixo)
            container.dataset.temCancelarExtracao = "1";
            window.__leiSecaCancelarExtracaoUI = cancelarExtracaoUI;
            $("ger-btn-cadastrar-fonte")?.addEventListener("click", () => {
                clearInterval(extracaoTimer);
                if ($("gc-leiseca-extracao-bar")) $("gc-leiseca-extracao-bar").hidden = true;
                setTimeout(() => modalLS?.close(), 800);
            });
            const previa = $("ger-extracao-previa");
            if (previa) {
                new MutationObserver(() => {
                    if (!previa.hidden) {
                        clearInterval(extracaoTimer);
                        if (window.__leiSecaSlugVinculo && $("ger-cad-slug")) {
                            $("ger-cad-slug").value = window.__leiSecaSlugVinculo;
                            window.__leiSecaSlugVinculo = "";
                        }
                        const nomeCad = ($("ger-cad-nome")?.value || "").trim();
                        const slugCad = ($("ger-cad-slug")?.value || "").trim();
                        if ($("gc-leiseca-extracao-bar")) {
                            $("gc-leiseca-extracao-bar").hidden = false;
                            $("gc-leiseca-extracao-titulo").textContent = "✓ Extração concluída! Cadastrando…";
                            $("gc-leiseca-extracao-prog").style.width = "100%";
                            $("gc-leiseca-extracao-msg").textContent = (nomeCad || "Legislação extraída") + " sendo cadastrada automaticamente.";
                            $("gc-leiseca-extracao-acoes").hidden = true;
                        }
                        if (nomeCad && slugCad && $("ger-btn-cadastrar-fonte")) {
                            setTimeout(() => {
                                $("ger-btn-cadastrar-fonte")?.click();
                            }, 150);
                        } else if ($("gc-leiseca-extracao-acoes")) {
                            $("gc-leiseca-extracao-titulo").textContent = "✓ Extração concluída!";
                            $("gc-leiseca-extracao-msg").textContent = "Revise os dados e confirme o cadastro.";
                            $("gc-leiseca-extracao-acoes").hidden = false;
                        }
                    }
                }).observe(previa, { attributes: true, attributeFilter: ["hidden"] });
            }
            const ponteSt = $("ger-ponte-status");
            if (ponteSt) {
                new MutationObserver(() => {
                    const txt = (ponteSt.textContent || "").trim();
                    if (txt && $("gc-leiseca-extracao-msg") && $("gc-leiseca-extracao-bar") && !$("gc-leiseca-extracao-bar").hidden) {
                        $("gc-leiseca-extracao-msg").textContent = txt;
                        logDebugExtracao("PONTE", txt);
                    }
                }).observe(ponteSt, { childList: true, characterData: true, subtree: true });
            }
        }

        // No Decorando, cria um modal LIMPO contendo SOMENTE pesquisa no catálogo + Adicionar + Cancelar
        if (origem === "decorando" && !$("modal-add-legislacao-dec")) {
            const dlg = document.createElement("dialog");
            dlg.id = "modal-add-legislacao-dec";
            dlg.style.cssText = "max-width:540px;width:calc(100% - 24px);border:1px solid var(--border);border-radius:14px;padding:18px;background:var(--panel);color:var(--text);box-shadow:0 18px 48px rgba(0,0,0,.28);";
            dlg.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                    <h3 style="margin:0">Adicionar legislação ou caderno</h3>
                    <button type="button" id="modal-add-dec-fechar" class="btn-ghost" style="padding:4px 8px;">✕</button>
                </div>
                <p class="muted" style="margin:0 0 10px;font-size:13px;">Pesquise e selecione uma legislação ou caderno do catálogo do Decorando.</p>
                <input type="search" id="modal-dec-busca" placeholder="Pesquisar legislação ou caderno..." style="width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--text);margin-bottom:10px;">
                <select id="modal-dec-select" size="7" style="width:100%;padding:6px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--text);margin-bottom:12px;"></select>
                <div id="modal-dec-status" class="muted" style="font-size:12px;margin-bottom:10px;"></div>
                <div style="display:flex;justify-content:flex-end;gap:8px;">
                    <button type="button" id="modal-dec-cancelar">Cancelar</button>
                    <button type="button" id="modal-dec-adicionar" class="btn-primary">Adicionar</button>
                </div>
            `;
            document.body.appendChild(dlg);

            const sincronizarOpcoesModalDec = () => {
                const src = $("dls-lei");
                const dst = $("modal-dec-select");
                const q = ($("modal-dec-busca")?.value || "").toLocaleLowerCase("pt-BR");
                if (!src || !dst) return;
                dst.replaceChildren();
                let count = 0;
                for (const opt of src.options) {
                    if (!opt.value) continue;
                    if (!q || opt.textContent.toLocaleLowerCase("pt-BR").includes(q)) {
                        dst.add(new Option(opt.textContent, opt.value));
                        count++;
                    }
                }
                if ($("modal-dec-status")) {
                    $("modal-dec-status").textContent = count
                        ? `${count} item(ns) disponível(is) no catálogo.`
                        : "Carregando catálogo do Decorando…";
                }
            };

            $("modal-dec-busca")?.addEventListener("input", sincronizarOpcoesModalDec);
            const srcLei = $("dls-lei");
            if (srcLei) {
                new MutationObserver(sincronizarOpcoesModalDec).observe(srcLei, { childList: true });
            }

            const fechar = () => dlg.close();
            $("modal-add-dec-fechar")?.addEventListener("click", fechar);
            $("modal-dec-cancelar")?.addEventListener("click", fechar);

            dlg.addEventListener("open-sync", () => {
                sincronizarOpcoesModalDec();
                // Se o catálogo ainda estiver vazio, dispara atualização automática em segundo plano
                if ($("dls-lei") && $("dls-lei").options.length <= 1) {
                    $("dls4-catalogo")?.click();
                }
            });

            $("modal-dec-adicionar")?.addEventListener("click", () => {
                const dst = $("modal-dec-select");
                const val = dst?.value;
                if (!val) return;
                const nome = dst.selectedOptions?.[0]?.textContent?.replace(/\s*\(\d+\)\s*$/, "").trim() || "Legislação";
                const slug = slugify(nome);
                if ($("dls-lei")) {
                    $("dls-lei").value = val;
                    $("dls-lei").dispatchEvent(new Event("change"));
                }
                // Carrega inventário automaticamente em segundo plano
                $("dls4-inventario")?.click();
                dlg.dataset.ultimaSelecionada = JSON.stringify({ id: slug, nome, total: 0 });
                dlg.close();
            });
        }

        let itens = [];
        let qtdSelecionada = 50;
        let modo = "automatico";

        const root = document.createElement("div");
        root.id = `${pfx}-root`;
        root.dataset.gestorUnificado = origem;
        root.innerHTML = `
            <section class="panel" style="padding:18px;margin-bottom:14px;">
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
                    <div>
                        <h2 style="margin:0;font-size:18px;">${adapt.titulo}</h2>
                        <div class="muted" style="font-size:12.5px;">Selecione uma legislação ou caderno para gerenciar e gerar questões.</div>
                    </div>
                    <span id="${pfx}-srv-status" style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:var(--soft);">Verificando servidor…</span>
                </div>

                <label style="display:block;margin:0;">
                    <span style="font-size:13px;font-weight:600;">Legislação ou caderno</span>
                    <select id="${pfx}-select" style="width:100%;margin-top:6px;"></select>
                </label>
            </section>

            <section class="panel" id="${pfx}-workspace" style="padding:18px;margin-bottom:14px;" hidden>
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:12px;margin-bottom:14px;border-bottom:1px solid var(--border);">
                    <div>
                        <strong id="${pfx}-sel-nome" style="font-size:16px;">—</strong>
                        <div id="${pfx}-sel-resumo" class="muted" style="font-size:12.5px;margin-top:2px;">—</div>
                    </div>
                    <button type="button" id="${pfx}-btn-estudar-topo" style="padding:6px 12px;font-size:12.5px;">▶ Estudar disponíveis</button>
                </div>

                <div id="${pfx}-aviso-fonte" style="margin-bottom:14px;padding:12px 14px;border:1px solid var(--orange,#d97706);border-radius:10px;background:var(--soft);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;" hidden>
                    <span id="${pfx}-aviso-fonte-txt" style="font-size:12.5px;"></span>
                    <button type="button" id="${pfx}-aviso-fonte-btn" class="btn-primary" style="padding:5px 12px;font-size:12px;"></button>
                </div>

                <details id="${pfx}-mapa-details" style="margin-bottom:14px;">
                    <summary id="${pfx}-mapa-summary" style="cursor:pointer;font-size:13px;font-weight:600;">Mapeamento de artigos e itens (clique para expandir)</summary>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;">
                        <button type="button" id="${pfx}-mapa-todos" style="padding:4px 10px;font-size:12px;">Selecionar pendentes</button>
                        <button type="button" id="${pfx}-mapa-nenhum" style="padding:4px 10px;font-size:12px;">Desmarcar todos</button>
                    </div>
                    <div id="${pfx}-mapa-lista" style="max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:12.5px;"></div>
                </details>

                <div class="filters" style="margin-bottom:14px;">
                    <label>O que deseja processar?
                        <select id="${pfx}-escopo">
                            <option value="nao_processados">Conteúdo ainda não processado</option>
                            <option value="selecionados">Artigos ou tópicos específicos</option>
                            <option value="pendencias">Reprocessar pendências</option>
                        </select>
                    </label>
                    <label>Quantidade de itens
                        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;" id="${pfx}-qtd-pills">
                            <button type="button" data-qtd="25" style="padding:5px 10px;font-size:12px;">25</button>
                            <button type="button" data-qtd="50" class="btn-primary" style="padding:5px 10px;font-size:12px;">50</button>
                            <button type="button" data-qtd="100" style="padding:5px 10px;font-size:12px;">100</button>
                            <button type="button" data-qtd="0" style="padding:5px 10px;font-size:12px;">Todos</button>
                            <input id="${pfx}-qtd-custom" type="number" min="1" max="5000" placeholder="Outra" style="width:76px;padding:4px 8px;font-size:12px;">
                        </div>
                    </label>
                    <label>Modo de processamento
                        <div style="display:flex;gap:6px;margin-top:4px;" id="${pfx}-modo-pills">
                            <button type="button" data-modo="automatico" class="btn-primary" style="padding:5px 12px;font-size:12px;">Automático</button>
                            <button type="button" data-modo="manual" style="padding:5px 12px;font-size:12px;">Manual</button>
                        </div>
                    </label>
                </div>

                <details style="margin-bottom:14px;">
                    <summary style="cursor:pointer;font-size:12.5px;color:var(--muted);">Configurações avançadas</summary>
                    <div class="filters" style="margin-top:10px;">
                        <label>Modelo de geração
                            <select id="${pfx}-mod-ger">${opcoesModelos("gemini-4-neon-low")}</select>
                        </label>
                        <label>Modelo de auditoria
                            <select id="${pfx}-mod-aud">${opcoesModelos("claude-sonnet-5-5-low")}</select>
                        </label>
                    </div>
                    <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;margin-top:6px;">
                        <input id="${pfx}-auto-import" type="checkbox" checked>
                        <span>Importar automaticamente cada lote aprovado</span>
                    </label>
                </details>

                <div id="${pfx}-modo-auto-box" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding-top:12px;border-top:1px solid var(--border);">
                    <div id="${pfx}-resumo-op" class="muted" style="font-size:13px;">—</div>
                    <button type="button" id="${pfx}-btn-iniciar" class="btn-primary">▶ Iniciar geração automática</button>
                </div>

                <div id="${pfx}-modo-manual-box" style="padding-top:12px;border-top:1px solid var(--border);" hidden>
                    <p class="muted" style="margin:0 0 8px;font-size:13px;">Fluxo manual com prompt, auditoria e normalização automática de JSON.</p>
                    <button type="button" id="${pfx}-btn-abrir-manual" class="btn-primary">Abrir fluxo manual desta legislação</button>
                </div>

                <div id="${pfx}-ativo" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);" hidden>
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                        <strong id="${pfx}-etapa" style="font-size:13px;">—</strong>
                        <div style="display:flex;gap:6px;">
                            <button type="button" id="${pfx}-btn-pausar" style="padding:4px 10px;font-size:12px;">Pausar</button>
                            <button type="button" id="${pfx}-btn-retomar" style="padding:4px 10px;font-size:12px;" hidden>Retomar</button>
                            <button type="button" id="${pfx}-btn-cancelar" style="padding:4px 10px;font-size:12px;">Cancelar</button>
                        </div>
                    </div>
                    <div class="track" style="margin:8px 0;"><div id="${pfx}-bar" style="width:0%;height:100%;background:var(--blue);transition:width .25s;"></div></div>
                    <div id="${pfx}-metricas" class="muted" style="font-size:12.5px;"></div>
                    <details style="margin-top:8px;">
                        <summary style="cursor:pointer;font-size:12px;color:var(--muted);">Histórico de atividades</summary>
                        <pre id="${pfx}-logs" style="max-height:180px;overflow:auto;font-size:11.5px;background:var(--soft);padding:8px;border-radius:8px;margin-top:6px;white-space:pre-wrap;"></pre>
                    </details>
                </div>

                <div id="${pfx}-relatorio" style="margin-top:14px;padding:14px;border:1px solid var(--border);border-radius:10px;background:var(--soft);" hidden>
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                        <strong id="${pfx}-rel-titulo" style="font-size:14px;">Relatório da operação</strong>
                        <button type="button" id="${pfx}-rel-dispensar" class="btn-ghost" style="padding:3px 8px;font-size:12px;">Dispensar ✕</button>
                    </div>
                    <div id="${pfx}-rel-metricas" style="font-size:13px;margin-bottom:8px;"></div>
                    <details style="margin-bottom:10px;">
                        <summary style="cursor:pointer;font-size:12px;color:var(--muted);">Ver detalhes e debug da execução</summary>
                        <div id="${pfx}-rel-atividades" class="muted" style="font-size:12px;margin-top:6px;white-space:pre-line;"></div>
                    </details>
                    <button type="button" id="${pfx}-rel-estudar" class="btn-primary" style="padding:6px 12px;font-size:12.5px;">▶ Estudar questões disponíveis</button>
                </div>
            </section>

            <details id="${pfx}-hist-details" style="margin-top:6px;">
                <summary style="cursor:pointer;font-size:12.5px;color:var(--muted);">Histórico de execuções (${adapt.rotuloOrigem})</summary>
                <div id="${pfx}-extracao-bar" style="margin:8px 0;padding:10px 12px;border:1px solid var(--blue);border-radius:9px;background:var(--soft);" hidden>
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                        <strong id="${pfx}-extracao-titulo" style="font-size:12.5px;">Extraindo legislação…</strong>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <span id="${pfx}-extracao-tempo" class="muted" style="font-size:11.5px;">0s</span>
                            <button type="button" id="${pfx}-extracao-x" class="btn-ghost" style="padding:2px 6px;font-size:12px;" title="Cancelar e fechar">✕</button>
                        </div>
                    </div>
                    <div class="track" style="margin:6px 0;"><div id="${pfx}-extracao-prog" style="width:20%;height:100%;background:var(--blue);transition:width .4s;"></div></div>
                    <div id="${pfx}-extracao-msg" class="muted" style="font-size:12px;">Aguardando resposta do extrator…</div>
                    <div id="${pfx}-extracao-acoes" style="margin-top:6px;display:flex;gap:8px;" hidden>
                        <button type="button" id="${pfx}-extracao-confirmar" class="btn-primary" style="padding:4px 10px;font-size:12px;">Confirmar e cadastrar</button>
                        <button type="button" id="${pfx}-extracao-fechar" class="btn-ghost" style="padding:4px 8px;font-size:11.5px;">Dispensar</button>
                    </div>
                    <details style="margin-top:6px;">
                        <summary style="cursor:pointer;font-size:11.5px;color:var(--muted);">Debugador (eventos por baixo dos panos)</summary>
                        <pre id="${pfx}-extracao-debug" style="max-height:160px;overflow:auto;font-size:11px;background:var(--panel);border:1px solid var(--border);padding:6px 8px;border-radius:6px;margin-top:4px;white-space:pre-wrap;"></pre>
                    </details>
                </div>
                <div id="${pfx}-historico" class="muted" style="font-size:12.5px;margin-top:6px;">Nenhuma execução registrada.</div>
                <details style="margin-top:8px;">
                    <summary style="cursor:pointer;font-size:11.5px;color:var(--muted);">Debugador geral (todos os processos: automático, manual, extração e API)</summary>
                    <div style="display:flex;gap:6px;margin:4px 0;">
                        <button type="button" id="${pfx}-debug-copiar" style="padding:2px 8px;font-size:11px;">Copiar log</button>
                        <button type="button" id="${pfx}-debug-limpar" style="padding:2px 8px;font-size:11px;">Limpar</button>
                    </div>
                    <pre id="${pfx}-debug-geral" style="max-height:200px;overflow:auto;font-size:11px;background:var(--panel);border:1px solid var(--border);padding:6px 8px;border-radius:6px;white-space:pre-wrap;"></pre>
                </details>
            </details>
        `;

        container.prepend(root);

        if (origem === "leiseca") {
            const modalLS = $("modal-add-legislacao-ls");
            root.querySelector("#gc-leiseca-extracao-x")?.addEventListener("click", () => {
                window.__leiSecaCancelarExtracaoUI?.();
            });
            root.querySelector("#gc-leiseca-extracao-fechar")?.addEventListener("click", () => {
                window.__leiSecaCancelarExtracaoUI?.();
            });
            root.querySelector("#gc-leiseca-extracao-confirmar")?.addEventListener("click", () => {
                const btnCad = $("ger-btn-cadastrar-fonte");
                if (btnCad) {
                    if ($("gc-leiseca-extracao-titulo")) $("gc-leiseca-extracao-titulo").textContent = "⏳ Cadastrando legislação…";
                    btnCad.click();
                    setTimeout(() => void recarregarLista(), 1200);
                }
            });
        }

        const sel = $(`${pfx}-select`);
        const workspace = $(`${pfx}-workspace`);

        function itemAtual() {
            return itens.find(i => String(i.id) === String(sel?.value)) || null;
        }

        let mapaItens = [];
        let mapaSelecionados = new Set();

        async function carregarMapeamento(it) {
            const sumEl = $(`${pfx}-mapa-summary`);
            const listEl = $(`${pfx}-mapa-lista`);
            if (!it || !sumEl || !listEl) return;
            mapaItens = [];
            mapaSelecionados.clear();
            sumEl.textContent = "Mapeamento de artigos e itens (carregando…)";
            listEl.textContent = "Carregando mapeamento…";

            try {
                if (origem === "leiseca") {
                    const slugLei = it.slug || slugify(it.id || it.nome);
                    const [rArt, rQ] = await Promise.all([
                        it.temFonteGerador !== false
                            ? api(`/gerador/fontes/${it.id}/artigos`).catch(() => ({ artigos: [] }))
                            : Promise.resolve({ artigos: [] }),
                        api(`/banco/questoes?legislacao=${encodeURIComponent(slugLei)}`).catch(() => ({ questoes: [] }))
                    ]);
                    const arts = Array.isArray(rArt.artigos) ? rArt.artigos : [];
                    const qsBanco = Array.isArray(rQ.questoes) ? rQ.questoes : [];

                    const normArt = s => {
                        const m = String(s || "").match(/Art\.?\s*(\d+[º°]?(?:-[A-Z])?)/i);
                        return m ? `Art. ${m[1].replace(/[º°]/g, "").toUpperCase()}` : String(s || "Sem artigo").trim();
                    };
                    const porArtBanco = new Map();
                    for (const q of qsBanco) {
                        const k = normArt(q.dispositivo || q.artigo);
                        porArtBanco.set(k, (porArtBanco.get(k) || 0) + 1);
                    }

                    const extrairDispositivosArtigo = (art) => {
                        const txt = String(art.texto_estruturado?.texto || art.texto || art.conteudo || "").trim();
                        const refBase = art.referencia || `Artigo ${art.ordem || ""}`;
                        if (!txt) return [{ id: `${art.id}:caput`, rotulo: `${refBase}, caput` }];
                        const linhas = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                        const itensDisp = [{ id: `${art.id}:caput`, rotulo: `${refBase}, caput` }];
                        for (let i = 1; i < linhas.length; i++) {
                            const m = linhas[i].match(/^(§\s*\d+[º°]?(?:-[A-Z]+)?|par[aá]grafo\s+[uú]nico|[IVXLCDM]+(?:-[A-Z]+)?\s*[-–—.]|[a-z]\))/i);
                            if (m) {
                                const rot = m[1].replace(/[-–—.]$/, "").trim();
                                itensDisp.push({ id: `${art.id}:L${i}`, rotulo: `${refBase}, ${rot}` });
                            }
                        }
                        return itensDisp;
                    };

                    if (arts.length) {
                        mapaItens = [];
                        for (const a of arts) {
                            const ref = a.referencia || `Artigo ${a.ordem || ""}`;
                            const noBanco = porArtBanco.get(normArt(ref)) || 0;
                            const disps = extrairDispositivosArtigo(a);
                            const procArt = Math.max(noBanco, Number(a.dispositivos_importados || a.importadas || 0));
                            disps.forEach((d, idxDisp) => {
                                const jaProc = idxDisp < procArt ? 1 : 0;
                                mapaItens.push({
                                    id: d.id,
                                    artigoId: String(a.id),
                                    rotulo: d.rotulo,
                                    total: 1,
                                    processados: jaProc,
                                    pendentes: jaProc ? 0 : 1
                                });
                            });
                        }
                    } else if (qsBanco.length) {
                        mapaItens = [...porArtBanco.entries()].map(([ref, qtd]) => ({
                            id: ref, rotulo: ref, total: qtd, processados: qtd, pendentes: 0
                        }));
                    }
                } else {
                    const todas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(false) || [];
                    const novas = new Set((window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || []).map(q => Number(q.id)));
                    const grupos = new Map();
                    for (const q of todas) {
                        const chave = (q.artigos && q.artigos[0]) || q.dispositivo || "Sem classificação";
                        const g = grupos.get(chave) || { id: chave, rotulo: chave, total: 0, processados: 0, pendentes: 0 };
                        g.total++;
                        if (novas.has(Number(q.id))) g.pendentes++;
                        else g.processados++;
                        grupos.set(chave, g);
                    }
                    mapaItens = [...grupos.values()];
                }

                const totGeral = mapaItens.reduce((s, x) => s + x.total, 0);
                const procGeral = mapaItens.reduce((s, x) => s + x.processados, 0);
                const pendGeral = mapaItens.reduce((s, x) => s + x.pendentes, 0);
                const qtdArtigos = new Set(mapaItens.map(m => m.artigoId || m.id)).size;

                const avisoFonte = $(`${pfx}-aviso-fonte`);
                const avisoTxt = $(`${pfx}-aviso-fonte-txt`);
                const avisoBtn = $(`${pfx}-aviso-fonte-btn`);
                if (avisoFonte) avisoFonte.hidden = true;

                if (origem === "leiseca" && it.temFonteGerador === false) {
                    if (avisoFonte && avisoTxt && avisoBtn) {
                        avisoTxt.textContent = `Texto integral de "${it.nome}" não está vinculado. Vincule o link para mapear todos os artigos sem duplicar.`;
                        avisoBtn.textContent = "Vincular texto pelo link";
                        avisoBtn.onclick = () => {
                            window.__leiSecaSlugVinculo = it.slug || it.id;
                            adapt.abrirModalAdicionar(() => void recarregarLista(it.id));
                        };
                        avisoFonte.hidden = false;
                    }
                    sumEl.textContent = `Mapeamento parcial: ${qtdArtigos} artigo(s) já no banco (vincule o texto integral para ver os pendentes)`;
                } else if (origem === "decorando" && !mapaItens.length) {
                    if (avisoFonte && avisoTxt && avisoBtn) {
                        avisoTxt.textContent = `Inventário completo de "${it.nome}" ainda não foi carregado nesta sessão.`;
                        avisoBtn.textContent = "Carregar inventário completo";
                        avisoBtn.onclick = () => {
                            adapt.abrirModalAdicionar(() => void carregarMapeamento(it));
                        };
                        avisoFonte.hidden = false;
                    }
                    sumEl.textContent = `Mapeamento: carregue o inventário completo para ver todos os artigos e pendentes`;
                } else {
                    sumEl.textContent = `Mapeamento: ${qtdArtigos} artigo(s) · ${totGeral} itens (${procGeral} processados · ${pendGeral} pendentes)`;
                }
                if (totGeral > 0) {
                    $(`${pfx}-sel-resumo`).textContent =
                        `Total: ${totGeral} itens · ${procGeral} processados · ${pendGeral} pendentes · Origem: ${adapt.rotuloOrigem}`;
                }

                if (!mapaItens.length) {
                    listEl.textContent = origem === "decorando"
                        ? "Inicie uma geração ou abra '+ Adicionar' para carregar o inventário completo desta lei."
                        : "Nenhum artigo encontrado para esta legislação.";
                    return;
                }

                listEl.replaceChildren();
                for (const m of mapaItens) {
                    const row = document.createElement("label");
                    row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);margin:0;cursor:pointer;";
                    const left = document.createElement("span");
                    left.style.cssText = "display:inline-flex;align-items:center;gap:6px;";
                    const cb = document.createElement("input");
                    cb.type = "checkbox";
                    cb.value = m.id;
                    cb.onchange = () => {
                        if (cb.checked) mapaSelecionados.add(m.id);
                        else mapaSelecionados.delete(m.id);
                        atualizarResumo();
                    };
                    left.append(cb, document.createTextNode(m.rotulo));
                    const right = document.createElement("span");
                    right.className = "muted";
                    right.textContent = `${m.processados}/${m.total} (${m.pendentes} pend.)`;
                    row.append(left, right);
                    listEl.append(row);
                }
            } catch (err) {
                sumEl.textContent = "Mapeamento indisponível";
                listEl.textContent = err.message;
            }
        }

        $(`${pfx}-mapa-todos`)?.addEventListener("click", () => {
            mapaSelecionados.clear();
            $(`${pfx}-mapa-lista`)?.querySelectorAll('input[type="checkbox"]').forEach(cb => {
                const m = mapaItens.find(x => x.id === cb.value);
                cb.checked = Boolean(m && m.pendentes > 0);
                if (cb.checked) mapaSelecionados.add(cb.value);
            });
            atualizarResumo();
        });
        $(`${pfx}-mapa-nenhum`)?.addEventListener("click", () => {
            mapaSelecionados.clear();
            $(`${pfx}-mapa-lista`)?.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
            atualizarResumo();
        });

        let ultimoIdMapeado = "";

        function atualizarResumo() {
            const it = itemAtual();
            if (!it) {
                workspace.hidden = true;
                return;
            }
            workspace.hidden = false;
            $(`${pfx}-sel-nome`).textContent = it.nome;
            if (String(it.id) !== ultimoIdMapeado) {
                ultimoIdMapeado = String(it.id);
                $(`${pfx}-sel-resumo`).textContent = `${it.total} questão(ões) disponíveis para estudo · Origem: ${adapt.rotuloOrigem}`;
                void carregarMapeamento(it);
            }
            const qtdTxt = qtdSelecionada === 0 ? "todos os itens elegíveis" : `até ${qtdSelecionada} itens`;
            const escTxt = mapaSelecionados.size > 0
                ? `${mapaSelecionados.size} artigo(s) selecionado(s)`
                : ($(`${pfx}-escopo`)?.selectedOptions?.[0]?.textContent?.toLowerCase() || "");
            $(`${pfx}-resumo-op`).textContent = `Processar ${qtdTxt} (${escTxt}) de "${it.nome}" em modo automático.`;
        }

        async function recarregarLista(selecionarItem = null) {
            const prev = (selecionarItem && typeof selecionarItem === "object") ? selecionarItem.id : (selecionarItem || sel.value);
            itens = await adapt.listarLegislacoes();
            if (selecionarItem && typeof selecionarItem === "object" && !itens.some(i => String(i.id) === String(selecionarItem.id))) {
                itens.unshift(selecionarItem);
            }
            sel.replaceChildren(new Option("Selecione uma legislação ou caderno...", ""));
            for (const it of itens) {
                sel.add(new Option(`${it.nome} (${it.total})`, String(it.id)));
            }
            sel.add(new Option("+ Adicionar legislação ou caderno", "__ADD__"));
            if (prev && prev !== "__ADD__" && itens.some(i => String(i.id) === String(prev))) {
                sel.value = String(prev);
            }
            atualizarResumo();
        }

        sel.addEventListener("change", () => {
            if (sel.value === "__ADD__") {
                sel.value = "";
                atualizarResumo();
                adapt.abrirModalAdicionar((recem) => void recarregarLista(recem || null));
                return;
            }
            atualizarResumo();
        });

        $(`${pfx}-escopo`)?.addEventListener("change", atualizarResumo);
        root.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(b => {
            b.addEventListener("click", () => {
                qtdSelecionada = Number(b.dataset.qtd);
                if ($(`${pfx}-qtd-custom`)) $(`${pfx}-qtd-custom`).value = "";
                root.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(x => x.classList.remove("btn-primary"));
                b.classList.add("btn-primary");
                atualizarResumo();
            });
        });
        $(`${pfx}-qtd-custom`)?.addEventListener("input", e => {
            const v = Number(e.target.value);
            if (v > 0) {
                qtdSelecionada = v;
                root.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(x => x.classList.remove("btn-primary"));
                atualizarResumo();
            }
        });
        root.querySelectorAll(`#${pfx}-modo-pills button`).forEach(b => {
            b.addEventListener("click", () => {
                modo = b.dataset.modo;
                root.querySelectorAll(`#${pfx}-modo-pills button`).forEach(x => x.classList.toggle("btn-primary", x === b));
                $(`${pfx}-modo-auto-box`).hidden = modo !== "automatico";
                $(`${pfx}-modo-manual-box`).hidden = modo !== "manual";
            });
        });

        const logDebugGeral = (tag, info) => {
            const pre = $(`${pfx}-debug-geral`);
            if (!pre) return;
            const ts = new Date().toLocaleTimeString("pt-BR");
            const txt = typeof info === "string" ? info : JSON.stringify(info).slice(0, 360);
            pre.textContent = (pre.textContent ? pre.textContent + "\n" : "") + `[${ts}] [${tag}] ${txt}`;
            pre.scrollTop = pre.scrollHeight;
        };

        $(`${pfx}-debug-limpar`)?.addEventListener("click", () => {
            if ($(`${pfx}-debug-geral`)) $(`${pfx}-debug-geral`).textContent = "";
        });
        $(`${pfx}-debug-copiar`)?.addEventListener("click", () => {
            const txt = $(`${pfx}-debug-geral`)?.textContent || "";
            if (txt) navigator.clipboard?.writeText(txt).catch(() => {});
        });

        window.addEventListener("message", ev => {
            if (ev.origin !== location.origin || !ev.data || typeof ev.data !== "object") return;
            const tipo = ev.data.tipo || ev.data.type || "";
            if (!tipo) return;
            logDebugGeral("POSTMSG", {
                ns: ev.data.ns || ev.data.namespace || "",
                tipo,
                erro: ev.data.erro || ev.data.error || ev.data.payload?.erro || ev.data.message || ""
            });
        });

        $(`${pfx}-btn-abrir-manual`)?.addEventListener("click", () => {
            logDebugGeral("MANUAL", `Fluxo manual aberto para ${itemAtual()?.nome || origem}`);
            if (origem === "decorando") {
                adapt.abrirModalAdicionar(() => void recarregarLista());
            } else {
                legadoWrap.hidden = !legadoWrap.hidden;
            }
        });

        $(`${pfx}-btn-estudar-topo`)?.addEventListener("click", () => adapt.irParaEstudo());
        $(`${pfx}-rel-estudar`)?.addEventListener("click", () => adapt.irParaEstudo());

        $(`${pfx}-btn-iniciar`)?.addEventListener("click", async () => {
            const it = itemAtual();
            if (!it) return;
            const btn = $(`${pfx}-btn-iniciar`);
            btn.disabled = true;
            const cfg = {
                escopo: $(`${pfx}-escopo`)?.value || "nao_processados",
                quantidade: qtdSelecionada,
                modeloGeracao: $(`${pfx}-mod-ger`)?.value || "gemini-4-neon-low",
                modeloAuditoria: $(`${pfx}-mod-aud`)?.value || "claude-sonnet-5-5-low",
                autoImportar: Boolean($(`${pfx}-auto-import`)?.checked)
            };
            logDebugGeral("AUTO_INICIAR", { item: it.nome, ...cfg });
            try {
                await adapt.iniciarAutomatico(it, cfg);
                logDebugGeral("AUTO_OK", "Job enfileirado com sucesso no servidor.");
                await atualizarJobsGlobal();
            } catch (err) {
                logDebugGeral("AUTO_ERRO", err.message);
                alert(err.message);
            } finally {
                btn.disabled = false;
            }
        });

        const acaoJob = async (acao) => {
            const ativo = jobsDaOrigem(origem).find(j => ["pendente", "executando", "pausado"].includes(j.status));
            if (!ativo) return;
            logDebugGeral("JOB_ACAO", `${acao} -> ${ativo.id}`);
            await api(`/gerador/jobs/${ativo.id}/${acao}`, { method: "POST" }).catch(e => {
                logDebugGeral("JOB_ACAO_ERRO", e.message);
                alert(e.message);
            });
            await atualizarJobsGlobal();
        };
        $(`${pfx}-btn-pausar`)?.addEventListener("click", () => acaoJob("pausar"));
        $(`${pfx}-btn-retomar`)?.addEventListener("click", () => acaoJob("retomar"));
        $(`${pfx}-btn-cancelar`)?.addEventListener("click", () => acaoJob("cancelar"));

        const dispKey = `gc-rel-disp-${origem}`;
        $(`${pfx}-rel-dispensar`)?.addEventListener("click", () => {
            const ultimo = jobsDaOrigem(origem).find(j => ["concluido", "erro", "cancelado"].includes(j.status));
            if (ultimo) { try { localStorage.setItem(dispKey, ultimo.id); } catch {} }
            $(`${pfx}-relatorio`).hidden = true;
        });

        const inst = { origem, pfx, dispKey, recarregarLista, selecionar: (id) => {
            if (!id) return;
            const s = String(id);
            if ([...sel.options].some(o => o.value === s)) {
                sel.value = s;
                atualizarResumo();
            } else {
                void recarregarLista(s);
            }
        } };
        instancias.push(inst);
        void recarregarLista();
        return inst;
    }

    function jobsDaOrigem(origem) {
        return jobsCache.filter(j => origem === "decorando" ? j.escopo === "decorando" : j.escopo !== "decorando");
    }

    async function atualizarJobsGlobal() {
        try {
            const [stExec, stJobs] = await Promise.all([
                api("/gerador/executor/status").catch(() => ({ online: false })),
                api("/gerador/jobs?limite=20").catch(() => ({ jobs: [] }))
            ]);
            servidorOnline = Boolean(stExec.online);
            jobsCache = Array.isArray(stJobs.jobs) ? stJobs.jobs : [];

            for (const inst of instancias) {
                const { origem, pfx, dispKey } = inst;
                const pill = $(`${pfx}-srv-status`);
                if (pill) {
                    pill.textContent = servidorOnline ? "● Servidor disponível" : "○ Servidor indisponível";
                    pill.style.color = servidorOnline ? "var(--green)" : "var(--muted)";
                }

                const meus = jobsDaOrigem(origem);
                const ativo = meus.find(j => ["pendente", "executando", "pausado"].includes(j.status));
                const boxAtivo = $(`${pfx}-ativo`);
                if (boxAtivo) {
                    if (ativo) {
                        boxAtivo.hidden = false;
                        const pct = ativo.dispositivos_total > 0
                            ? Math.round((ativo.dispositivos_processados / ativo.dispositivos_total) * 100)
                            : 10;
                        $(`${pfx}-etapa`).textContent = ativo.etapa_atual;
                        $(`${pfx}-bar`).style.width = pct + "%";
                        $(`${pfx}-metricas`).textContent =
                            `Processados: ${ativo.dispositivos_processados}/${ativo.dispositivos_total || "?"} · ` +
                            `Geradas: ${ativo.questoes_geradas} · Aprovadas: ${ativo.questoes_aprovadas} · Importadas: ${ativo.questoes_importadas}`;
                        $(`${pfx}-logs`).textContent = (ativo.logs || []).map(l => `• ${l.msg}`).join("\n");
                        $(`${pfx}-btn-pausar`).hidden = ativo.status === "pausado";
                        $(`${pfx}-btn-retomar`).hidden = ativo.status !== "pausado";
                    } else {
                        boxAtivo.hidden = true;
                    }
                }

                const boxRel = $(`${pfx}-relatorio`);
                if (boxRel && !ativo) {
                    const ultimo = meus.find(j => ["concluido", "erro", "cancelado"].includes(j.status));
                    let disp = "";
                    try { disp = localStorage.getItem(dispKey) || ""; } catch {}
                    if (ultimo && ultimo.id !== disp) {
                        boxRel.hidden = false;
                        $(`${pfx}-rel-titulo`).textContent = `${ultimo.status === "erro" ? "Falha" : "Concluído"} — ${ultimo.etapa_atual}`;
                        $(`${pfx}-rel-metricas`).innerHTML =
                            `Processados: <strong>${ultimo.dispositivos_processados}</strong> · ` +
                            `Geradas: <strong>${ultimo.questoes_geradas}</strong> · ` +
                            `Aprovadas: <strong>${ultimo.questoes_aprovadas}</strong> · ` +
                            `Importadas: <strong>${ultimo.questoes_importadas}</strong>`;
                        $(`${pfx}-rel-atividades`).textContent = (ultimo.logs || []).slice(-6).map(l => `• ${l.msg}`).join("\n");
                    } else {
                        boxRel.hidden = true;
                    }
                } else if (boxRel) {
                    boxRel.hidden = true;
                }

                const hist = $(`${pfx}-historico`);
                if (hist) {
                    hist.innerHTML = meus.length
                        ? meus.slice(0, 10).map(j => `<div style="padding:6px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;"><span><strong>${j.status.toUpperCase()}</strong> · ${j.etapa_atual}</span><span class="muted">${j.questoes_importadas} importadas</span></div>`).join("")
                        : "Nenhuma execução registrada.";
                }
            }
        } catch {}
    }

    function iniciar() {
        montarComponente($("view-tools"), "leiseca");
        montarComponente($("view-decorando-gestao"), "decorando");
        void atualizarJobsGlobal();
        if (!pollTimer) pollTimer = setInterval(atualizarJobsGlobal, 6000);
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", iniciar);
        } else {
            iniciar();
        }
    }

    function selecionar(origem, id) {
        const inst = instancias.find(i => i.origem === origem);
        if (inst) inst.selecionar(id);
    }

    return { iniciar, atualizarJobsGlobal, selecionar };
})();
