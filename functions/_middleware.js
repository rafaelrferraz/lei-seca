import { autorizado } from "./_auth.js";

export async function onRequest(context) {
    const request = context.request;
    const env = context.env || {};
    const url = new URL(request.url);
    const host = (env.ACCESS_HOST || "").trim();

    // Permite que o executor Fedora autenticado por Bearer token acesse as rotas de API via pages.dev
    // (a validação real do EXECUTOR_TOKEN é feita pelo Worker lei-seca-api via Service Binding)
    const temBearer = (request.headers.get("Authorization") || "").startsWith("Bearer ");
    if (
        temBearer &&
        (url.pathname === "/api/health" ||
            url.pathname.startsWith("/api/gerador/") ||
            url.pathname === "/api/banco/importar" ||
            url.pathname === "/api/decorando/importar")
    ) {
        return context.next();
    }

    if (!host || url.hostname !== host) {
        if (
            host &&
            request.method === "GET" &&
            (url.pathname === "/" || url.pathname === "/index.html")
        ) {
            return Response.redirect("https://" + host + "/", 302);
        }

        return new Response("Não autorizado", { status: 401 });
    }

    // Proteção contra requisições administrativas de outras origens (CSRF / cross-site)
    const origin = request.headers.get("Origin");
    const origemEsperada = "https://" + host;
    if (origin && origin !== origemEsperada) {
        return new Response("Origem não autorizada", { status: 403 });
    }

    const fetchSite = request.headers.get("Sec-Fetch-Site");
    if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        request.method !== "OPTIONS" &&
        fetchSite &&
        !["same-origin", "none"].includes(fetchSite)
    ) {
        return new Response("Requisição cross-site não autorizada", { status: 403 });
    }

    if (!(await autorizado(context))) {
        return new Response("Não autorizado", { status: 401 });
    }

    const response = await context.next();
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");

    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
    });
}
