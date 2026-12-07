import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseJsonSeguro } = require("../public/json-ia.js");

test("1. JSON originalmente válido não aplica transformações", () => {
    const entrada = JSON.stringify([
        { id: 64882, gabarito: true, explicacao: "Art. 5º da CF/88.", texto_legal: "Todos são iguais perante a lei." }
    ], null, 2);

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.normalizado, false);
    assert.deepEqual(res.etapas, []);
    assert.equal(res.formatado, null);
    assert.equal(res.dados[0].id, 64882);
    assert.equal(res.dados[0].gabarito, true);
});

test("2. JSON com entidades HTML (&#x20;, &#32;, &nbsp;, &quot;)", () => {
    const entrada = `[
&#x20; {
&#32;&nbsp; "id": 64882,
&#x20;   "gabarito": true,
&#x20;   "explicacao": "Correto conforme art. 1º."
&#x20; }
]`;

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.normalizado, true);
    assert.ok(res.etapas.includes("entidades_html"));
    assert.equal(res.dados[0].id, 64882);
    assert.equal(res.dados[0].gabarito, true);
    assert.equal(res.formatado, JSON.stringify(res.dados, null, 2));
});

test("3. JSON com barras invertidas indevidas no final das linhas fora de strings", () => {
    const entrada = `[\\
  {\\
    "id": 64882,\\
    "gabarito": false,\\
    "explicacao": "Errado."\\
  }\\
]`;

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.normalizado, true);
    assert.ok(res.etapas.includes("barras_fim_linha"));
    assert.equal(res.dados[0].id, 64882);
    assert.equal(res.dados[0].gabarito, false);
});

test("4. JSON com entidades HTML e barras invertidas simultaneamente (caso real ChatGPT)", () => {
    const entrada = `[\\
&#x20; {\\
&#x20;   "id": 64882,\\
&#x20;   "gabarito": true,\\
&#x20;   "explicacao": "Conforme art. 37, caput, da CF/88."\\
&#x20; }\\
]`;

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.normalizado, true);
    assert.equal(res.dados.length, 1);
    assert.equal(res.dados[0].id, 64882);
    assert.equal(res.dados[0].gabarito, true);
    assert.equal(res.dados[0].explicacao, "Conforme art. 37, caput, da CF/88.");
    assert.equal(res.formatado, JSON.stringify(res.dados, null, 2));
});

test("5. JSON dentro de bloco Markdown com texto externo", () => {
    const entrada = `Aqui está a auditoria solicitada [Art. 5º]:

\`\`\`json
[
  {
    "id": 101,
    "gabarito": true,
    "explicacao": "Texto literal do inciso I."
  }
]
\`\`\`

Qualquer dúvida, avise.`;

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.normalizado, true);
    assert.ok(res.etapas.includes("markdown_fence"));
    assert.equal(res.dados[0].id, 101);
});

test("6. JSON duplamente serializado (encapsulado em string)", () => {
    const original = [{ id: 77, gabarito: false, explicacao: "Prazo é de 15 dias." }];
    const entrada = JSON.stringify(JSON.stringify(original));

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.normalizado, true);
    assert.ok(res.etapas.includes("string_encapsulada"));
    assert.deepEqual(res.dados, original);
});

test("7. JSON com caracteres de escape legítimos (\\n, \\\", \\\\, \\uXXXX) preservados", () => {
    const entrada = `[\\
&#x20; {\\
&#x20;   "id": 500,\\
&#x20;   "gabarito": true,\\
&#x20;   "explicacao": "Linha 1\\nLinha 2 com \\"aspas\\" e barra \\\\ e unicode \\u00A7 1º."\\
&#x20; }\\
]`;

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(
        res.dados[0].explicacao,
        'Linha 1\nLinha 2 com "aspas" e barra \\ e unicode § 1º.'
    );
});

test("8. JSON com textos legais contendo aspas e quebras de linha preservados integralmente", () => {
    const textoLegal = 'Art. 5º, II - "ninguém será obrigado a fazer ou deixar de fazer alguma coisa senão em virtude de lei";\n§ 1º As normas definidoras...';
    const entrada = `\`\`\`json
[\\
&#x20; {\\
&#x20;   "id": 900,\\
&#x20;   "gabarito": true,\\
&#x20;   "explicacao": "Correto.",\\
&#x20;   "texto_legal": ${JSON.stringify(textoLegal)}\\
&#x20; }\\
]
\`\`\``;

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.equal(res.dados[0].texto_legal, textoLegal);
});

test("9. JSON estruturalmente inválido continua sendo rejeitado", () => {
    const entrada = `[{"id": 123, "gabarito": true, "explicacao": "faltou fechar`;
    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, false);
    assert.equal(res.dados, null);
    assert.ok(res.erro);
});

test("10. Preservação integral dos dados após a normalização", () => {
    const esperado = [
        {
            id: 64882,
            gabarito: true,
            explicacao: "A assertiva reproduz o art. 1º, parágrafo único.",
            texto_legal: "Parágrafo único. Todo o poder emana do povo."
        },
        {
            id: 64883,
            gabarito: false,
            explicacao: "O prazo correto é de 30 dias, e não 15.",
            texto_legal: "Art. 10. O prazo será de 30 (trinta) dias."
        }
    ];
    const entrada = "\uFEFF" + JSON.stringify(esperado, null, 2)
        .split("\n")
        .map(l => l.replace(/^ /, "&#x20;") + "\\")
        .join("\n");

    const res = parseJsonSeguro(entrada);
    assert.equal(res.ok, true);
    assert.deepEqual(res.dados, esperado);
    assert.equal(res.formatado, JSON.stringify(esperado, null, 2));
});
