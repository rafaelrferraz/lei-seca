const CACHE_JWKS_MS = 300000; // 5 minutos

let cacheChaves = null;
let cacheValidade = 0;
let cacheIssuer = "";

function decode64Url(str) {
    let s = str.replace(/-/g, "+").replace(/_/g, "/");
    s += "=".repeat((4 - (s.length % 4)) % 4);
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

function decodeJSON(str) {
    return JSON.parse(new TextDecoder().decode(decode64Url(str)));
}

async function obterChavesJWKS(issuer, forcar = false, fetcher = fetch) {
    const agora = Date.now();
    if (
        !forcar &&
        cacheChaves &&
        cacheIssuer === issuer &&
        agora < cacheValidade
    ) {
        return cacheChaves;
    }

    const r = await fetcher(issuer + "/cdn-cgi/access/certs");
    if (!r.ok) {
        throw new Error("Falha ao obter certificados JWKS");
    }

    const dados = await r.json();
    if (!Array.isArray(dados?.keys)) {
        throw new Error("Resposta JWKS inválida");
    }

    cacheChaves = dados.keys;
    cacheIssuer = issuer;
    cacheValidade = agora + CACHE_JWKS_MS;

    return cacheChaves;
}

export async function autorizado(context, opcoes = {}) {
    try {
        const env = context.env || {};
        const request = context.request;

        const host = (env.ACCESS_HOST || "").trim();
        const issuer = (env.ACCESS_ISSUER || "").trim();
        const audEsperado = (env.ACCESS_AUD || "").trim();
        const emailEsperado = (env.ACCESS_EMAIL || "").trim().toLowerCase();

        // Fail-closed: bloqueia se qualquer parâmetro obrigatório não estiver configurado
        if (!host || !issuer || !audEsperado || !emailEsperado) {
            return false;
        }

        const url = new URL(request.url);
        if (url.hostname !== host) return false;

        const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
        if (!jwt) return false;

        const partes = jwt.split(".");
        if (partes.length !== 3) return false;

        const [h, p, s] = partes;
        const header = decodeJSON(h);
        const payload = decodeJSON(p);

        if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
            return false;
        }
        if (payload.iss !== issuer) return false;

        const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
        if (!auds.includes(audEsperado)) return false;

        const agora = Math.floor(Date.now() / 1000);
        if (!Number.isFinite(payload.exp) || payload.exp <= agora) return false;

        if (
            payload.nbf !== undefined &&
            (!Number.isFinite(payload.nbf) || payload.nbf > agora)
        ) {
            return false;
        }

        if (String(payload.email || "").trim().toLowerCase() !== emailEsperado) {
            return false;
        }

        const fetcher = opcoes.fetcher || fetch;
        let keys = await obterChavesJWKS(issuer, false, fetcher);
        let jwk = keys.find(k => k.kid === header.kid);

        if (!jwk) {
            keys = await obterChavesJWKS(issuer, true, fetcher);
            jwk = keys.find(k => k.kid === header.kid);
        }

        if (!jwk) return false;

        const key = await crypto.subtle.importKey(
            "jwk",
            jwk,
            { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
            false,
            ["verify"]
        );

        return await crypto.subtle.verify(
            "RSASSA-PKCS1-v1_5",
            key,
            decode64Url(s),
            new TextEncoder().encode(h + "." + p)
        );
    } catch (erro) {
        console.error("Access JWT:", erro?.message || erro);
        return false;
    }
}
