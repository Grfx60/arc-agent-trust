const http = require("http");
const fs = require("fs");
const path = require("path");
const config = require("../config");
const socialCard = require("../utils/social-card");
const reportRepository = require("../report-repository");
const { isValidAgentId, normalizeAgentId } = require("../agent-id");
const {
    deriveReportGraph,
    loadGraph,
    loadReportDerivedGraph,
    summarizeGraph
} = require("../graph-data");
const {
    listCatalog,
    loadState,
    scanNextChunk
} = require("../network-catalog");

const PORT = config.servers.dashboard.port;
const HOST = config.servers.dashboard.host;
const LIVE_API_PORT = config.servers.liveApi.port;
const LIVE_API_HOST = process.env.LIVE_API_PROXY_HOST || "127.0.0.1";

const PUBLIC_DIR = config.servers.dashboard.publicDir;
const REPORT_DIR = config.evidence.reportDir;
const GRAPH_DIR = path.resolve(__dirname, "../..");

// --- Rate limiting (dashboard) ---
const DASHBOARD_RATE_LIMIT = 200;
const DASHBOARD_RATE_WINDOW_MS = 60_000;
const dashboardRequestsByIp = new Map();

function withinDashboardRateLimit(ip) {
    const now = Date.now();
    const recent = (dashboardRequestsByIp.get(ip) || []).filter(t => t > now - DASHBOARD_RATE_WINDOW_MS);
    recent.push(now);
    dashboardRequestsByIp.set(ip, recent);
    return recent.length <= DASHBOARD_RATE_LIMIT;
}

// Bellek sızıntısı önlemi: süresi dolmuş IP kayıtlarını her 5 dakikada temizle
setInterval(() => {
    const cutoff = Date.now() - DASHBOARD_RATE_WINDOW_MS;
    for (const [ip, times] of dashboardRequestsByIp) {
        const fresh = times.filter(t => t > cutoff);
        if (fresh.length === 0) dashboardRequestsByIp.delete(ip);
        else dashboardRequestsByIp.set(ip, fresh);
    }
}, 5 * 60 * 1000).unref();

function clientIp(req) {
    return req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress || "unknown";
}


function send(res, status, content, type) {
    res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-cache",
        ...(process.env.CORS_ORIGIN ? { "Access-Control-Allow-Origin": process.env.CORS_ORIGIN } : {}),
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "X-XSS-Protection": "1; mode=block",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; script-src 'self' 'unsafe-inline'; connect-src 'self'"
    });

    res.end(content);
}

/*
==================================================
 LOAD LOCAL REPORT
==================================================
*/

function loadReport(agentId) {

    const jsonPath = path.join(
        REPORT_DIR,
        `agent-trust-${agentId}.json`
    );

    if (!fs.existsSync(jsonPath)) {
        return null;
    }

    try {

        return JSON.parse(
            fs.readFileSync(
                jsonPath,
                "utf8"
            )
        );

    } catch {

        return null;

    }
}

/*
==================================================
 PROXY LIVE API
==================================================
*/

function liveAnalysis(req, res, agentId) {

    const options = {
        hostname: LIVE_API_HOST,
        port: LIVE_API_PORT,
        path:
            `/api/live-agent?id=${encodeURIComponent(agentId)}`,
        method: "GET",
        headers: {
            "Accept":
                "application/json"
        }
    };

    const proxy =
        http.request(
            options,
            proxyRes => {

                let data = "";

                proxyRes.on(
                    "data",
                    chunk => {
                        data +=
                            chunk.toString();
                    }
                );

                proxyRes.on(
                    "end",
                    () => {

                        send(
                            res,
                            proxyRes.statusCode || 500,
                            data,
                            "application/json; charset=utf-8"
                        );

                    }
                );

            }
        );

    proxy.on(
        "error",
        error => {

            send(
                res,
                503,
                JSON.stringify({
                    error:
                        "Live engine unavailable.",
                    details:
                        error.message
                }),
                "application/json; charset=utf-8"
            );

        }
    );

    proxy.end();
}

/*
==================================================
 GENERIC API PROXY → live-api
 /api/* (hariç: /api/live-agent, /api/agent, /api/agents, /api/metrics)
 isteği olduğu gibi live-api portuna iletir (method + body dahil).
==================================================
*/

const PROXY_MAX_BODY = 1_000_000;

function proxyToLiveApi(req, res) {
    return new Promise(resolve => {
        const hasBody = req.method !== "GET" && req.method !== "HEAD";
        const chunks = [];
        let size = 0;
        let rejected = false;

        const forward = () => {
            const body = Buffer.concat(chunks);
            const options = {
                hostname: LIVE_API_HOST,
                port:     LIVE_API_PORT,
                path:     req.url,
                method:   req.method,
                headers:  {
                    "Content-Type": req.headers["content-type"] || "application/json",
                    "Accept":       "*/*",
                    // DELETE gibi yöntemlerde Node gövdeyi çerçevelemez; uzunluğu açıkça belirt
                    ...(hasBody ? { "Content-Length": body.length } : {}),
                    ...(req.headers["authorization"] ? { "Authorization": req.headers["authorization"] } : {}),
                    ...(req.headers["x-forwarded-for"] ? { "X-Forwarded-For": req.headers["x-forwarded-for"] } : {})
                }
            };

            const proxy = http.request(options, proxyRes => {
                const parts = [];
                proxyRes.on("data", chunk => { parts.push(chunk); });
                proxyRes.on("end", () => {
                    // Yukarı akıştan gelen içerik türünü koru (PDF rapor HTML döner)
                    const upstreamType = proxyRes.headers["content-type"] || "application/json; charset=utf-8";
                    send(res, proxyRes.statusCode || 500, Buffer.concat(parts), upstreamType);
                    resolve();
                });
            });

            proxy.on("error", err => {
                send(res, 503, JSON.stringify({
                    error:   "Live API unavailable.",
                    details: err.message
                }), "application/json; charset=utf-8");
                resolve();
            });

            proxy.end(hasBody ? body : undefined);
        };

        if (!hasBody) return forward();

        req.on("data", chunk => {
            size += chunk.length;
            if (size > PROXY_MAX_BODY) {
                if (!rejected) {
                    rejected = true;
                    send(res, 413, JSON.stringify({ error: "Request body too large." }), "application/json; charset=utf-8");
                    resolve();
                }
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => { if (!rejected) forward(); });
        req.on("error", () => { if (!rejected) { rejected = true; resolve(); } });
    });
}

// Dashboard'da doğrudan handle edilen endpointler
const DASHBOARD_OWNED_PATHS = new Set([
    "/api/live-agent",
    "/api/agent",
    "/api/agents",
    "/api/archive",
    "/api/network-agents",
    "/api/compare",
    "/api/graph",
    "/api/metrics",
    "/api/public-config",
    "/health"
]);

/*
==================================================
 SAYFA ŞABLONU (derin link + paylaşım etiketleri)
==================================================
*/

const DECISION_TR = {
    TRUST: "Güvenilir görünüyor",
    REVIEW: "İnceleme gerekli",
    HIGH_RISK: "Yüksek risk"
};

function escAttr(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function fetchLatestSummary(agentId) {
    return new Promise(resolve => {
        const req = http.request({
            hostname: LIVE_API_HOST,
            port: LIVE_API_PORT,
            path: `/api/history?id=${agentId}&limit=1`,
            method: "GET",
            timeout: 1500
        }, r => {
            let body = "";
            r.on("data", chunk => { body += chunk.toString(); });
            r.on("end", () => {
                try { resolve((JSON.parse(body).history || [])[0] || null); }
                catch { resolve(null); }
            });
        });
        req.on("error", () => resolve(null));
        req.on("timeout", () => { req.destroy(); resolve(null); });
        req.end();
    });
}

function publicBase(req) {
    if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    if (!/^[a-z0-9.\-:]+$/i.test(host)) return "";
    const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
    return `${proto === "https" ? "https" : "http"}://${host}`;
}

async function renderIndex(req, pathname) {
    let html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
    let title = "Arc Agent Trust | Arc üzerindeki AI agentlar için güven analizi";
    let desc = "Arc üzerindeki herhangi bir AI agentin kimlik, itibar ve doğrulama kanıtlarını kontrol edin.";

    const match = pathname.match(/^\/agent\/(\d{1,78})$/);
    if (match) {
        title = `Agent #${match[1]} güven raporu | Arc Agent Trust`;
        const summary = await fetchLatestSummary(match[1]);
        desc = summary
            ? `Karar: ${DECISION_TR[summary.decision] || summary.decision}. Güven skoru ${summary.trust_score}/100, risk ${summary.risk_score}/100, güven düzeyi ${summary.confidence}/100.`
            : `Agent #${match[1]} için Arc üzerindeki kanıtlara dayalı güven raporu.`;
    } else if (pathname === "/explore") {
        title = "Keşfet | Arc Agent Trust";
        desc = "Arc Agent Trust ile analiz edilen agentları güven skoruna ve riske göre keşfedin.";
    }

    const base = publicBase(req);
    const cardImage = match && socialCard.available
        ? `${base}/og/agent/${match[1]}.png`
        : `${base}/logo.png`;
    const tags = [
        `<meta property="og:type" content="website" />`,
        `<meta property="og:site_name" content="Arc Agent Trust" />`,
        `<meta property="og:title" content="${escAttr(title)}" />`,
        `<meta property="og:description" content="${escAttr(desc)}" />`,
        base ? `<meta property="og:url" content="${escAttr(base + pathname)}" />` : "",
        base ? `<meta property="og:image" content="${escAttr(cardImage)}" />` : "",
        base && match && socialCard.available ? `<meta property="og:image:width" content="1200" />` : "",
        base && match && socialCard.available ? `<meta property="og:image:height" content="630" />` : "",
        `<meta name="twitter:card" content="${match && socialCard.available ? "summary_large_image" : "summary"}" />`,
        base && match && socialCard.available ? `<meta name="twitter:image" content="${escAttr(cardImage)}" />` : "",
        `<meta name="twitter:title" content="${escAttr(title)}" />`,
        `<meta name="twitter:description" content="${escAttr(desc)}" />`
    ].filter(Boolean).join("\n  ");

    html = html
        .replace(/<title>[^<]*<\/title>/, `<title>${escAttr(title)}</title>`)
        .replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${escAttr(desc)}" />`)
        .replace("<!--SOCIAL-->", tags);
    return html;
}

/*
==================================================
 SERVER
==================================================
*/

process.on("unhandledRejection", (reason) => {
    console.error("unhandledRejection:", reason && reason.message ? reason.message : reason);
});

async function handleRequest(req, res) {

            // OPTIONS preflight
            if (req.method === "OPTIONS") {
                res.writeHead(204, {
                    ...(process.env.CORS_ORIGIN ? { "Access-Control-Allow-Origin": process.env.CORS_ORIGIN } : {}),
                    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type, Authorization"
                });
                return res.end();
            }

            // Rate limit
            if (!withinDashboardRateLimit(clientIp(req))) {
                return send(
                    res,
                    429,
                    JSON.stringify({ error: "Too many requests. Try again in a minute." }),
                    "application/json; charset=utf-8"
                );
            }

            const url =
                new URL(
                    req.url,
                    `http://localhost:${PORT}`
                );

            // Genel API proxy: /api/* isteği ama dashboard'a ait değilse live-api'ye ilet
            if (url.pathname.startsWith("/api/") && !DASHBOARD_OWNED_PATHS.has(url.pathname)) {
                return proxyToLiveApi(req, res);
            }

            /*
            ==========================================
            LIVE AGENT
            ==========================================
            */

            if (
                url.pathname ===
                "/api/live-agent"
            ) {

                const agentId =
                    url.searchParams.get(
                        "id"
                    );

                if (!isValidAgentId(agentId)) {

                    return send(
                        res,
                        400,
                        JSON.stringify({
                            error:
                                "Invalid Agent ID"
                        }),
                        "application/json; charset=utf-8"
                    );

                }

                return liveAnalysis(req, res, normalizeAgentId(agentId));

            }

            /*
            ==========================================
            LOCAL REPORT API
            ==========================================
            */

            if (
                url.pathname ===
                "/api/agent"
            ) {

                const agentId =
                    url.searchParams.get(
                        "id"
                    );

                if (!isValidAgentId(agentId)) {

                    return send(
                        res,
                        400,
                        JSON.stringify({
                            error:
                                "Invalid Agent ID"
                        }),
                        "application/json; charset=utf-8"
                    );

                }

                const report =
                    loadReport(
                        agentId
                    );

                if (!report) {

                    return send(
                        res,
                        404,
                        JSON.stringify({
                            error:
                                "No local report found.",
                            hint:
                                "Use /api/live-agent for live analysis."
                        }),
                        "application/json; charset=utf-8"
                    );

                }

                return send(
                    res,
                    200,
                    JSON.stringify(
                        report
                    ),
                    "application/json; charset=utf-8"
                );

            }

            if (url.pathname === "/api/agents") {
                try {
                    const agents = await reportRepository.listArchivedAgents(
                        REPORT_DIR,
                        url.searchParams.get("q") || ""
                    );
                    return send(
                        res,
                        200,
                        JSON.stringify({ agents, count: agents.length }),
                        "application/json; charset=utf-8"
                    );
                } catch {
                    return send(
                        res,
                        500,
                        JSON.stringify({ error: "Could not list local reports." }),
                        "application/json; charset=utf-8"
                    );
                }
            }

            if (url.pathname === "/api/archive") {
                const query = url.searchParams.get("q") || "";
                return send(
                    res,
                    200,
                    JSON.stringify({
                        agents: await reportRepository.listArchivedAgents(REPORT_DIR, query),
                        query
                    }),
                    "application/json; charset=utf-8"
                );
            }

            if (url.pathname === "/api/network-agents") {
                try {
                    let state = loadState(config.evidence.cacheDir);
                    if (url.searchParams.get("refresh") === "1") {
                        state = await scanNextChunk(config.evidence.cacheDir);
                    }
                    return send(
                        res,
                        200,
                        JSON.stringify({
                            source: "ARC_IDENTITY_REGISTRY",
                            registry: config.blockchain.contracts.identityRegistry,
                            ...listCatalog(
                                state,
                                url.searchParams.get("page"),
                                url.searchParams.get("limit")
                            )
                        }),
                        "application/json; charset=utf-8"
                    );
                } catch (error) {
                    return send(
                        res,
                        502,
                        JSON.stringify({
                            error: "Network agent catalog unavailable.",
                            details: error.message
                        }),
                        "application/json; charset=utf-8"
                    );
                }
            }

            if (url.pathname === "/api/compare") {
                const ids = (url.searchParams.get("ids") || "")
                    .split(",")
                    .map(value => value.trim())
                    .filter(Boolean);

                if (ids.length < 2 || ids.length > 10 || ids.some(id => !isValidAgentId(id))) {
                    return send(
                        res,
                        400,
                        JSON.stringify({ error: "Provide at least two numeric agent IDs." }),
                        "application/json; charset=utf-8"
                    );
                }

                return send(
                    res,
                    200,
                    JSON.stringify(await reportRepository.compareAgents(REPORT_DIR, ids.map(normalizeAgentId))),
                    "application/json; charset=utf-8"
                );
            }

            if (url.pathname === "/api/graph") {
                const agentId = url.searchParams.get("id");
                if (!isValidAgentId(agentId)) {
                    return send(
                        res,
                        400,
                        JSON.stringify({ error: "Invalid Agent ID" }),
                        "application/json; charset=utf-8"
                    );
                }
                const normalizedAgentId = normalizeAgentId(agentId);
                const graph = loadGraph(GRAPH_DIR, normalizedAgentId)
                    || loadReportDerivedGraph(REPORT_DIR, normalizedAgentId)
                    || deriveReportGraph(await reportRepository.latestFullReport(REPORT_DIR, normalizedAgentId), normalizedAgentId);
                const summary = summarizeGraph(graph);
                if (!summary) {
                    return send(
                        res,
                        404,
                        JSON.stringify({ error: "No graph data found for this agent." }),
                        "application/json; charset=utf-8"
                    );
                }
                return send(res, 200, JSON.stringify(summary), "application/json; charset=utf-8");
            }

            /*
            ==========================================
            HEALTH
            ==========================================
            */

            if (url.pathname === "/health") {
                const storage = await reportRepository.health();
                return send(res, storage.status === "ok" ? 200 : 503, JSON.stringify({
                    status: storage.status === "ok" ? "ok" : "degraded",
                    dashboard: "v68",
                    liveApi: `http://localhost:${LIVE_API_PORT}`,
                    reportStore: storage.store,
                    network: config.blockchain.network,
                    uptime: process.uptime()
                }), "application/json; charset=utf-8");
            }

            // /api/metrics — sistem metrikleri
            // /docs — interaktif API dokümantasyonu
            if (url.pathname === "/docs" || url.pathname === "/docs.html") {
                const docsPath = path.join(PUBLIC_DIR, "docs.html");
                if (fs.existsSync(docsPath)) {
                    return send(res, 200, fs.readFileSync(docsPath), "text/html; charset=utf-8");
                }
                return send(res, 404, "Not Found", "text/plain");
            }

            if (url.pathname === "/api/metrics") {
                const reportCount = fs.existsSync(REPORT_DIR)
                    ? fs.readdirSync(REPORT_DIR).filter(f => f.endsWith('.json')).length
                    : 0;
                return send(res, 200, JSON.stringify({
                    status: "ok",
                    uptime: process.uptime(),
                    dashboard: "v68",
                    network: "Arc Testnet",
                    reportCount,
                    liveApiPort: LIVE_API_PORT
                }), "application/json; charset=utf-8");
            }

            /*
            ==========================================
            STATIC FILES
            ==========================================
            */

            // Paylaşım kartı (PNG) ve gömülebilir rozet (SVG)
            const cardMatch  = url.pathname.match(/^\/og\/agent\/(\d{1,78})\.png$/);
            const badgeMatch = url.pathname.match(/^\/badge\/agent\/(\d{1,78})\.svg$/);
            if (cardMatch || badgeMatch) {
                const agentId = (cardMatch || badgeMatch)[1];
                const summary = await fetchLatestSummary(agentId);
                const common  = {
                    "Cache-Control": "public, max-age=300",
                    "X-Content-Type-Options": "nosniff",
                    "Access-Control-Allow-Origin": "*",
                    "Cross-Origin-Resource-Policy": "cross-origin"
                };
                if (badgeMatch) {
                    res.writeHead(200, { ...common, "Content-Type": "image/svg+xml; charset=utf-8" });
                    return res.end(socialCard.badgeSvg(agentId, summary));
                }
                const png = await socialCard.cardPng(agentId, summary, config.blockchain.network);
                if (!png) {
                    res.writeHead(302, { Location: "/logo.png" });
                    return res.end();
                }
                res.writeHead(200, { ...common, "Content-Type": "image/png" });
                return res.end(png);
            }

            if (url.pathname === "/api/public-config") {
                return send(
                    res,
                    200,
                    JSON.stringify({ baseUrl: process.env.PUBLIC_BASE_URL || "" }),
                    "application/json; charset=utf-8"
                );
            }

            // Tek sayfa uygulama rotaları: derin link ve keşfet sayfası
            if (
                url.pathname === "/" ||
                url.pathname === "/index.html" ||
                url.pathname === "/explore" ||
                /^\/agent\/\d{1,78}$/.test(url.pathname)
            ) {
                try {
                    const page = await renderIndex(req, url.pathname === "/index.html" ? "/" : url.pathname);
                    return send(res, 200, page, "text/html; charset=utf-8");
                } catch (error) {
                    return send(res, 500, "Sayfa yüklenemedi.", "text/plain; charset=utf-8");
                }
            }

            let filePath;

            if (
                url.pathname === "/" ||
                url.pathname === "/index.html"
            ) {

                filePath =
                    path.join(
                        PUBLIC_DIR,
                        "index.html"
                    );

            } else {

                filePath =
                    path.join(
                        PUBLIC_DIR,
                        url.pathname.replace(
                            /^\/+/,
                            ""
                        )
                    );

            }

            /*
            SECURITY
            */

            const relative =
                path.relative(
                    PUBLIC_DIR,
                    filePath
                );

            if (
                relative.startsWith("..") ||
                path.isAbsolute(relative)
            ) {

                return send(
                    res,
                    403,
                    "Forbidden",
                    "text/plain"
                );

            }

            /*
            FILE CHECK
            */

            if (
                !fs.existsSync(
                    filePath
                )
            ) {

                return send(
                    res,
                    404,
                    "Not Found",
                    "text/plain"
                );

            }

            const ext =
                path.extname(
                    filePath
                ).toLowerCase();

            const types = {

                ".html":
                    "text/html; charset=utf-8",

                ".css":
                    "text/css; charset=utf-8",

                ".js":
                    "application/javascript; charset=utf-8",

                ".json":
                    "application/json; charset=utf-8",

                ".png":
                    "image/png",

                ".jpg":
                    "image/jpeg",

                ".jpeg":
                    "image/jpeg",

                ".svg":
                    "image/svg+xml",

                ".ico":
                    "image/x-icon"

            };

            const content =
                fs.readFileSync(
                    filePath
                );

            send(
                res,
                200,
                content,
                types[ext] ||
                    "application/octet-stream"
            );

}

const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
        if (res.headersSent) return res.destroy();
        send(res, 503, JSON.stringify({ error: "Service temporarily unavailable.", code: "SERVICE_UNAVAILABLE" }), "application/json; charset=utf-8");
    });
});

/*
==================================================
 START
==================================================
*/

server.listen(
    PORT,
    HOST,
    () => {

        console.log("");

        console.log(
            "=========================================="
        );

        console.log(
            "       ARC AGENT TRUST — DASHBOARD v68"
        );

        console.log(
            "=========================================="
        );

        console.log("");

        console.log(
            `Dashboard: http://localhost:${PORT}`
        );

        console.log(
            `Live API:  http://localhost:${LIVE_API_PORT}`
        );

        console.log(
            "Live endpoint:"
        );

        console.log(
            "/api/live-agent?id=887060"
        );

        console.log("");

        console.log(
            "Dashboard v68 READY"
        );

        console.log("");

    }
);
