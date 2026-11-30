import { onRequest as __api___path___js_onRequest } from "/home/rrferraz/lei-seca/functions/api/[[path]].js"
import { onRequest as ___middleware_js_onRequest } from "/home/rrferraz/lei-seca/functions/_middleware.js"

export const routes = [
    {
      routePath: "/api/:path*",
      mountPath: "/api",
      method: "",
      middlewares: [],
      modules: [__api___path___js_onRequest],
    },
  {
      routePath: "/",
      mountPath: "/",
      method: "",
      middlewares: [___middleware_js_onRequest],
      modules: [],
    },
  ]