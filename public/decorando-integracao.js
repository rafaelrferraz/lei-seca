window.LeiSecaDecorandoIntegracao = (() => {
    const $ = id => document.getElementById(id);
    const collator = new Intl.Collator("pt-BR", {
        numeric: true,
        sensitivity: "base"
    });

    let questoes = [];
    let selecionadas = new Set();
    let importadasIds = new Set();

    function texto(html) {
        if (typeof DOMParser !== "undefined") {
            const doc = new DOMParser().parseFromString(
                String(html ?? ""), "text/html"
            );
            return (doc.body.textContent || "")
                .replace(/\u00a0/g, " ")
                .replace(/\s+/g, " ").trim();
        }
        return String(html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }

    function normalizar(q) {
        const titulo = texto(q.titulo_original ?? q.title);
        const referencia = titulo.match(/\[([^\]]+)\]/);
        const dispositivo = texto(
            q.dispositivo || referencia?.[1] || ""
        );

        const origem = titulo.replace(/^\s*\[[^\]]+\]\s*/, "");
        const anoMatch = origem.match(/\b(?:19|20)\d{2}\b/);
        const ano = Number(q.ano || anoMatch?.[0]) || null;

        let banca = texto(q.banca ||
            (anoMatch ? origem.slice(0, anoMatch.index) : "")
        ).replace(/[\s–—-]+$/, "");

        if (/^(CESPE|CEBRASPE)(\s*\/\s*(CESPE|CEBRASPE))?$/i.test(banca)) {
            banca = "CESPE/CEBRASPE";
        }

        const artigos = [];
        const re = /\bArts?\.?\s*(\d+[º°]?(?:-[A-Z])?)/gi;

        for (const m of dispositivo.matchAll(re)) {
            artigos.push(
                "Art. " + m[1].replace(/[º°]/g, "").toUpperCase()
            );
        }

        return {
            id: Number(q.id),
            title: String(q.title ?? q.titulo_original ?? ""),
            description: String(q.description ?? q.afirmativa ?? ""),
            titulo_original: titulo,
            afirmativa: texto(q.afirmativa ?? q.description),
            dispositivo: dispositivo || "Sem classificação",
            artigos: [...new Set(artigos)],
            banca: banca || "Não identificada",
            ano
        };
    }

    function extrair(raw) {
        if (Array.isArray(raw)) {
            if (raw.every(q => q && q.id != null)) {
                return raw;
            }

            const out = [];

            for (const registro of raw) {
                let url;

                try {
                    url = new URL(registro.url);
                } catch {
                    continue;
                }

                if (
                    registro.metodo !== "GET" ||
                    registro.status !== 200 ||
                    url.hostname !== "homerun-api.decorandoaleiseca.app" ||
                    !/^\/api\/v2\/question\/\d+$/.test(url.pathname)
                ) continue;

                const itens = registro.dados?.questions;

                if (Array.isArray(itens?.[0])) {
                    out.push(...itens[0]);
                } else if (Array.isArray(itens)) {
                    out.push(...itens);
                }
            }

            return out;
        }

        const itens = raw?.questoes ?? raw?.questions;

        if (Array.isArray(itens?.[0])) return itens[0];
        if (Array.isArray(itens)) return itens;

        return [];
    }

    function preencher(id, valores, rotulo) {
        const el = $(id);
        if (!el) return;
        const anterior = el.value;

        el.replaceChildren(new Option(rotulo, ""));

        for (const valor of valores) {
            el.add(new Option(String(valor), String(valor)));
        }

        if ([...el.options].some(o => o.value === anterior)) {
            el.value = anterior;
        }
    }

    function definirImportadas(ids) {
        importadasIds = new Set(
            Array.isArray(ids) ? ids.map(Number).filter(Number.isSafeInteger) : []
        );
        if (questoes.length) {
            atualizarStatus();
            render();
        }
    }

    function atualizarStatus() {
        const el = $("dls-status");
        if (!el) return;
        if (!questoes.length) {
            el.textContent = "Selecione uma legislação e carregue o inventário para analisar as questões.";
            return;
        }
        const jaImportadas = questoes.filter(q => importadasIds.has(q.id)).length;
        const faltantes = questoes.length - jaImportadas;
        el.textContent =
            `${questoes.length} questões únicas no inventário · ` +
            `${jaImportadas} já importadas · ${faltantes} ainda não importadas.`;
    }

    function carregar(raw, jaImportadas = null) {
        const mapa = new Map();

        for (const q of extrair(raw)) {
            const item = normalizar(q);

            if (
                Number.isSafeInteger(item.id) &&
                item.id > 0 &&
                item.afirmativa
            ) {
                mapa.set(item.id, item);
            }
        }

        if (!mapa.size) {
            throw Error("Nenhum metadado de questão encontrado.");
        }

        if (jaImportadas !== null) {
            importadasIds = new Set(
                Array.isArray(jaImportadas)
                    ? jaImportadas.map(Number).filter(Number.isSafeInteger)
                    : []
            );
        }

        questoes = [...mapa.values()];
        selecionadas.clear();

        const bancas = [...new Set(questoes.map(q => q.banca))]
            .sort(collator.compare);

        const anos = [...new Set(
            questoes.map(q => q.ano).filter(Boolean)
        )].sort((a, b) => a - b);

        preencher("dls-banca", bancas, "Todas");
        preencher("dls-ano-inicial", anos, "Sem limite");
        preencher("dls-ano-final", anos, "Sem limite");

        atualizarStatus();
        render();
    }

    function filtradas() {
        const banca = $("dls-banca")?.value || "";
        const inicio = Number($("dls-ano-inicial")?.value || 0);
        const fim = Number($("dls-ano-final")?.value || 0);
        const apenasNovas = Boolean($("dls-apenas-novas")?.checked);

        return questoes.filter(q =>
            (!banca || q.banca === banca) &&
            (!inicio || (q.ano && q.ano >= inicio)) &&
            (!fim || (q.ano && q.ano <= fim)) &&
            (!apenasNovas || !importadasIds.has(q.id))
        );
    }

    function chaves(q) {
        switch ($("dls-agrupar")?.value || "artigo") {
            case "artigo":
                return q.artigos.length ?
                    q.artigos : ["Sem classificação"];
            case "dispositivo":
                return [q.dispositivo];
            case "banca":
                return [q.banca];
            case "ano":
                return [String(q.ano || "Não identificado")];
            default:
                return [];
        }
    }

    function grupos() {
        const mapa = new Map();

        for (const q of filtradas()) {
            for (const chave of chaves(q)) {
                if (!mapa.has(chave)) mapa.set(chave, new Set());
                mapa.get(chave).add(q.id);
            }
        }

        const ordem = $("dls-ordem")?.value || "desc";

        return [...mapa].sort((a, b) => {
            const natural = collator.compare(a[0], b[0]);

            if (ordem === "desc")
                return b[1].size - a[1].size || natural;

            if (ordem === "asc")
                return a[1].size - b[1].size || natural;

            return natural;
        });
    }

    function idsSelecionados(apenasNaoImportadas = false) {
        const ids = new Set();

        for (const [chave, itens] of grupos()) {
            if (selecionadas.has(chave)) {
                for (const id of itens) {
                    if (!apenasNaoImportadas || !importadasIds.has(id)) {
                        ids.add(id);
                    }
                }
            }
        }

        return [...ids];
    }

    function questoesSelecionadas(apenasNaoImportadas = true) {
        const ids = new Set(idsSelecionados(apenasNaoImportadas));
        const limite = Math.max(1, Number($("dls-limite")?.value) || 50);
        const lista = questoes.filter(q => ids.has(q.id));
        return lista.slice(0, limite);
    }

    function render() {
        const lista = $("dls-distribuicao");
        if (!lista) return;
        const total = filtradas().length;
        const linhas = grupos();
        const max = Math.max(1, ...linhas.map(g => g[1].size));

        lista.replaceChildren();

        for (const [chave, ids] of linhas) {
            const linha = document.createElement("div");
            linha.className = "dls-linha";

            const check = document.createElement("input");
            check.type = "checkbox";
            check.checked = selecionadas.has(chave);
            check.setAttribute("aria-label", chave);

            linha.classList.toggle("selecionada", check.checked);

            check.onchange = () => {
                if (check.checked) selecionadas.add(chave);
                else selecionadas.delete(chave);

                linha.classList.toggle("selecionada", check.checked);
                resumo();
            };

            const impNoGrupo = [...ids].filter(id => importadasIds.has(id)).length;
            const nome = document.createElement("span");
            nome.textContent = impNoGrupo
                ? `${chave} (${impNoGrupo} imp.)`
                : chave;

            const trilho = document.createElement("div");
            trilho.className = "dls-trilho";

            const barra = document.createElement("div");
            barra.className = "dls-barra";
            barra.style.width = (ids.size / max * 100) + "%";
            trilho.append(barra);

            const qtd = document.createElement("span");
            qtd.textContent = ids.size;

            const pct = document.createElement("span");
            pct.textContent = (
                total ? ids.size / total * 100 : 0
            ).toFixed(1) + "%";

            linha.append(check, nome, trilho, qtd, pct);
            lista.append(linha);
        }

        resumo();
    }

    function resumo() {
        const el = $("dls-resumo");
        if (!el) return;
        const disp = filtradas();
        const total = disp.length;
        const idsTodas = idsSelecionados(false);
        const idsNovas = idsSelecionados(true);
        const limite = Math.max(
            1, Number($("dls-limite")?.value) || 1
        );

        el.textContent =
            `${total} disponíveis nos filtros · ` +
            `${idsTodas.length} selecionadas (${idsNovas.length} novas) · ` +
            `${Math.min(limite, idsNovas.length)} planejadas para importação`;
    }

    function iniciar() {
        for (const id of [
            "dls-banca", "dls-ano-inicial", "dls-ano-final",
            "dls-agrupar"
        ]) {
            const el = $(id);
            if (el) {
                el.onchange = () => {
                    selecionadas.clear();
                    render();
                };
            }
        }

        if ($("dls-ordem")) $("dls-ordem").onchange = render;
        if ($("dls-limite")) $("dls-limite").oninput = resumo;
        if ($("dls-apenas-novas")) $("dls-apenas-novas").onchange = render;

        if ($("dls-todos")) {
            $("dls-todos").onclick = () => {
                selecionadas = new Set(grupos().map(g => g[0]));
                render();
            };
        }

        if ($("dls-nenhum")) {
            $("dls-nenhum").onclick = () => {
                selecionadas.clear();
                render();
            };
        }

        preencher("dls-banca", [], "Todas");
        preencher("dls-ano-inicial", [], "Sem limite");
        preencher("dls-ano-final", [], "Sem limite");

        render();
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", iniciar);
        } else {
            iniciar();
        }
    }

    return {
        carregar,
        definirImportadas,
        idsSelecionados,
        questoesSelecionadas,
        normalizar,
        extrair
    };
})();
