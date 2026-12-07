window.LeiSecaDecorando = (() => {
    const MAX_POR_LOTE = 50;
    const MAX_BYTES_LOTE = 1800000;

    async function req(path, body) {
        const r = await fetch("/api/decorando/" + path, {
            credentials: "same-origin",
            cache: "no-store",
            ...(body ? {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify(body)
            } : {})
        });

        const d = await r.json();

        if (!r.ok || !d.ok) {
            throw Error(d.erro || "Falha na API Decorando");
        }

        return d;
    }

    async function catalogo() {
        return (await req("catalogo")).legislacoes;
    }

    async function questoes(id) {
        let cursor = 0;
        const out = [];

        while (true) {
            const d = await req(
                "questoes?legislacao=" +
                encodeURIComponent(id) + "&desde=" + cursor
            );

            out.push(...d.questoes);

            if (!d.tem_mais) return out;
            if (d.cursor <= cursor) throw Error("Cursor inválido");

            cursor = d.cursor;
        }
    }

    function byteLength(obj) {
        const s = JSON.stringify(obj);
        if (typeof TextEncoder !== "undefined") {
            return new TextEncoder().encode(s).length;
        }
        return s.length;
    }

    function dividirPorTamanho(lote, maxBytes = MAX_BYTES_LOTE) {
        if (lote.length <= 1 || byteLength({questoes: lote}) <= maxBytes) {
            return [lote];
        }
        const meio = Math.ceil(lote.length / 2);
        return [
            ...dividirPorTamanho(lote.slice(0, meio), maxBytes),
            ...dividirPorTamanho(lote.slice(meio), maxBytes)
        ];
    }

    function distribuirLotes(itens, maxPorLote = MAX_POR_LOTE, maxBytes = MAX_BYTES_LOTE) {
        if (!Array.isArray(itens) || !itens.length) return [];

        const total = itens.length;
        const numLotes = Math.ceil(total / maxPorLote);
        const base = Math.floor(total / numLotes);
        const resto = total % numLotes;

        const lotes = [];
        let idx = 0;

        for (let i = 0; i < numLotes; i++) {
            const tam = i < (numLotes - resto) ? base : base + 1;
            const fatia = itens.slice(idx, idx + tam);
            idx += tam;
            for (const sub of dividirPorTamanho(fatia, maxBytes)) {
                lotes.push(sub);
            }
        }

        return lotes;
    }

    function validarQuestao(q) {
        if (!q || !Number.isSafeInteger(q.id) || q.id < 1 ||
            typeof q.gabarito !== "boolean" ||
            typeof q.legislacao !== "string" ||
            !/^[a-z0-9-]{1,85}$/.test(q.legislacao) ||
            q.legislacao.startsWith("decorando-") ||
            !q.nome_lei || !q.dispositivo || !q.afirmativa || !q.explicacao) {
            throw Error("Questão inválida: " + (q?.id ?? "?"));
        }
    }

    async function importarLista(items, status) {
        if (!Array.isArray(items) || !items.length) {
            return {novas: 0, duplicadas: 0, lotes: 0};
        }

        const normalizadas = items.map(q => ({
            ...q,
            explicacao: q.explicacao ?? q["explicação"]
        }));

        for (const q of normalizadas) {
            validarQuestao(q);
        }

        const lotes = distribuirLotes(normalizadas);
        let novas = 0;
        let duplicadas = 0;
        let enviadas = 0;

        for (let i = 0; i < lotes.length; i++) {
            const lote = lotes[i];
            const r = await req("importar", {questoes: lote});

            novas += r.inseridas || 0;
            duplicadas += r.duplicadas || 0;
            enviadas += lote.length;

            if (typeof status === "function") {
                status(
                    `Lote ${i + 1}/${lotes.length} (${enviadas}/${normalizadas.length}) · ` +
                    `${novas} novas · ${duplicadas} duplicadas`
                );
            }
        }

        return {novas, duplicadas, lotes: lotes.length};
    }

    async function importar(file, leg, nome, status) {
        const textoArquivo = await file.text();
        let raw;
        if (window.LeiSecaJsonIA?.parseJsonSeguro) {
            const res = window.LeiSecaJsonIA.parseJsonSeguro(textoArquivo);
            if (!res.ok) throw Error("JSON inválido: " + res.erro);
            raw = res.dados;
        } else {
            raw = JSON.parse(textoArquivo);
        }
        const arr = Array.isArray(raw) ? raw : raw.questoes;

        if (!Array.isArray(arr) || !arr.length) {
            throw Error("JSON sem questões");
        }

        if (!/^[a-z0-9-]{1,85}$/.test(leg) ||
            leg.startsWith("decorando-") || !nome.trim()) {
            throw Error("Informe ID e nome da legislação");
        }

        const items = arr.map(q => ({
            ...q,
            legislacao: leg,
            nome_lei: nome,
            explicacao: q.explicacao ?? q["explicação"]
        }));

        return importarLista(items, status);
    }

    return {catalogo, questoes, importar, importarLista, distribuirLotes};
})();
