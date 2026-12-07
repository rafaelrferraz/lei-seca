window.LeiSecaDesempenho = (() => {
    "use strict";
    const $ = id => document.getElementById(id);
    const METAS_KEY = "lei-seca-metas-estudo-v1";
    let charts = {};
    let abaAtiva = "visao-geral";

    function lerMetas() {
        try {
            const m = JSON.parse(localStorage.getItem(METAS_KEY) || "null");
            return { diaria: Number(m?.diaria) || 20, semanal: Number(m?.semanal) || 120 };
        } catch {
            return { diaria: 20, semanal: 120 };
        }
    }

    function salvarMetas(diaria, semanal) {
        try {
            localStorage.setItem(METAS_KEY, JSON.stringify({
                diaria: Math.max(1, Number(diaria) || 20),
                semanal: Math.max(1, Number(semanal) || 120)
            }));
        } catch {}
    }

    function normalizarDispositivo(txt) {
        const s = String(txt || "").trim();
        const m = s.match(/Art\.?\s*(\d+[º°]?(?:-[A-Z])?)/i);
        return m ? `Art. ${m[1].replace(/[º°]/g, "").toUpperCase()}` : (s || "Sem dispositivo");
    }

    function corMapaCalor(pct, total) {
        if (!total) return { bg: "var(--soft)", fg: "var(--muted)", label: "Sem respostas" };
        if (pct >= 85) return { bg: "#15803d", fg: "#fff", label: "Domínio alto" };
        if (pct >= 70) return { bg: "#4ade80", fg: "#052e16", label: "Bom" };
        if (pct >= 50) return { bg: "#facc15", fg: "#422006", label: "Atenção" };
        return { bg: "#ef4444", fg: "#fff", label: "Crítico" };
    }

    function montarShell() {
        const view = $("view-performance");
        if (!view || $("perf-v2-root")) return;

        const root = document.createElement("div");
        root.id = "perf-v2-root";
        root.style.marginBottom = "18px";
        root.innerHTML = `
            <section class="panel" style="padding:14px 16px;margin-bottom:14px;">
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
                    <div style="display:flex;gap:6px;flex-wrap:wrap;" id="perf-v2-tabs">
                        <button type="button" data-tab="visao-geral" class="btn-primary" style="padding:6px 12px;font-size:13px;">Visão Geral</button>
                        <button type="button" data-tab="evolucao" style="padding:6px 12px;font-size:13px;">Evolução</button>
                        <button type="button" data-tab="diagnostico" style="padding:6px 12px;font-size:13px;">Diagnóstico de Conteúdo</button>
                        <button type="button" data-tab="revisoes" style="padding:6px 12px;font-size:13px;">Revisões</button>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                        <select id="perf-v2-origem" style="padding:6px 10px;font-size:12.5px;">
                            <option value="geral">Origem: Geral (Lei Seca + Decorando)</option>
                            <option value="leiseca">Origem: Lei Seca</option>
                            <option value="decorando">Origem: Decorando</option>
                        </select>
                        <select id="perf-v2-periodo" style="padding:6px 10px;font-size:12.5px;">
                            <option value="all">Todo o período</option>
                            <option value="1">Hoje</option>
                            <option value="7">Últimos 7 dias</option>
                            <option value="15">Últimos 15 dias</option>
                            <option value="30">Últimos 30 dias</option>
                            <option value="90">Últimos 90 dias</option>
                        </select>
                    </div>
                </div>
            </section>

            <div id="perf-tab-visao-geral">
                <section class="panel" style="padding:14px 16px;margin-bottom:14px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                        <div>
                            <strong>Metas de estudo</strong>
                            <div id="perf-metas-resumo" class="muted" style="font-size:12.5px;margin-top:2px;">Configure sua meta diária e semanal.</div>
                        </div>
                        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12.5px;">
                            <label style="margin:0;">Diária <input id="perf-meta-diaria" type="number" min="1" style="width:64px;padding:4px 6px;"></label>
                            <label style="margin:0;">Semanal <input id="perf-meta-semanal" type="number" min="1" style="width:72px;padding:4px 6px;"></label>
                            <button type="button" id="perf-meta-salvar" style="padding:5px 10px;font-size:12px;">Salvar</button>
                        </div>
                    </div>
                </section>
                <section class="panel" style="padding:14px 16px;margin-bottom:14px;">
                    <strong style="display:block;margin-bottom:8px;">Calendário de atividade (últimos 90 dias)</strong>
                    <div id="perf-heatmap-dias" style="display:flex;flex-wrap:wrap;gap:3px;"></div>
                    <div id="perf-heatmap-detalhe" class="muted" style="font-size:12px;margin-top:8px;">Clique em um dia para ver os detalhes.</div>
                </section>
            </div>

            <div id="perf-tab-evolucao" hidden>
                <section class="panel" style="padding:16px;margin-bottom:14px;">
                    <strong style="display:block;margin-bottom:10px;">Evolução de resoluções e aproveitamento</strong>
                    <canvas id="perf-chart-evolucao" height="110"></canvas>
                </section>
            </div>

            <div id="perf-tab-diagnostico" hidden>
                <section class="panel" style="padding:16px;margin-bottom:14px;">
                    <strong style="display:block;margin-bottom:8px;">Mapa de calor consolidado por artigo (Lei Seca + Decorando)</strong>
                    <div id="perf-mapa-artigos" style="display:flex;flex-wrap:wrap;gap:6px;"></div>
                    <div id="perf-artigo-detalhe" class="muted" style="font-size:12.5px;margin-top:10px;"></div>
                </section>
            </div>

            <div id="perf-tab-revisoes" hidden>
                <section class="panel" style="padding:16px;margin-bottom:14px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
                        <strong>Inteligência de revisão (prioridades determinísticas)</strong>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" id="perf-rev-erros" class="btn-primary" style="padding:6px 12px;font-size:12.5px;">▶ Revisar erros</button>
                            <button type="button" id="perf-rev-pendentes" style="padding:6px 12px;font-size:12.5px;">▶ Não respondidas</button>
                            <button type="button" id="perf-rev-favoritos" style="padding:6px 12px;font-size:12.5px;">▶ Favoritos</button>
                        </div>
                    </div>
                    <div id="perf-ranking-revisao" class="muted" style="font-size:13px;">Calculando prioridades...</div>
                </section>
            </div>
        `;

        view.prepend(root);

        root.querySelectorAll("#perf-v2-tabs button").forEach(btn => {
            btn.addEventListener("click", () => {
                abaAtiva = btn.dataset.tab;
                root.querySelectorAll("#perf-v2-tabs button").forEach(b => b.classList.toggle("btn-primary", b === btn));
                ["visao-geral", "evolucao", "diagnostico", "revisoes"].forEach(t => {
                    const el = $("perf-tab-" + t);
                    if (el) el.hidden = t !== abaAtiva;
                });
                atualizar();
            });
        });

        const metas = lerMetas();
        if ($("perf-meta-diaria")) $("perf-meta-diaria").value = metas.diaria;
        if ($("perf-meta-semanal")) $("perf-meta-semanal").value = metas.semanal;
        $("perf-meta-salvar")?.addEventListener("click", () => {
            salvarMetas($("perf-meta-diaria")?.value, $("perf-meta-semanal")?.value);
            atualizar();
        });
        $("perf-v2-origem")?.addEventListener("change", atualizar);
        $("perf-v2-periodo")?.addEventListener("change", atualizar);

        $("perf-rev-erros")?.addEventListener("click", () => abrirRevisao("errors"));
        $("perf-rev-pendentes")?.addEventListener("click", () => abrirRevisao("pending"));
        $("perf-rev-favoritos")?.addEventListener("click", () => abrirRevisao("favorites"));
    }

    function abrirRevisao(modo) {
        if (typeof showView === "function") showView("study");
        else $("nav-study")?.click();
        setTimeout(() => {
            if ($("mode")) {
                $("mode").value = modo;
                $("mode").dispatchEvent(new Event("change"));
            }
        }, 120);
    }

    function coletarRegistrosLocais() {
        let prog = {};
        try { prog = JSON.parse(localStorage.getItem("lei_seca_progress_v1") || localStorage.getItem("progress") || "{}"); } catch {}
        const origem = $("perf-v2-origem")?.value || "geral";
        const diasFiltro = $("perf-v2-periodo")?.value || "all";
        const corte = diasFiltro === "all" ? 0 : Date.now() - Number(diasFiltro) * 86400000;

        const itens = [];
        for (const [chave, reg] of Object.entries(prog || {})) {
            if (!reg || typeof reg !== "object") continue;
            const ehDec = chave.startsWith("decorando-");
            if (origem === "leiseca" && ehDec) continue;
            if (origem === "decorando" && !ehDec) continue;
            const ts = Number(reg.updatedAt || reg.ts || 0);
            if (corte && ts && ts < corte) continue;
            itens.push({
                chave,
                ehDec,
                acertos: Number(reg.correct || reg.acertos || (reg.ok === true ? 1 : 0)),
                erros: Number(reg.errors || reg.erros || (reg.ok === false ? 1 : 0)),
                dispositivo: normalizarDispositivo(reg.dispositivo || reg.device || ""),
                ts
            });
        }
        return itens;
    }

    function atualizar() {
        montarShell();
        const itens = coletarRegistrosLocais();
        const metas = lerMetas();

        // Metas
        const hojeISO = new Date().toISOString().slice(0, 10);
        const semCorte = Date.now() - 7 * 86400000;
        let hojeQtd = 0, semQtd = 0;
        const porDia = new Map();
        const porArtigo = new Map();

        for (const it of itens) {
            const tot = it.acertos + it.erros;
            if (it.ts) {
                const dia = new Date(it.ts).toISOString().slice(0, 10);
                const d = porDia.get(dia) || { acertos: 0, erros: 0 };
                d.acertos += it.acertos;
                d.erros += it.erros;
                porDia.set(dia, d);
                if (dia === hojeISO) hojeQtd += tot;
                if (it.ts >= semCorte) semQtd += tot;
            }
            const a = porArtigo.get(it.dispositivo) || { acertos: 0, erros: 0, origens: new Set() };
            a.acertos += it.acertos;
            a.erros += it.erros;
            a.origens.add(it.ehDec ? "Decorando" : "Lei Seca");
            porArtigo.set(it.dispositivo, a);
        }

        if ($("perf-metas-resumo")) {
            $("perf-metas-resumo").textContent =
                `Hoje: ${hojeQtd}/${metas.diaria} (${Math.min(100, Math.round(100 * hojeQtd / metas.diaria))}%) · ` +
                `Últimos 7 dias: ${semQtd}/${metas.semanal} (${Math.min(100, Math.round(100 * semQtd / metas.semanal))}%)`;
        }

        // Calendário 90 dias
        const cal = $("perf-heatmap-dias");
        if (cal) {
            cal.replaceChildren();
            for (let i = 89; i >= 0; i--) {
                const dt = new Date(Date.now() - i * 86400000);
                const iso = dt.toISOString().slice(0, 10);
                const d = porDia.get(iso) || { acertos: 0, erros: 0 };
                const tot = d.acertos + d.erros;
                const cell = document.createElement("button");
                cell.type = "button";
                cell.title = `${iso}: ${tot} questões`;
                const bg = tot === 0 ? "var(--soft)" : tot < 5 ? "#bbf7d0" : tot < 15 ? "#4ade80" : "#15803d";
                cell.style.cssText = `width:13px;height:13px;padding:0;border-radius:3px;border:1px solid var(--border);background:${bg};`;
                cell.onclick = () => {
                    const pct = tot ? Math.round((100 * d.acertos) / tot) : 0;
                    if ($("perf-heatmap-detalhe")) {
                        $("perf-heatmap-detalhe").textContent = `${iso}: ${tot} questões · ${d.acertos} acertos · ${d.erros} erros (${pct}%)`;
                    }
                };
                cal.append(cell);
            }
        }

        // Mapa de calor por artigo
        const mapaEl = $("perf-mapa-artigos");
        if (mapaEl) {
            mapaEl.replaceChildren();
            const listaArt = [...porArtigo.entries()].filter(([k]) => k !== "Sem dispositivo").slice(0, 80);
            if (!listaArt.length) {
                mapaEl.innerHTML = `<span class="muted">Responda questões para gerar o mapa de calor por artigo.</span>`;
            } else {
                for (const [art, d] of listaArt) {
                    const tot = d.acertos + d.erros;
                    const pct = tot ? Math.round((100 * d.acertos) / tot) : 0;
                    const cor = corMapaCalor(pct, tot);
                    const b = document.createElement("button");
                    b.type = "button";
                    b.textContent = `${art} (${pct}%)`;
                    b.style.cssText = `padding:5px 9px;font-size:12px;border-radius:7px;border:0;background:${cor.bg};color:${cor.fg};font-weight:600;`;
                    b.onclick = () => {
                        if ($("perf-artigo-detalhe")) {
                            $("perf-artigo-detalhe").textContent =
                                `${art} [${[...d.origens].join(" + ")}]: ${tot} tentativas · ${d.acertos} acertos · ${d.erros} erros (${pct}% — ${cor.label})`;
                        }
                    };
                    mapaEl.append(b);
                }
            }
        }

        // Ranking determinístico de revisão
        const rankEl = $("perf-ranking-revisao");
        if (rankEl) {
            const prioridades = [...porArtigo.entries()]
                .map(([art, d]) => {
                    const tot = d.acertos + d.erros;
                    const pct = tot ? (100 * d.acertos) / tot : 0;
                    const score = (100 - pct) + d.erros * 8;
                    return { art, tot, pct: Math.round(pct), erros: d.erros, score };
                })
                .filter(x => x.tot > 0 && x.pct < 80)
                .sort((a, b) => b.score - a.score)
                .slice(0, 10);

            if (!prioridades.length) {
                rankEl.textContent = "Sem pontos críticos detectados neste recorte.";
            } else {
                rankEl.innerHTML = prioridades.map(p => `
                    <div style="padding:8px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;">
                        <span><strong>${p.art}</strong> · ${p.pct}% (${p.erros} erro(s) em ${p.tot})</span>
                        <span class="muted">Prioridade alta por baixo aproveitamento</span>
                    </div>
                `).join("");
            }
        }

        // Gráfico Chart.js (se carregado e na aba Evolução)
        if (abaAtiva === "evolucao" && typeof window.Chart === "function" && $("perf-chart-evolucao")) {
            const diasOrd = [...porDia.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-30);
            const labels = diasOrd.map(([d]) => d.slice(5));
            const acertosData = diasOrd.map(([, v]) => v.acertos);
            const errosData = diasOrd.map(([, v]) => v.erros);
            if (charts.evolucao) charts.evolucao.destroy();
            charts.evolucao = new window.Chart($("perf-chart-evolucao"), {
                type: "bar",
                data: {
                    labels,
                    datasets: [
                        { label: "Acertos", data: acertosData, backgroundColor: "#16a34a" },
                        { label: "Erros", data: errosData, backgroundColor: "#dc2626" }
                    ]
                },
                options: { responsive: true, scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } } }
            });
        }
    }

    if (typeof document !== "undefined") {
        document.addEventListener("DOMContentLoaded", () => {
            montarShell();
            $("stats")?.addEventListener("click", () => setTimeout(atualizar, 150));
        });
    }

    return { atualizar };
})();
