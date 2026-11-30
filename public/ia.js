window.LeiSecaIA = (() => {
    const API = "/api";
    const MODELO_KEY = "lei-seca-ia-modelo-v1";

    const $ = id => document.getElementById(id);

    let atual = null;
    let versao = 0;
    let ocupado = false;

    const moeda = valor =>
        Number(valor || 0).toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL"
        });

    async function requisicao(rota, body) {
        const r = await fetch(API + rota, {
            method: body ? "POST" : "GET",
            headers: {
                "Accept": "application/json",
                ...(body ? { "Content-Type": "application/json" } : {})
            },
            credentials: "same-origin",
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(
                rota === "/ia/gerar" ? 210000 : 15000
            ),
            ...(body ? {
                body: JSON.stringify(body)
            } : {})
        });

        if (
            r.type === "opaqueredirect" ||
            r.status === 401 ||
            r.status === 403
        ) {
            throw new Error(
                "Sessão expirada. Recarregue a página para entrar novamente."
            );
        }

        const ct = r.headers.get("Content-Type") || "";
        if (!ct.includes("application/json")) {
            throw new Error(
                "Sessão expirada. Recarregue a página para entrar novamente."
            );
        }

        const dados = await r.json();

        if (!r.ok || !dados.ok) {
            throw new Error(
                dados.erro || "Falha na comunicação."
            );
        }

        return dados;
    }

    async function atualizarOrcamento() {
        try {
            const r = await requisicao("/ia/orcamento");

            $("ia-diario").textContent =
                moeda(r.diario) + " / " +
                moeda(r.config.limite_diario);

            $("ia-mensal").textContent =
                moeda(r.mensal) + " / " +
                moeda(r.config.limite_mensal);

            $("ia-barra-diaria").value = Math.min(
                100, r.diario /
                r.config.limite_diario * 100
            );

            $("ia-barra-mensal").value = Math.min(
                100, r.mensal /
                r.config.limite_mensal * 100
            );

            $("ia-por-modelo").textContent =
                Object.entries(r.por_modelo || {})
                    .map(([modelo, custo]) =>
                        modelo + ": " + moeda(custo)
                    ).join(" · ") ||
                "Nenhum consumo registrado.";

        } catch (e) {
            $("ia-por-modelo").textContent = e.message;
        }
    }

    async function iniciar() {
        try {
            const r = await requisicao("/ia/modelos");
            const seletor = $("ia-modelo");

            seletor.replaceChildren();

            for (const m of r.modelos) {
                seletor.add(new Option(
                    m.nome + " — " + m.descricao,
                    m.id
                ));
            }

            const ultimo = localStorage.getItem(MODELO_KEY);

            seletor.value = r.modelos.some(
                m => m.id === ultimo
            ) ? ultimo : r.padrao;

            seletor.onchange = () => {
                localStorage.setItem(
                    MODELO_KEY, seletor.value
                );
            };

        } catch (e) {
            $("ia-status").textContent = e.message;
        }

        await atualizarOrcamento();
    }

    function mostrarConteudo(item, destino) {
        const caixa = document.createElement("div");
        caixa.className = "ia-conteudo";

        const titulo = document.createElement("strong");

        titulo.textContent =
            (item.tipo === "explicacao"
                ? "Explicação complementar"
                : "Questão variante") +
            " · " + item.modelo;

        caixa.append(titulo);

        if (item.tipo === "explicacao") {
            const texto = document.createElement("p");
            texto.textContent = item.conteudo.explicacao;
            caixa.append(texto);
        } else {
            const afirmativa = document.createElement("p");
            afirmativa.textContent = item.conteudo.afirmativa;
            caixa.append(afirmativa);

            const botoes = document.createElement("div");
            botoes.className = "ia-acoes";

            const resultado = document.createElement("p");
            resultado.hidden = true;

            for (const valor of [true, false]) {
                const botao = document.createElement("button");

                botao.textContent = valor
                    ? "✓ Certo" : "✕ Errado";

                botao.onclick = () => {
                    const acertou =
                        valor === item.conteudo.gabarito;

                    resultado.hidden = false;
                    resultado.textContent =
                        (acertou ? "Você acertou!" :
                            "Você errou!") +
                        "\nGabarito: " +
                        (item.conteudo.gabarito
                            ? "Certo" : "Errado") +
                        "\n\n" +
                        item.conteudo.explicacao;

                    resultado.className =
                        acertou ? "green" : "red";

                    for (const b of botoes.children) {
                        b.disabled = true;
                    }
                };

                botoes.append(botao);
            }

            caixa.append(botoes, resultado);
        }

        destino.append(caixa);
    }

    async function mostrarSalvos() {
        if (!atual) return;

        const v = versao;

        try {
            const r = await requisicao(
                "/ia/conteudos", atual
            );

            if (v !== versao) return;

            const destino = $("ia-salvos");

            destino.replaceChildren();

            for (const item of r.conteudos) {
                mostrarConteudo(item, destino);
            }

            $("ia-total-salvos").textContent =
                r.conteudos.length + " conteúdo(s) salvo(s)";

        } catch (e) {
            if (v === versao) {
                $("ia-status").textContent = e.message;
            }
        }
    }

    function selecionar(legislacao, questao) {
        versao++;

        atual = questao
            ? { legislacao, questao }
            : null;

        $("ia-status").textContent = "";
        $("ia-salvos").replaceChildren();
        $("ia-total-salvos").textContent = "";

        $("ia-explicar").disabled = ocupado || !atual;
        $("ia-variante").disabled = ocupado || !atual;

        if (atual) {
            void mostrarSalvos();
        }
    }

    async function gerar(tipo) {
        if (!atual || ocupado) return;

        const v = versao;
        const dados = {
            ...atual,
            tipo,
            modelo: $("ia-modelo").value
        };

        ocupado = true;

        $("ia-explicar").disabled = true;
        $("ia-variante").disabled = true;

        $("ia-status").textContent =
            tipo === "explicacao"
                ? "Preparando explicação..."
                : "Gerando nova variante...";

        try {
            const r = await requisicao("/ia/gerar", dados);

            if (v === versao) {
                await mostrarSalvos();

                if (v === versao) {
                    $("ia-salvos").closest("details").open = true;
                    $("ia-status").textContent = r.cache
                        ? "Recuperado do D1. Sem nova cobrança."
                        : "Geração concluída. Custo estimado: " +
                            moeda(r.custo_estimado?.brl);
                }
            }

        } catch (e) {
            if (v === versao) {
                $("ia-status").textContent = e.message;
            }
        } finally {
            ocupado = false;

            $("ia-explicar").disabled = !atual;
            $("ia-variante").disabled = !atual;

            void atualizarOrcamento();
        }
    }

    function conectar() {
        $("ia-explicar").onclick =
            () => gerar("explicacao");

        $("ia-variante").onclick =
            () => gerar("variante");

        $("ia-atualizar").onclick = iniciar;

        void iniciar();
    }

    return {
        conectar,
        selecionar,
        atualizarOrcamento,
        iniciar
    };
})();
