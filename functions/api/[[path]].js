export async function onRequest(context) {
    const { request, env } = context;

    if (!env?.API) {
        return new Response(
            JSON.stringify({ erro: "Service Binding API não configurado." }),
            {
                status: 500,
                headers: { "Content-Type": "application/json; charset=utf-8" }
            }
        );
    }

    const url = new URL(request.url);
    const caminhoInterno = url.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
    const destino = new URL(caminhoInterno + url.search, url.origin);

    // Encaminha a requisição preservando método, body e o JWT original do Cloudflare Access
    const headers = new Headers(request.headers);
    const temBody = !["GET", "HEAD"].includes(request.method);
    const novaReq = new Request(destino.toString(), {
        method: request.method,
        headers,
        body: temBody ? request.body : undefined,
        ...(temBody ? { duplex: "half" } : {}),
        redirect: "manual"
    });

    return env.API.fetch(novaReq);
}
