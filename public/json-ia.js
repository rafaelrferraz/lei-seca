(function (root) {
    "use strict";

    /**
     * Percorre o texto caractere a caractere mantendo o estado de string JSON
     * (respeitando escapes \" e \\) para aplicar transformações SOMENTE fora de strings.
     */
    function transformarForaDeStrings(texto, fnFora) {
        let out = "";
        let inString = false;
        let escaped = false;
        let bufferFora = "";

        for (let i = 0; i < texto.length; i++) {
            const ch = texto[i];

            if (inString) {
                out += ch;
                if (escaped) {
                    escaped = false;
                } else if (ch === "\\") {
                    escaped = true;
                } else if (ch === '"') {
                    inString = false;
                }
            } else {
                if (ch === '"') {
                    if (bufferFora) {
                        out += fnFora(bufferFora);
                        bufferFora = "";
                    }
                    inString = true;
                    out += ch;
                } else {
                    bufferFora += ch;
                }
            }
        }

        if (bufferFora) {
            out += fnFora(bufferFora);
        }

        return out;
    }

    function removerBomEInvisiveisForaDeStrings(texto) {
        return transformarForaDeStrings(texto, seg =>
            seg
                .replace(/[\uFEFF\u200B\u200C\u200D]/g, "")
                .replace(/\u00A0/g, " ")
        );
    }

    function decodificarEntidadesHtmlForaDeStrings(texto) {
        const semAspasBrutas = !texto.includes('"') && /&quot;|&#34;|&#x22;/i.test(texto);
        if (semAspasBrutas) {
            return texto
                .replace(/&quot;|&#34;|&#x22;/gi, '"')
                .replace(/&#x20;|&#32;|&nbsp;/gi, " ")
                .replace(/&amp;/gi, "&")
                .replace(/&lt;/gi, "<")
                .replace(/&gt;/gi, ">");
        }

        return transformarForaDeStrings(texto, seg =>
            seg
                .replace(/&#x20;|&#32;|&nbsp;/gi, " ")
                .replace(/&quot;|&#34;|&#x22;/gi, '"')
                .replace(/&amp;/gi, "&")
                .replace(/&lt;/gi, "<")
                .replace(/&gt;/gi, ">")
        );
    }

    /**
     * Remove barras invertidas indevidas no final das linhas (ex.: "[\ \n" do Markdown do ChatGPT)
     * exclusivamente FORA de strings JSON. Preserva integralmente escapes dentro de strings.
     */
    function removerBarrasFimDeLinhaForaDeStrings(texto) {
        return transformarForaDeStrings(texto, seg =>
            seg.replace(/\\[ \t]*(\r?\n)/g, "$1").replace(/\\[ \t]*$/g, "")
        );
    }

    function extrairBlocosMarkdown(texto) {
        const blocos = [];
        const re = /```(?:json)?[ \t]*\r?\n?([\s\S]*?)```/gi;
        let m;
        while ((m = re.exec(texto)) !== null) {
            if (m[1] && m[1].trim()) {
                blocos.push(m[1].trim());
            }
        }
        return blocos;
    }

    /**
     * Extrai um bloco JSON balanceado (array ou objeto) quando há texto externo inequívoco.
     */
    function extrairJsonBalanceado(texto) {
        const candidatos = [];

        const coletarDoIndice = (inicio) => {
            const abre = texto[inicio];
            const fecha = abre === "[" ? "]" : "}";
            let profundidade = 0;
            let inString = false;
            let escaped = false;

            for (let i = inicio; i < texto.length; i++) {
                const ch = texto[i];
                if (inString) {
                    if (escaped) {
                        escaped = false;
                    } else if (ch === "\\") {
                        escaped = true;
                    } else if (ch === '"') {
                        inString = false;
                    }
                } else {
                    if (ch === '"') {
                        inString = true;
                    } else if (ch === abre) {
                        profundidade++;
                    } else if (ch === fecha) {
                        profundidade--;
                        if (profundidade === 0) {
                            return texto.slice(inicio, i + 1);
                        }
                    }
                }
            }
            return null;
        };

        // Prioriza início de array de objetos "[ {" para evitar falsos positivos como "[Art. 5º]"
        const mArrObj = texto.match(/\[\s*\{/);
        if (mArrObj) {
            const c = coletarDoIndice(mArrObj.index);
            if (c) candidatos.push(c);
        }

        const iniArr = texto.indexOf("[");
        if (iniArr !== -1 && (!mArrObj || iniArr !== mArrObj.index)) {
            const c = coletarDoIndice(iniArr);
            if (c) candidatos.push(c);
        }

        const iniObj = texto.indexOf("{");
        if (iniObj !== -1) {
            const c = coletarDoIndice(iniObj);
            if (c) candidatos.push(c);
        }

        return candidatos;
    }

    function tentarParseObjetoOuArray(texto) {
        try {
            const parsed = JSON.parse(texto);
            if (parsed !== null && typeof parsed === "object") {
                return { ok: true, dados: parsed, desencapsulado: false };
            }
            if (typeof parsed === "string") {
                // Tenta desencapsular JSON serializado dentro de string (até 2 níveis)
                let atual = parsed;
                for (let nivel = 0; nivel < 2; nivel++) {
                    const interno = JSON.parse(atual);
                    if (interno !== null && typeof interno === "object") {
                        return { ok: true, dados: interno, desencapsulado: true };
                    }
                    if (typeof interno === "string") {
                        atual = interno;
                    } else {
                        break;
                    }
                }
            }
            return { ok: false, erro: "Esperava um objeto ou array JSON." };
        } catch (err) {
            return { ok: false, erro: err.message };
        }
    }

    /**
     * Normalização progressiva e parsing seguro de JSON gerado por IA.
     * Sempre tenta o JSON original primeiro; só aplica etapas adicionais se falhar.
     */
    function parseJsonSeguro(entrada) {
        if (entrada !== null && typeof entrada === "object") {
            return {
                ok: true,
                dados: entrada,
                normalizado: false,
                etapas: [],
                formatado: null,
                erro: null
            };
        }

        if (typeof entrada !== "string" || !entrada.trim()) {
            return {
                ok: false,
                dados: null,
                normalizado: false,
                etapas: [],
                formatado: null,
                erro: "Resposta vazia."
            };
        }

        const etapas = [];
        const concluir = (dados, normalizado) => ({
            ok: true,
            dados,
            normalizado,
            etapas,
            formatado: normalizado ? JSON.stringify(dados, null, 2) : null,
            erro: null
        });

        // 0. Tenta o JSON original sem nenhuma transformação
        const original = tentarParseObjetoOuArray(entrada);
        if (original.ok) {
            if (original.desencapsulado) etapas.push("string_encapsulada");
            return concluir(original.dados, original.desencapsulado);
        }

        let erroInicial = original.erro;
        let atual = entrada;

        const tentarComEtapa = (nomeEtapa, transformado) => {
            if (transformado === atual) return null;
            atual = transformado;
            etapas.push(nomeEtapa);
            const r = tentarParseObjetoOuArray(atual);
            if (r.ok) {
                if (r.desencapsulado) etapas.push("string_encapsulada");
                return concluir(r.dados, true);
            }
            return null;
        };

        // 1. BOM e caracteres invisíveis fora de strings
        let res = tentarComEtapa("bom_invisiveis", removerBomEInvisiveisForaDeStrings(atual).trim());
        if (res) return res;

        // 2. Blocos Markdown delimitados por ```
        const blocos = extrairBlocosMarkdown(atual);
        if (blocos.length) {
            for (let i = blocos.length - 1; i >= 0; i--) {
                const r = tentarParseObjetoOuArray(blocos[i]);
                if (r.ok) {
                    etapas.push("markdown_fence");
                    if (r.desencapsulado) etapas.push("string_encapsulada");
                    return concluir(r.dados, true);
                }
            }
            // Mantém o último bloco Markdown para continuar o pipeline progressivo
            atual = blocos[blocos.length - 1];
            etapas.push("markdown_fence");
        }

        // 3. Entidades HTML (&#x20;, &#32;, &nbsp;, &quot;, etc.)
        res = tentarComEtapa("entidades_html", decodificarEntidadesHtmlForaDeStrings(atual));
        if (res) return res;

        // 4. Barras invertidas indevidas no final das linhas fora de strings
        res = tentarComEtapa("barras_fim_linha", removerBarrasFimDeLinhaForaDeStrings(atual));
        if (res) return res;

        // 5. Extração inequívoca de JSON cercado por texto introdutório/conclusivo
        const candidatos = extrairJsonBalanceado(atual);
        for (const cand of candidatos) {
            const r = tentarParseObjetoOuArray(cand);
            if (r.ok) {
                etapas.push("texto_externo");
                if (r.desencapsulado) etapas.push("string_encapsulada");
                return concluir(r.dados, true);
            }
            // Se o bloco extraído ainda tiver entidades ou barras de fim de linha
            const candLimpo = removerBarrasFimDeLinhaForaDeStrings(
                decodificarEntidadesHtmlForaDeStrings(removerBomEInvisiveisForaDeStrings(cand))
            );
            const r2 = tentarParseObjetoOuArray(candLimpo);
            if (r2.ok) {
                etapas.push("texto_externo");
                if (r2.desencapsulado) etapas.push("string_encapsulada");
                return concluir(r2.dados, true);
            }
        }

        return {
            ok: false,
            dados: null,
            normalizado: false,
            etapas,
            formatado: null,
            erro: erroInicial || "JSON inválido."
        };
    }

    const api = {
        parseJsonSeguro,
        removerBomEInvisiveisForaDeStrings,
        decodificarEntidadesHtmlForaDeStrings,
        removerBarrasFimDeLinhaForaDeStrings
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.LeiSecaJsonIA = api;
    }
})(typeof window !== "undefined" ? window : globalThis);
