"use strict";

window.LeiSecaBanco = (() => {
    const API = "/api";
    const $ = id => document.getElementById(id);

    let ultimaPrevia = null;
    let ultimosDados = null;
    let ultimosArquivos = [];
    let ultimaOrigem = "upload_json";
    let aoAtualizarBanco = async () => {};

    async function reqAPI(path, method = "GET", body = null, timeoutMs = 60000) {
        const headers = { "Accept": "application/json" };
        if (body !== null) {
            headers["Content-Type"] = "application/json";
        }

        const r = await fetch(API + path, {
            method,
            headers,
            body: body === null ? undefined : JSON.stringify(body),
            credentials: "same-origin",
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(timeoutMs)
        });

        if (
            r.type === "opaqueredirect" ||
            r.status === 401 ||
            r.status === 403
        ) {
            throw new Error("Sessão expirada. Recarregue a página para entrar novamente.");
        }

        const ct = r.headers.get("Content-Type") || "";
        if (!ct.includes("application/json")) {
            throw new Error("Sessão expirada. Recarregue a página para entrar novamente.");
        }

        const data = await r.json();
        if (!r.ok || !data.ok) {
            const err = new Error(data.erro || "Erro HTTP " + r.status);
            err.dados = data;
            throw err;
        }
        return data;
    }

    const reqPublica = path => reqAPI(path, "GET", null, 20000);
    const reqAdmin = (path, method = "GET", body = null) => reqAPI(path, method, body, 60000);

    async function carregarCatalogo() {
        await LeiSecaDB.abrir();

        if (navigator.onLine) {
            try {
                const res = await reqPublica("/banco/catalogo");
                const legislacoes = res.legislacoes || [];
                await LeiSecaDB.salvarCatalogo(legislacoes);
                return legislacoes;
            } catch (erro) {
                console.warn("LeiSecaBanco: falha ao atualizar catálogo, tentando cache:", erro);
            }
        }

        const cache = await LeiSecaDB.lerCatalogo();
        cache.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
        return cache;
    }

    async function carregarQuestoes(legislacao, versaoEsperada = null, forcar = false) {
        await LeiSecaDB.abrir();

        const versaoCache = await LeiSecaDB.lerMeta("versao_leg:" + legislacao, null);
        const emCache = await LeiSecaDB.lerQuestoes(legislacao);

        if (
            !forcar &&
            emCache.length > 0 &&
            versaoEsperada !== null &&
            versaoCache === versaoEsperada
        ) {
            return emCache;
        }

        if (!navigator.onLine) {
            if (emCache.length > 0) return emCache;
            throw new Error("Sem conexão e sem questões em cache para esta legislação.");
        }

        try {
            let cursor = 0;
            let todas = [];
            let versaoRemota = versaoEsperada || 1;

            while (true) {
                const pagina = await reqPublica(
                    "/banco/questoes?legislacao=" + encodeURIComponent(legislacao) +
                    "&desde=" + encodeURIComponent(cursor) +
                    "&limite=500"
                );

                versaoRemota = pagina.versao;
                todas.push(...(pagina.questoes || []));
                cursor = pagina.cursor;

                if (!pagina.tem_mais) break;
            }

            await LeiSecaDB.substituirQuestoes(legislacao, todas, versaoRemota);
            return todas;
        } catch (erro) {
            if (emCache.length > 0) {
                console.warn("LeiSecaBanco: usando cache local devido a erro:", erro);
                return emCache;
            }
            throw erro;
        }
    }

    function setStatus(texto, tipo = "") {
        const el = $("banco-status");
        if (!el) return;
        el.textContent = texto;
        el.className = tipo === "erro" ? "red" : (tipo === "ok" ? "green" : "muted");
    }

    function limparPrevia() {
        ultimaPrevia = null;
        ultimosDados = null;
        ultimosArquivos = [];
        const box = $("banco-previa");
        if (box) {
            box.hidden = true;
            box.replaceChildren();
        }
    }

    function extrairItensDeJSON(texto, nomeOrigem) {
        let parsed;
        if (window.LeiSecaJsonIA?.parseJsonSeguro) {
            const res = window.LeiSecaJsonIA.parseJsonSeguro(texto);
            if (!res.ok) {
                throw new Error(`JSON inválido em "${nomeOrigem}": ${res.erro}`);
            }
            parsed = res.dados;
        } else {
            try {
                parsed = JSON.parse(texto);
            } catch {
                throw new Error(`JSON inválido em "${nomeOrigem}".`);
            }
        }

        if (Array.isArray(parsed)) {
            return parsed;
        }
        if (parsed && typeof parsed === "object") {
            return [parsed];
        }
        throw new Error(`"${nomeOrigem}" deve conter um objeto ou array de questões.`);
    }

    function renderizarPrevia(previa) {
        const box = $("banco-previa");
        box.replaceChildren();
        box.hidden = false;

        const resumo = document.createElement("p");
        resumo.innerHTML =
            `<strong>Resumo da análise:</strong> ${previa.total_recebidas} recebida(s) · ` +
            `<strong class="green">${previa.total_a_inserir} nova(s) a inserir</strong> · ` +
            `${previa.total_duplicadas_internas} duplicada(s) no lote · ` +
            `${previa.total_duplicadas_banco} já existente(s) no banco.`;
        box.append(resumo);

        if (previa.lote_ja_importado) {
            const aviso = document.createElement("p");
            aviso.className = "red";
            aviso.textContent = "Atenção: este lote idêntico já foi importado anteriormente.";
            box.append(aviso);
        }

        if (previa.por_legislacao?.length) {
            const ul = document.createElement("ul");
            for (const item of previa.por_legislacao) {
                const li = document.createElement("li");
                li.textContent =
                    `${item.nome_lei} (${item.legislacao})` +
                    (item.nova ? " [NOVA LEGISLAÇÃO]" : "") +
                    `: ${item.a_inserir} nova(s) de ${item.recebidas} recebida(s)`;
                ul.append(li);
            }
            box.append(ul);
        }

        if (previa.novas_legislacoes?.length) {
            const div = document.createElement("div");
            div.style.margin = "12px 0";
            const titulo = document.createElement("strong");
            titulo.textContent = "Novas legislações a cadastrar:";
            div.append(titulo);

            for (const nova of previa.novas_legislacoes) {
                const label = document.createElement("label");
                label.style.display = "flex";
                label.style.alignItems = "center";
                label.style.gap = "8px";
                label.style.marginTop = "6px";

                const cb = document.createElement("input");
                cb.type = "checkbox";
                cb.className = "cb-nova-leg";
                cb.value = nova.id;
                cb.checked = true;

                label.append(cb, document.createTextNode(`Criar legislação "${nova.nome}" (${nova.id})`));
                div.append(label);
            }
            box.append(div);
        }

        if (previa.divergencias_nome?.length) {
            const div = document.createElement("div");
            div.className = "red";
            div.style.margin = "10px 0";
            div.innerHTML = "<strong>Divergências de nome_lei (bloqueia importação):</strong>";
            const ul = document.createElement("ul");
            for (const d of previa.divergencias_nome) {
                const li = document.createElement("li");
                li.textContent = d.tipo === "banco"
                    ? `${d.legislacao}: cadastrado como "${d.nome_cadastrado}", recebido "${d.nome_recebido}".`
                    : `${d.legislacao}: nomes diferentes no mesmo lote ("${d.nome_esperado}" vs "${d.nome_recebido}").`;
                ul.append(li);
            }
            div.append(ul);
            box.append(div);
        }

        if (previa.conflitos_gabarito?.length) {
            const div = document.createElement("div");
            div.className = "red";
            div.style.margin = "10px 0";
            div.innerHTML = "<strong>Conflitos de gabarito detectados (bloqueia importação):</strong>";
            const ul = document.createElement("ul");
            for (const c of previa.conflitos_gabarito) {
                const li = document.createElement("li");
                li.textContent =
                    `[${c.legislacao}] ${c.dispositivo}: "${c.afirmativa}..." ` +
                    `(existente: ${c.gabarito_existente ? "Certo" : "Errado"} vs novo: ${c.gabarito_novo ? "Certo" : "Errado"})`;
                ul.append(li);
            }
            div.append(ul);
            box.append(div);
        }

        if (previa.erros?.length) {
            const div = document.createElement("div");
            div.className = "red";
            div.style.margin = "10px 0";
            div.innerHTML = "<strong>Erros de validação estrutural:</strong>";
            const ul = document.createElement("ul");
            for (const e of previa.erros) {
                const li = document.createElement("li");
                li.textContent = e.mensagem;
                ul.append(li);
            }
            div.append(ul);
            box.append(div);
        }

        const acoes = document.createElement("div");
        acoes.className = "tools";
        acoes.style.marginTop = "14px";

        const btnConfirmar = document.createElement("button");
        btnConfirmar.textContent = `Confirmar importação (${previa.total_a_inserir} questões)`;
        btnConfirmar.disabled = !previa.pode_importar;
        btnConfirmar.onclick = confirmarImportacao;

        const btnCancelar = document.createElement("button");
        btnCancelar.textContent = "Cancelar";
        btnCancelar.onclick = () => {
            limparPrevia();
            setStatus("");
        };

        acoes.append(btnConfirmar, btnCancelar);
        box.append(acoes);
    }

    async function analisar(itens, arquivos, origem) {
        setStatus("Analisando questões no servidor...");
        try {
            const previa = await reqAdmin("/banco/importacoes/previa", "POST", {
                dados: itens,
                arquivos,
                origem
            });

            ultimaPrevia = previa;
            ultimosDados = itens;
            ultimosArquivos = arquivos;
            ultimaOrigem = origem;

            renderizarPrevia(previa);
            setStatus(
                previa.pode_importar
                    ? "Prévia pronta. Revise e confirme para gravar no D1."
                    : "Análise concluída com pendências ou nenhuma questão nova.",
                previa.pode_importar ? "" : "erro"
            );
        } catch (erro) {
            setStatus("Erro na análise: " + erro.message, "erro");
        }
    }

    async function confirmarImportacao() {
        if (!ultimaPrevia || !ultimosDados) return;

        const aprovadas = [...document.querySelectorAll(".cb-nova-leg:checked")]
            .map(cb => cb.value);

        setStatus("Gravando questões no D1...");
        try {
            const res = await reqAdmin("/banco/importacoes/confirmar", "POST", {
                dados: ultimosDados,
                arquivos: ultimosArquivos,
                origem: ultimaOrigem,
                novas_legislacoes_aprovadas: aprovadas
            });

            limparPrevia();
            if ($("banco-texto")) $("banco-texto").value = "";
            setStatus(
                `Importação concluída: ${res.total_inseridas} questão(ões) inserida(s), ${res.total_duplicadas} duplicada(s) ignorada(s).`,
                "ok"
            );

            await aoAtualizarBanco();
            await atualizarHistoricoImportacoes();
        } catch (erro) {
            setStatus("Falha ao importar: " + erro.message, "erro");
        }
    }

    async function atualizarHistoricoImportacoes() {
        const corpo = $("banco-historico-body");
        if (!corpo) return;

        try {
            const res = await reqAdmin("/banco/importacoes?limite=50");
            corpo.replaceChildren();

            if (!res.importacoes.length) {
                corpo.innerHTML = '<tr><td colspan="5" class="muted">Nenhuma importação registrada.</td></tr>';
                return;
            }

            for (const imp of res.importacoes) {
                const tr = document.createElement("tr");

                const tdData = document.createElement("td");
                tdData.textContent = new Date(imp.criado_em).toLocaleString("pt-BR");

                const tdOrigem = document.createElement("td");
                tdOrigem.textContent = imp.arquivos?.length
                    ? imp.arquivos.join(", ")
                    : (imp.origem === "colar_json" ? "JSON colado" : imp.origem);

                const tdQtd = document.createElement("td");
                tdQtd.textContent = `${imp.total_inseridas} inserida(s) / ${imp.total_duplicadas} dup.`;

                const tdStatus = document.createElement("td");
                tdStatus.textContent = imp.status === "concluida" ? "Ativa" : "Excluída";
                tdStatus.className = imp.status === "concluida" ? "green" : "muted";

                const tdAcao = document.createElement("td");
                if (imp.status === "concluida") {
                    const btn = document.createElement("button");
                    btn.textContent = "Excluir lote";
                    btn.onclick = async () => {
                        if (!confirm(`Excluir as ${imp.total_inseridas} questões deste lote?`)) return;
                        try {
                            setStatus("Excluindo lote...");
                            const r = await reqAdmin(
                                `/banco/importacoes/${encodeURIComponent(imp.id)}/desfazer`,
                                "POST"
                            );
                            setStatus(`Lote excluído (${r.questoes_removidas} questões removidas).`, "ok");
                            await aoAtualizarBanco();
                            await atualizarHistoricoImportacoes();
                        } catch (erro) {
                            setStatus("Falha ao excluir lote: " + erro.message, "erro");
                        }
                    };
                    tdAcao.append(btn);
                } else {
                    tdAcao.textContent = "—";
                }

                tr.append(tdData, tdOrigem, tdQtd, tdStatus, tdAcao);
                corpo.append(tr);
            }
        } catch (erro) {
            corpo.innerHTML = `<tr><td colspan="5" class="red">${erro.message}</td></tr>`;
        }
    }

    async function exportarBanco() {
        setStatus("Exportando banco de questões...");
        try {
            const res = await reqAdmin("/banco/exportar");
            const blob = new Blob(
                [JSON.stringify(res.questoes, null, 2)],
                { type: "application/json" }
            );
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `lei-seca-banco-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setStatus(`Banco exportado (${res.total} questões).`, "ok");
        } catch (erro) {
            setStatus("Erro ao exportar: " + erro.message, "erro");
        }
    }

    function conectar(opcoes = {}) {
        aoAtualizarBanco = opcoes.aoAtualizarBanco || (async () => {});

        const btnAdicionar = $("banco-adicionar");
        const inputArquivos = $("banco-arquivos");
        const btnAnalisarTexto = $("banco-analisar-texto");
        const btnExportar = $("banco-exportar");
        const btnAtualizarHist = $("banco-atualizar-historico");

        if (btnAdicionar && inputArquivos) {
            btnAdicionar.onclick = () => inputArquivos.click();
            inputArquivos.onchange = async e => {
                const arquivos = [...(e.target.files || [])];
                if (!arquivos.length) return;
                try {
                    const todos = [];
                    const nomes = [];
                    for (const arq of arquivos) {
                        nomes.push(arq.name);
                        const itens = extrairItensDeJSON(await arq.text(), arq.name);
                        todos.push(...itens);
                    }
                    await analisar(todos, nomes, "upload_json");
                } catch (erro) {
                    setStatus(erro.message, "erro");
                } finally {
                    e.target.value = "";
                }
            };
        }

        if (btnAnalisarTexto) {
            btnAnalisarTexto.onclick = async () => {
                const texto = ($("banco-texto")?.value || "").trim();
                if (!texto) {
                    setStatus("Cole um JSON antes de analisar.", "erro");
                    return;
                }
                try {
                    const itens = extrairItensDeJSON(texto, "JSON colado");
                    await analisar(itens, [], "colar_json");
                } catch (erro) {
                    setStatus(erro.message, "erro");
                }
            };
        }

        if (btnExportar) btnExportar.onclick = exportarBanco;
        if (btnAtualizarHist) btnAtualizarHist.onclick = atualizarHistoricoImportacoes;
    }

    return {
        carregarCatalogo,
        carregarQuestoes,
        conectar,
        atualizarHistoricoImportacoes
    };
})();
