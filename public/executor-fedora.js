window.LeiSecaExecutorFedora = (() => {
    "use strict";
    const $ = id => document.getElementById(id);
    let pollTimer = null;
    let jobsCache = [];
    const instancias = [];

    const MODELOS_PADRAO = [
        { id: "gemini-4-neon-low", nome: "Rápido (Gemini 4 Neon · Low)" },
        { id: "gemini-4-neon-medium", nome: "Equilibrado (Gemini 4 Neon · Medium)" },
        { id: "gemini-4-neon-high", nome: "Profundo (Gemini 4 Neon · High)" },
        { id: "gemini-4-hydrogen-low", nome: "Econômico (Gemini 4 Hydrogen · Low)" },
        { id: "claude-sonnet-5-5-low", nome: "Auditoria padrão (Claude Sonnet 5.5 · Low)" },
        { id: "claude-sonnet-5-5-medium", nome: "Auditoria rigorosa (Claude Sonnet 5.5 · Medium)" }
    ];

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
        return MODELOS_PADRAO
            .map(m => `<option value="${m.id}"${m.id === padrao ? " selected" : ""}>${m.nome}</option>`)
            .join("");
    }

    function criarPainelFluxo({ origem, montarEm, obterContexto, mostrarEscopo, onIniciar }) {
        const boxId = `fluxo-geracao-${origem}`;
        if ($(boxId)) return null;

        let qtdSelecionada = 50;
        const pfx = `fg-${origem}`;

        const box = document.createElement("section");
        box.id = boxId;
        box.className = "panel";
        box.style.cssText = "padding:18px;margin:14px 0;border-left:3px solid var(--blue);";
        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
                <div>
                    <div class="muted" style="font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;font-weight:700;">Processamento de questões</div>
                    <strong id="${pfx}-contexto-titulo" style="font-size:15px;">Selecione uma legislação acima para começar</strong>
                    <div id="${pfx}-contexto-sub" class="muted" style="font-size:12.5px;margin-top:2px;"></div>
                </div>
                <span id="${pfx}-status" style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:var(--soft);">Verificando servidor…</span>
            </div>

            <div id="${pfx}-corpo">
                <div class="filters" style="margin-bottom:12px;">
                    ${mostrarEscopo ? `
                    <label>O que deseja processar?
                        <select id="${pfx}-escopo">
                            <option value="nao_processados">Dispositivos pendentes desta legislação</option>
                            <option value="selecionados">Artigos específicos desta legislação</option>
                            <option value="pendencias">Reprocessar pendências desta legislação</option>
                        </select>
                    </label>` : ""}
                    <label>Quantidade de itens
                        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;" id="${pfx}-qtd-pills">
                            <button type="button" data-qtd="25" style="padding:5px 10px;font-size:12px;">25</button>
                            <button type="button" data-qtd="50" class="btn-primary" style="padding:5px 10px;font-size:12px;">50</button>
                            <button type="button" data-qtd="100" style="padding:5px 10px;font-size:12px;">100</button>
                            <button type="button" data-qtd="0" style="padding:5px 10px;font-size:12px;">Todos</button>
                            <input id="${pfx}-qtd-custom" type="number" min="1" max="5000" placeholder="Outra" style="width:78px;padding:4px 8px;font-size:12px;">
                        </div>
                    </label>
                </div>

                <div id="${pfx}-aviso-artigos" class="muted" style="font-size:12.5px;margin:-4px 0 12px;padding:8px 10px;background:var(--soft);border-radius:8px;" hidden>
                    Marque os artigos desejados na lista abaixo desta legislação antes de iniciar.
                </div>

                <details style="margin-bottom:12px;">
                    <summary style="cursor:pointer;font-size:12.5px;color:var(--muted);">Configurações avançadas (modelos de IA e importação)</summary>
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
                        <span>Importar automaticamente cada lote aprovado para estudo imediato</span>
                    </label>
                </details>

                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding-top:10px;border-top:1px solid var(--border);">
                    <div id="${pfx}-resumo-op" class="muted" style="font-size:13px;">Selecione uma legislação para ver o resumo da operação.</div>
                    <button type="button" id="${pfx}-btn-iniciar" class="btn-primary" disabled>▶ Iniciar geração automática</button>
                </div>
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
                    <summary style="cursor:pointer;font-size:12px;color:var(--muted);">Ver histórico de atividades e logs</summary>
                    <pre id="${pfx}-logs" style="max-height:180px;overflow:auto;font-size:11.5px;background:var(--soft);padding:8px;border-radius:8px;margin-top:6px;white-space:pre-wrap;"></pre>
                </details>
            </div>

            <div id="${pfx}-relatorio" style="margin-top:14px;padding:14px;border:1px solid var(--border);border-radius:10px;background:var(--soft);" hidden>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <strong id="${pfx}-rel-titulo" style="font-size:14px;">Relatório da operação</strong>
                    <button type="button" id="${pfx}-rel-dispensar" class="btn-ghost" style="padding:3px 8px;font-size:12px;">Dispensar ✕</button>
                </div>
                <div id="${pfx}-rel-metricas" style="font-size:13px;margin-bottom:8px;"></div>
                <div id="${pfx}-rel-atividades" class="muted" style="font-size:12px;margin-bottom:10px;white-space:pre-line;"></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="button" id="${pfx}-rel-estudar" class="btn-primary" style="padding:6px 12px;font-size:12.5px;">▶ Estudar questões disponíveis</button>
                </div>
            </div>

            <details style="margin-top:10px;">
                <summary style="cursor:pointer;font-size:12.5px;color:var(--muted);">Histórico de execuções (${origem === "decorando" ? "Decorando" : "Lei Seca"})</summary>
                <div id="${pfx}-lista" class="muted" style="font-size:12.5px;margin-top:6px;">Nenhuma execução registrada.</div>
            </details>
        `;

        montarEm(box);

        // Sincroniza modelos salvos globalmente
        try {
            const mg = localStorage.getItem("fedora-modelo-geracao");
            const ma = localStorage.getItem("fedora-modelo-auditoria");
            if (mg && $(`${pfx}-mod-ger`)) $(`${pfx}-mod-ger`).value = mg;
            if (ma && $(`${pfx}-mod-aud`)) $(`${pfx}-mod-aud`).value = ma;
        } catch {}

        $(`${pfx}-mod-ger`)?.addEventListener("change", e => {
            try { localStorage.setItem("fedora-modelo-geracao", e.target.value); } catch {}
            instancias.forEach(i => { const el = $(`${i.pfx}-mod-ger`); if (el && el !== e.target) el.value = e.target.value; });
        });
        $(`${pfx}-mod-aud`)?.addEventListener("change", e => {
            try { localStorage.setItem("fedora-modelo-auditoria", e.target.value); } catch {}
            instancias.forEach(i => { const el = $(`${i.pfx}-mod-aud`); if (el && el !== e.target) el.value = e.target.value; });
        });

        const atualizarResumo = () => {
            const ctx = obterContexto();
            const tituloEl = $(`${pfx}-contexto-titulo`);
            const subEl = $(`${pfx}-contexto-sub`);
            const resumoEl = $(`${pfx}-resumo-op`);
            const btn = $(`${pfx}-btn-iniciar`);
            const escopoVal = $(`${pfx}-escopo`)?.value || "nao_processados";
            const avisoArt = $(`${pfx}-aviso-artigos`);

            if (avisoArt) avisoArt.hidden = escopoVal !== "selecionados";

            if (!ctx || !ctx.valido) {
                box.hidden = true;
                if (btn) btn.disabled = true;
                return;
            }
            box.hidden = false;

            if (tituloEl) tituloEl.textContent = `Legislação selecionada: ${ctx.nome}`;
            if (subEl) subEl.textContent = ctx.resumoConteudo || "";
            const qtdTxt = qtdSelecionada === 0 ? "todos os itens disponíveis" : `até ${qtdSelecionada} itens`;
            const escopoTxt = !mostrarEscopo
                ? "questões selecionadas"
                : (escopoVal === "selecionados" ? "artigos marcados" : escopoVal === "pendencias" ? "pendências" : "dispositivos pendentes");
            if (resumoEl) {
                resumoEl.textContent = `Resumo: processar ${qtdTxt} (${escopoTxt}) de "${ctx.nome}" em modo automático.`;
            }
            if (btn) btn.disabled = false;
        };

        $(`${pfx}-escopo`)?.addEventListener("change", atualizarResumo);
        box.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(btn => {
            btn.addEventListener("click", () => {
                qtdSelecionada = Number(btn.dataset.qtd);
                if ($(`${pfx}-qtd-custom`)) $(`${pfx}-qtd-custom`).value = "";
                box.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(b => b.classList.remove("btn-primary"));
                btn.classList.add("btn-primary");
                atualizarResumo();
            });
        });
        $(`${pfx}-qtd-custom`)?.addEventListener("input", ev => {
            const v = Number(ev.target.value);
            if (v > 0) {
                qtdSelecionada = v;
                box.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(b => b.classList.remove("btn-primary"));
                atualizarResumo();
            }
        });

        $(`${pfx}-btn-iniciar`)?.addEventListener("click", async () => {
            const btn = $(`${pfx}-btn-iniciar`);
            if (btn) btn.disabled = true;
            try {
                await onIniciar({
                    escopo: $(`${pfx}-escopo`)?.value || "nao_processados",
                    quantidade: qtdSelecionada,
                    modeloGeracao: $(`${pfx}-mod-ger`)?.value || "gemini-4-neon-low",
                    modeloAuditoria: $(`${pfx}-mod-aud`)?.value || "claude-sonnet-5-5-low",
                    autoImportar: Boolean($(`${pfx}-auto-import`)?.checked)
                });
                await atualizarEstado();
            } catch (err) {
                alert(err.message);
            } finally {
                atualizarResumo();
            }
        });

        const acaoJob = async (acao) => {
            const ativo = jobsDaOrigem(origem).find(j => ["pendente", "executando", "pausado"].includes(j.status));
            if (!ativo) return;
            try {
                await api(`/gerador/jobs/${ativo.id}/${acao}`, { method: "POST" });
                await atualizarEstado();
            } catch (err) {
                alert("Falha ao " + acao + ": " + err.message);
            }
        };
        $(`${pfx}-btn-pausar`)?.addEventListener("click", () => acaoJob("pausar"));
        $(`${pfx}-btn-retomar`)?.addEventListener("click", () => acaoJob("retomar"));
        $(`${pfx}-btn-cancelar`)?.addEventListener("click", () => acaoJob("cancelar"));

        const dispKey = `lei-seca-rel-dispensado-${origem}`;
        $(`${pfx}-rel-dispensar`)?.addEventListener("click", () => {
            const ultimo = jobsDaOrigem(origem).find(j => ["concluido", "erro", "cancelado"].includes(j.status));
            if (ultimo) {
                try { localStorage.setItem(dispKey, ultimo.id); } catch {}
            }
            if ($(`${pfx}-relatorio`)) $(`${pfx}-relatorio`).hidden = true;
        });
        $(`${pfx}-rel-estudar`)?.addEventListener("click", () => {
            if (typeof showView === "function") {
                showView(origem === "decorando" ? "decorando" : "study");
            } else {
                $(origem === "decorando" ? "nav-decorando" : "nav-study")?.click();
            }
        });

        const inst = { origem, pfx, dispKey, atualizarResumo };
        instancias.push(inst);
        atualizarResumo();
        return inst;
    }

    function jobsDaOrigem(origem) {
        return jobsCache.filter(j => origem === "decorando" ? j.escopo === "decorando" : j.escopo !== "decorando");
    }

    async function atualizarEstado() {
        try {
            const [stExec, stJobs] = await Promise.all([
                api("/gerador/executor/status").catch(() => ({ online: false })),
                api("/gerador/jobs?limite=20").catch(() => ({ jobs: [] }))
            ]);

            jobsCache = Array.isArray(stJobs.jobs) ? stJobs.jobs : [];

            for (const inst of instancias) {
                inst.atualizarResumo();
                const { origem, pfx } = inst;
                const pill = $(`${pfx}-status`);
                if (pill) {
                    if (stExec.online) {
                        pill.textContent = "● Processamento automático disponível";
                        pill.style.color = "var(--green)";
                    } else {
                        pill.textContent = "○ Servidor de geração offline";
                        pill.style.color = "var(--muted)";
                    }
                }

                const meusJobs = jobsDaOrigem(origem);
                const ativo = meusJobs.find(j => ["pendente", "executando", "pausado"].includes(j.status));
                const boxAtivo = $(`${pfx}-ativo`);
                if (boxAtivo) {
                    if (ativo) {
                        boxAtivo.hidden = false;
                        const pct = ativo.dispositivos_total > 0
                            ? Math.round((ativo.dispositivos_processados / ativo.dispositivos_total) * 100)
                            : (ativo.status === "executando" ? 10 : 0);
                        if ($(`${pfx}-etapa`)) $(`${pfx}-etapa`).textContent = `${ativo.etapa_atual}`;
                        if ($(`${pfx}-bar`)) $(`${pfx}-bar`).style.width = pct + "%";
                        if ($(`${pfx}-metricas`)) {
                            $(`${pfx}-metricas`).textContent =
                                `Processados: ${ativo.dispositivos_processados}/${ativo.dispositivos_total || "?"} · ` +
                                `Geradas: ${ativo.questoes_geradas} · Aprovadas: ${ativo.questoes_aprovadas} · ` +
                                `Importadas: ${ativo.questoes_importadas}`;
                        }
                        if ($(`${pfx}-logs`)) {
                            $(`${pfx}-logs`).textContent = (ativo.logs || [])
                                .map(l => `[${new Date(l.ts).toLocaleTimeString("pt-BR")}] ${l.msg}`)
                                .join("\n");
                        }
                        if ($(`${pfx}-btn-pausar`)) $(`${pfx}-btn-pausar`).hidden = ativo.status === "pausado";
                        if ($(`${pfx}-btn-retomar`)) $(`${pfx}-btn-retomar`).hidden = ativo.status !== "pausado";
                    } else {
                        boxAtivo.hidden = true;
                    }
                }

                // Relatório final persistente (nunca desaparece sozinho ao terminar)
                const boxRel = $(`${pfx}-relatorio`);
                if (boxRel && !ativo) {
                    const ultimo = meusJobs.find(j => ["concluido", "erro", "cancelado"].includes(j.status));
                    let dispensadoId = "";
                    try { dispensadoId = localStorage.getItem(inst.dispKey) || ""; } catch {}
                    if (ultimo && ultimo.id !== dispensadoId) {
                        boxRel.hidden = false;
                        const tituloStatus = ultimo.status === "erro"
                            ? "Falha na geração"
                            : ultimo.status === "cancelado"
                                ? "Geração cancelada"
                                : (ultimo.questoes_reprovadas > 0 ? "Geração concluída com pendências" : "Geração concluída");
                        if ($(`${pfx}-rel-titulo`)) $(`${pfx}-rel-titulo`).textContent = `${tituloStatus} — ${ultimo.etapa_atual}`;
                        if ($(`${pfx}-rel-metricas`)) {
                            $(`${pfx}-rel-metricas`).innerHTML =
                                `Processados: <strong>${ultimo.dispositivos_processados}</strong> · ` +
                                `Geradas: <strong>${ultimo.questoes_geradas}</strong> · ` +
                                `Aprovadas: <strong>${ultimo.questoes_aprovadas}</strong> · ` +
                                `Importadas: <strong>${ultimo.questoes_importadas}</strong>` +
                                (ultimo.erro ? `<div style="color:var(--red);margin-top:4px;">Causa: ${ultimo.erro}</div>` : "");
                        }
                        if ($(`${pfx}-rel-atividades`)) {
                            $(`${pfx}-rel-atividades`).textContent = (ultimo.logs || [])
                                .slice(-6)
                                .map(l => `• ${l.msg}`)
                                .join("\n");
                        }
                    } else {
                        boxRel.hidden = true;
                    }
                } else if (boxRel && ativo) {
                    boxRel.hidden = true;
                }

                const lista = $(`${pfx}-lista`);
                if (lista) {
                    if (!meusJobs.length) {
                        lista.textContent = "Nenhuma execução registrada.";
                    } else {
                        lista.innerHTML = meusJobs.slice(0, 10).map(j => `
                            <div style="padding:6px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <span><strong>${j.status.toUpperCase()}</strong> · ${j.etapa_atual}</span>
                                <span class="muted">${j.dispositivos_processados}/${j.dispositivos_total || j.quantidade_dispositivos || "Todos"} · ${j.questoes_importadas} importadas</span>
                            </div>
                        `).join("");
                    }
                }
            }
        } catch {}
    }

    function iniciar() {
        // 1. Lei Seca: posicionado APÓS a seleção de legislação (#ger-fonte-select)
        const instLS = criarPainelFluxo({
            origem: "leiseca",
            mostrarEscopo: true,
            montarEm: (box) => {
                const selFonte = $("ger-fonte-select") || $("ger-fonte");
                const blocoFonte = selFonte?.closest("section, .panel, div");
                if (blocoFonte?.parentElement) {
                    blocoFonte.insertAdjacentElement("afterend", box);
                } else {
                    ($("gerador-panel") || $("view-tools"))?.append(box);
                }
            },
            obterContexto: () => {
                const sel = $("ger-fonte-select") || $("ger-fonte");
                const val = sel?.value || "";
                const nome = sel?.selectedOptions?.[0]?.textContent?.trim() || "";
                return {
                    valido: Boolean(val),
                    nome,
                    dica: "Selecione ou cadastre uma legislação acima para liberar a geração.",
                    resumoConteudo: "Pronto para processar os dispositivos desta legislação."
                };
            },
            onIniciar: async (cfg) => {
                const sel = $("ger-fonte-select") || $("ger-fonte");
                const fonteId = sel?.value || "";
                if (!fonteId) throw new Error("Selecione uma legislação primeiro.");
                await api("/gerador/jobs", {
                    method: "POST",
                    body: {
                        fonte_id: fonteId,
                        escopo: cfg.escopo,
                        quantidade_dispositivos: cfg.quantidade,
                        modelo_geracao: cfg.modeloGeracao,
                        modelo_auditoria: cfg.modeloAuditoria,
                        auto_importar: cfg.autoImportar
                    }
                });
            }
        });

        // 2. Decorando: posicionado APÓS a seleção de legislação/inventário (#dls-analise)
        const instDec = criarPainelFluxo({
            origem: "decorando",
            mostrarEscopo: false,
            montarEm: (box) => {
                const analise = $("dls-analise");
                if (analise) {
                    analise.append(box);
                } else {
                    $("view-decorando-gestao")?.append(box);
                }
            },
            obterContexto: () => {
                const sel = $("dls-lei");
                const leiId = sel?.value || "";
                const nome = sel?.selectedOptions?.[0]?.textContent?.replace(/\s*\(\d+\)\s*$/, "").trim() || "";
                const selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                return {
                    valido: Boolean(leiId && selecionadas.length > 0),
                    nome,
                    dica: !leiId
                        ? "Selecione uma legislação no catálogo acima e carregue o inventário."
                        : "Carregue o inventário e selecione ao menos um grupo com questões novas.",
                    resumoConteudo: `${selecionadas.length} questão(ões) nova(s) selecionada(s) para processamento.`
                };
            },
            onIniciar: async (cfg) => {
                const sel = $("dls-lei");
                const leiId = sel?.value;
                const leiNome = sel?.selectedOptions?.[0]?.textContent?.replace(/\s*\(\d+\)\s*$/, "").trim() || "Decorando";
                const slug = leiNome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 85) || "decorando";
                const selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                if (!leiId || !selecionadas.length) {
                    throw new Error("Carregue o inventário e selecione ao menos um grupo com questões novas.");
                }
                const alvo = cfg.quantidade > 0 ? selecionadas.slice(0, cfg.quantidade) : selecionadas;
                await api("/gerador/jobs", {
                    method: "POST",
                    body: {
                        fonte_id: slug,
                        escopo: "decorando",
                        quantidade_dispositivos: alvo.length,
                        lei_decorando: { id: leiId, slug, nome: leiNome },
                        questoes_decorando: alvo,
                        modelo_geracao: cfg.modeloGeracao,
                        modelo_auditoria: cfg.modeloAuditoria,
                        auto_importar: cfg.autoImportar
                    }
                });
            }
        });

        // Injeta "+ Adicionar legislação" como última opção de #ger-fonte-select e abre o modal
        const selFonte = $("ger-fonte-select");
        const modalLS = $("modal-add-legislacao-ls");
        const garantirOpcaoAdd = () => {
            if (!selFonte) return;
            if (!selFonte.querySelector('option[value="__ADD_LEGISLACAO__"]')) {
                selFonte.add(new Option("+ Adicionar legislação", "__ADD_LEGISLACAO__"));
            }
        };
        if (selFonte) {
            garantirOpcaoAdd();
            new MutationObserver(garantirOpcaoAdd).observe(selFonte, { childList: true });
            selFonte.addEventListener("change", () => {
                if (selFonte.value === "__ADD_LEGISLACAO__") {
                    selFonte.value = "";
                    if (modalLS && typeof modalLS.showModal === "function") {
                        modalLS.showModal();
                        $("ger-url-extracao")?.focus();
                    }
                }
                instLS?.atualizarResumo();
            });
        }
        $("modal-add-ls-fechar")?.addEventListener("click", () => modalLS?.close());
        $("ger-btn-cadastrar-fonte")?.addEventListener("click", () => {
            setTimeout(() => modalLS?.close(), 800);
        });

        $("ger-fonte")?.addEventListener("change", () => instLS?.atualizarResumo());
        $("dls-lei")?.addEventListener("change", () => instDec?.atualizarResumo());
        $("dls-analise")?.addEventListener("change", () => setTimeout(() => instDec?.atualizarResumo(), 60));

        void atualizarEstado();
        if (!pollTimer) {
            pollTimer = setInterval(atualizarEstado, 6000);
        }
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", iniciar);
        } else {
            iniciar();
        }
    }

    return { iniciar, atualizarEstado };
})();
