window.LeiSecaExecutorFedora = (() => {
    "use strict";
    const $ = id => document.getElementById(id);
    let pollTimer = null;
    let jobsCache = [];
    const instancias = [];

    const MODELOS_PADRAO = [
        { id: "gemini-4-neon-low", nome: "Gemini 4 Neon (Low)" },
        { id: "gemini-4-neon-medium", nome: "Gemini 4 Neon (Medium)" },
        { id: "gemini-4-neon-high", nome: "Gemini 4 Neon (High)" },
        { id: "gemini-4-hydrogen-low", nome: "Gemini 4 Hydrogen (Low)" },
        { id: "claude-sonnet-5-5-low", nome: "Claude Sonnet 5.5 (Low)" },
        { id: "claude-sonnet-5-5-medium", nome: "Claude Sonnet 5.5 (Medium)" }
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

    function criarPainelCompartilhado({ origem, hostId, titulo, subtitulo, mostrarEscopo, onIniciar }) {
        const host = $(hostId);
        const boxId = `fedora-panel-${origem}`;
        if (!host || $(boxId)) return null;

        let qtdSelecionada = 50;
        const pfx = `fed-${origem}`;

        const box = document.createElement("section");
        box.id = boxId;
        box.className = "panel";
        box.style.cssText = "padding:16px;margin:0 0 14px;border-left:3px solid var(--blue);";
        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
                <div>
                    <strong style="font-size:15px;">${titulo}</strong>
                    <div class="muted" style="font-size:12.5px;">${subtitulo}</div>
                </div>
                <span id="${pfx}-status" style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:var(--soft);">Verificando servidor…</span>
            </div>

            <div class="filters" style="margin-bottom:10px;">
                ${mostrarEscopo ? `
                <label>Escopo
                    <select id="${pfx}-escopo">
                        <option value="nao_processados">Dispositivos ainda não processados</option>
                        <option value="selecionados">Artigos selecionados</option>
                        <option value="pendencias">Reprocessar pendências</option>
                    </select>
                </label>` : ""}
                <label>Modelo de geração
                    <select id="${pfx}-mod-ger">${opcoesModelos("gemini-4-neon-low")}</select>
                </label>
                <label>Modelo de auditoria
                    <select id="${pfx}-mod-aud">${opcoesModelos("claude-sonnet-5-5-low")}</select>
                </label>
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

            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;margin:0;">
                    <input id="${pfx}-auto-import" type="checkbox" checked>
                    <span>Importar automaticamente lotes aprovados</span>
                </label>
                <button type="button" id="${pfx}-btn-iniciar" class="btn-primary">▶ Iniciar geração no Fedora</button>
            </div>

            <div id="${pfx}-ativo" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);" hidden>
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
                    <summary style="cursor:pointer;font-size:12px;">Console de logs do servidor</summary>
                    <pre id="${pfx}-logs" style="max-height:180px;overflow:auto;font-size:11.5px;background:var(--soft);padding:8px;border-radius:8px;margin-top:6px;white-space:pre-wrap;"></pre>
                </details>
            </div>

            <details style="margin-top:10px;">
                <summary style="cursor:pointer;font-size:12.5px;">Fila e histórico de execuções (${origem === "decorando" ? "Decorando" : "Lei Seca"})</summary>
                <div id="${pfx}-lista" class="muted" style="font-size:12.5px;margin-top:6px;">Nenhuma execução registrada.</div>
            </details>
        `;

        host.prepend(box);

        // Sincroniza modelos salvos globalmente (configuração centralizada)
        try {
            const mg = localStorage.getItem("fedora-modelo-geracao");
            const ma = localStorage.getItem("fedora-modelo-auditoria");
            if (mg && $(`${pfx}-mod-ger`)) $(`${pfx}-mod-ger`).value = mg;
            if (ma && $(`${pfx}-mod-aud`)) $(`${pfx}-mod-aud`).value = ma;
        } catch {}

        $(`${pfx}-mod-ger`)?.addEventListener("change", e => {
            try { localStorage.setItem("fedora-modelo-geracao", e.target.value); } catch {}
            instancias.forEach(inst => {
                const el = $(`${inst.pfx}-mod-ger`);
                if (el && el !== e.target) el.value = e.target.value;
            });
        });
        $(`${pfx}-mod-aud`)?.addEventListener("change", e => {
            try { localStorage.setItem("fedora-modelo-auditoria", e.target.value); } catch {}
            instancias.forEach(inst => {
                const el = $(`${inst.pfx}-mod-aud`);
                if (el && el !== e.target) el.value = e.target.value;
            });
        });

        box.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(btn => {
            btn.addEventListener("click", () => {
                qtdSelecionada = Number(btn.dataset.qtd);
                if ($(`${pfx}-qtd-custom`)) $(`${pfx}-qtd-custom`).value = "";
                box.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(b => b.classList.remove("btn-primary"));
                btn.classList.add("btn-primary");
            });
        });
        $(`${pfx}-qtd-custom`)?.addEventListener("input", ev => {
            const v = Number(ev.target.value);
            if (v > 0) {
                qtdSelecionada = v;
                box.querySelectorAll(`#${pfx}-qtd-pills button`).forEach(b => b.classList.remove("btn-primary"));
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
                if (btn) btn.disabled = false;
            }
        });

        const acaoJob = async (acao) => {
            const filtrados = jobsDaOrigem(origem);
            const ativo = filtrados.find(j => ["pendente", "executando", "pausado"].includes(j.status));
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

        const inst = { origem, pfx };
        instancias.push(inst);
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
                const { origem, pfx } = inst;
                const pill = $(`${pfx}-status`);
                if (pill) {
                    if (stExec.online) {
                        pill.textContent = `● Servidor online (${stExec.executor?.hostname || "Fedora"})`;
                        pill.style.color = "var(--green)";
                    } else {
                        pill.textContent = "○ Servidor offline";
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
                        if ($(`${pfx}-etapa`)) $(`${pfx}-etapa`).textContent = `[${ativo.status.toUpperCase()}] ${ativo.etapa_atual}`;
                        if ($(`${pfx}-bar`)) $(`${pfx}-bar`).style.width = pct + "%";
                        if ($(`${pfx}-metricas`)) {
                            $(`${pfx}-metricas`).textContent =
                                `Processados: ${ativo.dispositivos_processados}/${ativo.dispositivos_total || "?"} · ` +
                                `Geradas: ${ativo.questoes_geradas} · Aprovadas: ${ativo.questoes_aprovadas} · ` +
                                `Reprovadas: ${ativo.questoes_reprovadas} · Importadas: ${ativo.questoes_importadas}`;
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

                const lista = $(`${pfx}-lista`);
                if (lista) {
                    if (!meusJobs.length) {
                        lista.textContent = "Nenhuma execução registrada.";
                    } else {
                        lista.innerHTML = meusJobs.slice(0, 10).map(j => `
                            <div style="padding:6px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <span><strong>${j.status.toUpperCase()}</strong> · ${j.etapa_atual}</span>
                                <span class="muted">${j.dispositivos_processados}/${j.dispositivos_total || j.quantidade_dispositivos || "Todos"} · ${j.questoes_importadas} imp.</span>
                            </div>
                        `).join("");
                    }
                }
            }
        } catch {}
    }

    function iniciar() {
        // 1. Painel padronizado em Conteúdo Lei Seca
        criarPainelCompartilhado({
            origem: "leiseca",
            hostId: "view-tools",
            titulo: "Geração automática · Executor Fedora (Lei Seca)",
            subtitulo: "Processa dispositivos legais em lotes equilibrados via Antigravity CLI e grava em questoes.",
            mostrarEscopo: true,
            onIniciar: async (cfg) => {
                const fonteId = $("ger-fonte-select")?.value || $("ger-fonte")?.value || "";
                if (!fonteId) throw new Error("Selecione uma legislação cadastrada no Gerador primeiro.");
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

        // 2. Painel padronizado em Conteúdo Decorando
        criarPainelCompartilhado({
            origem: "decorando",
            hostId: "view-decorando-gestao",
            titulo: "Geração automática · Executor Fedora (Decorando)",
            subtitulo: "Responde, audita e importa questões do inventário do Decorando (sem limite de 20/dia) em decorando_questoes.",
            mostrarEscopo: false,
            onIniciar: async (cfg) => {
                const sel = $("dls-lei");
                const leiId = sel?.value;
                const leiNome = sel?.selectedOptions?.[0]?.textContent?.replace(/\s*\(\d+\)\s*$/, "") || "Decorando";
                const slug = leiNome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 85) || "decorando";
                const selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                if (!leiId || !selecionadas.length) {
                    throw new Error("Carregue o inventário de uma lei do Decorando e selecione ao menos um grupo com questões novas.");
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
