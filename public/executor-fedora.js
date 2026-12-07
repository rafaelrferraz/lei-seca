window.LeiSecaExecutorFedora = (() => {
    "use strict";
    const $ = id => document.getElementById(id);
    let pollTimer = null;
    let qtdSelecionada = 50;
    let jobsCache = [];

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

    function montarUI() {
        const host = $("view-tools") || $("gerador-panel");
        if (!host || $("fedora-auto-box")) return;

        const box = document.createElement("section");
        box.id = "fedora-auto-box";
        box.className = "panel";
        box.style.cssText = "padding:16px;margin:12px 0;border-left:3px solid var(--blue);";
        box.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
                <div>
                    <strong style="font-size:15px;">Geração automática · Executor Fedora (Antigravity CLI)</strong>
                    <div class="muted" style="font-size:12.5px;">Processamento contínuo no servidor local, independente do navegador.</div>
                </div>
                <span id="fedora-status-pill" style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:var(--soft);">Verificando servidor…</span>
            </div>

            <div class="filters" style="margin-bottom:10px;">
                <label>Escopo
                    <select id="fedora-escopo">
                        <option value="nao_processados">Dispositivos ainda não processados</option>
                        <option value="selecionados">Artigos selecionados</option>
                        <option value="pendencias">Reprocessar pendências</option>
                    </select>
                </label>
                <label>Modelo de geração
                    <select id="fedora-modelo-geracao">
                        <option value="gemini-4-neon-low">Gemini 4 Neon (Low)</option>
                        <option value="gemini-4-neon-medium">Gemini 4 Neon (Medium)</option>
                        <option value="gemini-4-hydrogen-low">Gemini 4 Hydrogen (Low)</option>
                        <option value="claude-sonnet-5-5-low">Claude Sonnet 5.5 (Low)</option>
                    </select>
                </label>
                <label>Modelo de auditoria
                    <select id="fedora-modelo-auditoria">
                        <option value="claude-sonnet-5-5-low">Claude Sonnet 5.5 (Low)</option>
                        <option value="claude-sonnet-5-5-medium">Claude Sonnet 5.5 (Medium)</option>
                        <option value="gemini-4-neon-low">Gemini 4 Neon (Low)</option>
                        <option value="gemini-4-neon-medium">Gemini 4 Neon (Medium)</option>
                    </select>
                </label>
                <label>Quantidade de dispositivos
                    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;" id="fedora-qtd-pills">
                        <button type="button" data-qtd="25" style="padding:5px 10px;font-size:12px;">25</button>
                        <button type="button" data-qtd="50" class="btn-primary" style="padding:5px 10px;font-size:12px;">50</button>
                        <button type="button" data-qtd="100" style="padding:5px 10px;font-size:12px;">100</button>
                        <button type="button" data-qtd="0" style="padding:5px 10px;font-size:12px;">Todos</button>
                        <input id="fedora-qtd-custom" type="number" min="1" max="5000" placeholder="Outra" style="width:78px;padding:4px 8px;font-size:12px;">
                    </div>
                </label>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;margin:0;">
                    <input id="fedora-auto-import" type="checkbox" checked>
                    <span>Importar automaticamente questões aprovadas por lote</span>
                </label>
                <button type="button" id="fedora-btn-iniciar" class="btn-primary">▶ Iniciar geração no Fedora</button>
            </div>

            <div id="fedora-job-ativo" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);" hidden>
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                    <strong id="fedora-job-etapa" style="font-size:13px;">—</strong>
                    <div style="display:flex;gap:6px;">
                        <button type="button" id="fedora-btn-pausar" style="padding:4px 10px;font-size:12px;">Pausar</button>
                        <button type="button" id="fedora-btn-retomar" style="padding:4px 10px;font-size:12px;" hidden>Retomar</button>
                        <button type="button" id="fedora-btn-cancelar" style="padding:4px 10px;font-size:12px;">Cancelar</button>
                    </div>
                </div>
                <div class="track" style="margin:8px 0;"><div id="fedora-job-bar" style="width:0%;height:100%;background:var(--blue);transition:width .25s;"></div></div>
                <div id="fedora-job-metricas" class="muted" style="font-size:12.5px;"></div>
                <details style="margin-top:8px;">
                    <summary style="cursor:pointer;font-size:12px;">Console de logs do servidor</summary>
                    <pre id="fedora-job-logs" style="max-height:180px;overflow:auto;font-size:11.5px;background:var(--soft);padding:8px;border-radius:8px;margin-top:6px;white-space:pre-wrap;"></pre>
                </details>
            </div>

            <details style="margin-top:10px;">
                <summary style="cursor:pointer;font-size:12.5px;">Fila e histórico de execuções no Fedora</summary>
                <div id="fedora-jobs-lista" class="muted" style="font-size:12.5px;margin-top:6px;">Nenhuma execução registrada.</div>
            </details>
        `;

        host.prepend(box);

        box.querySelectorAll("#fedora-qtd-pills button").forEach(btn => {
            btn.addEventListener("click", () => {
                qtdSelecionada = Number(btn.dataset.qtd);
                if ($("fedora-qtd-custom")) $("fedora-qtd-custom").value = "";
                box.querySelectorAll("#fedora-qtd-pills button").forEach(b => b.classList.remove("btn-primary"));
                btn.classList.add("btn-primary");
            });
        });

        $("fedora-qtd-custom")?.addEventListener("input", ev => {
            const v = Number(ev.target.value);
            if (v > 0) {
                qtdSelecionada = v;
                box.querySelectorAll("#fedora-qtd-pills button").forEach(b => b.classList.remove("btn-primary"));
            }
        });

        $("fedora-btn-iniciar")?.addEventListener("click", iniciarJob);
        $("fedora-btn-pausar")?.addEventListener("click", () => acaoJobAtivo("pausar"));
        $("fedora-btn-retomar")?.addEventListener("click", () => acaoJobAtivo("retomar"));
        $("fedora-btn-cancelar")?.addEventListener("click", () => acaoJobAtivo("cancelar"));

        try {
            const mg = localStorage.getItem("fedora-modelo-geracao");
            const ma = localStorage.getItem("fedora-modelo-auditoria");
            if (mg && $("fedora-modelo-geracao")) $("fedora-modelo-geracao").value = mg;
            if (ma && $("fedora-modelo-auditoria")) $("fedora-modelo-auditoria").value = ma;
        } catch {}
        $("fedora-modelo-geracao")?.addEventListener("change", e => {
            try { localStorage.setItem("fedora-modelo-geracao", e.target.value); } catch {}
        });
        $("fedora-modelo-auditoria")?.addEventListener("change", e => {
            try { localStorage.setItem("fedora-modelo-auditoria", e.target.value); } catch {}
        });

        // Monta painel idêntico e padronizado também em Conteúdo Decorando
        const hostDec = $("view-decorando-gestao");
        if (hostDec && !$("fedora-decorando-box")) {
            const boxDec = document.createElement("section");
            boxDec.id = "fedora-decorando-box";
            boxDec.className = "panel";
            boxDec.style.cssText = "padding:16px;margin:0 0 14px;border-left:3px solid var(--blue);";
            boxDec.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
                    <div>
                        <strong style="font-size:15px;">Geração automática · Executor Fedora (Decorando)</strong>
                        <div class="muted" style="font-size:12.5px;">Responde, audita e importa questões do inventário do Decorando sem limite de 20/dia.</div>
                    </div>
                    <span id="fedora-dec-status-pill" style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:var(--soft);">Verificando servidor…</span>
                </div>
                <div class="filters" style="margin-bottom:10px;">
                    <label>Modelo de geração
                        <select id="fedora-dec-modelo-geracao">
                            <option value="gemini-4-neon-low">Gemini 4 Neon (Low)</option>
                            <option value="gemini-4-neon-medium">Gemini 4 Neon (Medium)</option>
                            <option value="gemini-4-hydrogen-low">Gemini 4 Hydrogen (Low)</option>
                            <option value="claude-sonnet-5-5-low">Claude Sonnet 5.5 (Low)</option>
                        </select>
                    </label>
                    <label>Modelo de auditoria
                        <select id="fedora-dec-modelo-auditoria">
                            <option value="claude-sonnet-5-5-low">Claude Sonnet 5.5 (Low)</option>
                            <option value="claude-sonnet-5-5-medium">Claude Sonnet 5.5 (Medium)</option>
                            <option value="gemini-4-neon-low">Gemini 4 Neon (Low)</option>
                            <option value="gemini-4-neon-medium">Gemini 4 Neon (Medium)</option>
                        </select>
                    </label>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                    <span class="muted" style="font-size:12.5px;">Usa as questões selecionadas no inventário do Decorando (grava em <code>decorando_questoes</code>).</span>
                    <button type="button" id="fedora-dec-btn-iniciar" class="btn-primary">▶ Responder e auditar no Fedora</button>
                </div>
            `;
            hostDec.prepend(boxDec);

            try {
                const mg = localStorage.getItem("fedora-modelo-geracao");
                const ma = localStorage.getItem("fedora-modelo-auditoria");
                if (mg && $("fedora-dec-modelo-geracao")) $("fedora-dec-modelo-geracao").value = mg;
                if (ma && $("fedora-dec-modelo-auditoria")) $("fedora-dec-modelo-auditoria").value = ma;
            } catch {}

            $("fedora-dec-btn-iniciar")?.addEventListener("click", async () => {
                const sel = $("dls-lei");
                const leiId = sel?.value;
                const leiNome = sel?.selectedOptions?.[0]?.textContent?.replace(/\s*\(\d+\)\s*$/, "") || "Decorando";
                const slug = leiNome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 85) || "decorando";
                const selecionadas = window.LeiSecaDecorandoIntegracao?.questoesSelecionadas?.(true) || [];
                if (!leiId || !selecionadas.length) {
                    alert("Carregue o inventário de uma lei do Decorando e selecione ao menos um grupo com questões novas.");
                    return;
                }
                const btn = $("fedora-dec-btn-iniciar");
                if (btn) btn.disabled = true;
                try {
                    await api("/gerador/jobs", {
                        method: "POST",
                        body: {
                            fonte_id: slug,
                            escopo: "decorando",
                            quantidade_dispositivos: selecionadas.length,
                            lei_decorando: { id: leiId, slug, nome: leiNome },
                            questoes_decorando: selecionadas,
                            modelo_geracao: $("fedora-dec-modelo-geracao")?.value || "gemini-4-neon-low",
                            modelo_auditoria: $("fedora-dec-modelo-auditoria")?.value || "claude-sonnet-5-5-low",
                            auto_importar: true
                        }
                    });
                    alert(`Trabalho enfileirado no Fedora com ${selecionadas.length} questões do Decorando!`);
                    await atualizarEstado();
                } catch (err) {
                    alert("Erro ao enfileirar Decorando no Fedora: " + err.message);
                } finally {
                    if (btn) btn.disabled = false;
                }
            });
        }
    }

    async function iniciarJob() {
        const fonteId = $("ger-fonte-select")?.value || $("ger-fonte")?.value || "";
        if (!fonteId) {
            alert("Selecione uma legislação cadastrada no Gerador primeiro.");
            return;
        }
        const escopo = $("fedora-escopo")?.value || "nao_processados";
        const autoImportar = Boolean($("fedora-auto-import")?.checked);
        const btn = $("fedora-btn-iniciar");
        if (btn) btn.disabled = true;
        try {
            await api("/gerador/jobs", {
                method: "POST",
                body: {
                    fonte_id: fonteId,
                    escopo,
                    quantidade_dispositivos: qtdSelecionada,
                    modelo_geracao: $("fedora-modelo-geracao")?.value || "gemini-4-neon-low",
                    modelo_auditoria: $("fedora-modelo-auditoria")?.value || "claude-sonnet-5-5-low",
                    auto_importar: autoImportar
                }
            });
            await atualizarEstado();
        } catch (err) {
            alert("Erro ao enfileirar trabalho: " + err.message);
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function acaoJobAtivo(acao) {
        const ativo = jobsCache.find(j => ["pendente", "executando", "pausado"].includes(j.status));
        if (!ativo) return;
        try {
            await api(`/gerador/jobs/${ativo.id}/${acao}`, { method: "POST" });
            await atualizarEstado();
        } catch (err) {
            alert("Falha ao " + acao + ": " + err.message);
        }
    }

    async function atualizarEstado() {
        try {
            const [stExec, stJobs] = await Promise.all([
                api("/gerador/executor/status").catch(() => ({ online: false })),
                api("/gerador/jobs?limite=10").catch(() => ({ jobs: [] }))
            ]);

            for (const pill of [$("fedora-status-pill"), $("fedora-dec-status-pill")]) {
                if (!pill) continue;
                if (stExec.online) {
                    pill.textContent = `● Servidor online (${stExec.executor?.hostname || "Fedora"})`;
                    pill.style.color = "var(--green)";
                } else {
                    pill.textContent = "○ Servidor offline";
                    pill.style.color = "var(--muted)";
                }
            }

            jobsCache = Array.isArray(stJobs.jobs) ? stJobs.jobs : [];
            const ativo = jobsCache.find(j => ["pendente", "executando", "pausado"].includes(j.status));
            const boxAtivo = $("fedora-job-ativo");
            if (boxAtivo) {
                if (ativo) {
                    boxAtivo.hidden = false;
                    const pct = ativo.dispositivos_total > 0
                        ? Math.round((ativo.dispositivos_processados / ativo.dispositivos_total) * 100)
                        : (ativo.status === "executando" ? 10 : 0);
                    if ($("fedora-job-etapa")) $("fedora-job-etapa").textContent = `[${ativo.status.toUpperCase()}] ${ativo.etapa_atual}`;
                    if ($("fedora-job-bar")) $("fedora-job-bar").style.width = pct + "%";
                    if ($("fedora-job-metricas")) {
                        $("fedora-job-metricas").textContent =
                            `Dispositivos: ${ativo.dispositivos_processados}/${ativo.dispositivos_total || "?"} · ` +
                            `Geradas: ${ativo.questoes_geradas} · Aprovadas: ${ativo.questoes_aprovadas} · ` +
                            `Reprovadas: ${ativo.questoes_reprovadas} · Importadas: ${ativo.questoes_importadas}`;
                    }
                    if ($("fedora-job-logs")) {
                        $("fedora-job-logs").textContent = (ativo.logs || [])
                            .map(l => `[${new Date(l.ts).toLocaleTimeString("pt-BR")}] ${l.msg}`)
                            .join("\n");
                    }
                    if ($("fedora-btn-pausar")) $("fedora-btn-pausar").hidden = ativo.status === "pausado";
                    if ($("fedora-btn-retomar")) $("fedora-btn-retomar").hidden = ativo.status !== "pausado";
                } else {
                    boxAtivo.hidden = true;
                }
            }

            const lista = $("fedora-jobs-lista");
            if (lista) {
                if (!jobsCache.length) {
                    lista.textContent = "Nenhuma execução registrada.";
                } else {
                    lista.innerHTML = jobsCache.map(j => `
                        <div style="padding:6px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                            <span><strong>${j.status.toUpperCase()}</strong> · ${j.etapa_atual}</span>
                            <span class="muted">${j.dispositivos_processados}/${j.dispositivos_total || j.quantidade_dispositivos || "Todos"} disp · ${j.questoes_importadas} imp.</span>
                        </div>
                    `).join("");
                }
            }
        } catch {}
    }

    function iniciar() {
        montarUI();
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
