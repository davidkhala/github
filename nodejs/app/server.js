import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StarsAPI, groupStarsByOwner } from "./stars.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".ico": "image/x-icon"
};

/**
 * Load `.env` from the app directory without overriding existing `process.env` values.
 * @param {string} [envPath]
 */
export function loadDotEnv(envPath = path.join(__dirname, ".env")) {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        let value = trimmed.slice(eqIdx + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }
        if (process.env[key] === undefined) {
            process.env[key] = value;
        }
    }
}

function hashToken(token) {
    if (!token) return "anon";
    return crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
}

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });
    res.end(body);
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
        total += chunk.length;
        if (total > maxBytes) {
            const err = new Error("Request body too large");
            err.status = 413;
            throw err;
        }
        chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch {
        const err = new Error("Invalid JSON request body");
        err.status = 400;
        throw err;
    }
}

function mapGitHubError(err, { action = "read", username = "" } = {}) {
    const status = err?.status || err?.response?.status || 500;
    const headers = err?.response?.headers || {};
    const remaining = headers["x-ratelimit-remaining"];
    const resetHeader = headers["x-ratelimit-reset"];

    if (status === 403 && String(remaining) === "0") {
        const resetTime = resetHeader
            ? new Date(Number(resetHeader) * 1000).toLocaleTimeString()
            : "soon";
        return {
            status: 429,
            message: `GitHub API rate limit exceeded (resets at ${resetTime}). Provide a Personal Access Token (PAT) for 5,000 req/hr.`
        };
    }

    if (status === 401) {
        return {
            status: 401,
            message: "GitHub token is invalid or expired."
        };
    }

    if (status === 403 && (action === "unstar" || action === "star")) {
        return {
            status: 403,
            message:
                "Permission denied. Ensure your PAT has `public_repo`/`repo` (classic) or `Starring: Read and write` (fine-grained) scope."
        };
    }

    if (status === 404 && action === "user") {
        return {
            status: 404,
            message: `GitHub user "${username}" was not found.`
        };
    }

    if (status >= 400 && status < 500) {
        return {
            status,
            message: err?.message || "GitHub API request failed."
        };
    }

    return {
        status: 502,
        message: err?.message || "Unexpected error communicating with GitHub."
    };
}

/**
 * Create the HTTP server for the GitHub Stars Housekeeper web app.
 * @param {object} [options]
 * @returns {http.Server}
 */
export function createAppServer({
    defaultToken = "",
    defaultBaseUrl = "",
    createStarsApi = (opts) => new StarsAPI(opts),
    cacheTtlMs = 10 * 60 * 1000,
    publicDir = path.join(__dirname, "public")
} = {}) {
    const resolvedPublicDir = path.resolve(publicDir);
    const cache = new Map();

    function resolveAuth(req) {
        const headerToken = req.headers["x-github-token"];
        const headerBaseUrl = req.headers["x-github-base-url"];
        const token = typeof headerToken === "string" && headerToken.trim()
            ? headerToken.trim()
            : defaultToken;
        const baseUrl = typeof headerBaseUrl === "string" && headerBaseUrl.trim()
            ? headerBaseUrl.trim()
            : defaultBaseUrl;
        return { token, baseUrl };
    }

    function getCacheKey({ mode, username, token, baseUrl }) {
        const tokenHash = hashToken(token);
        const baseKey = baseUrl || "github.com";
        if (mode === "auth") {
            return `auth:${tokenHash}:${baseKey}`;
        }
        return `user:${username.toLowerCase()}:${tokenHash}:${baseKey}`;
    }

    function removeRepoFromCache(token, baseUrl, owner, repo) {
        const tokenHash = hashToken(token);
        const targetFullName = `${owner}/${repo}`.toLowerCase();
        for (const [key, entry] of cache.entries()) {
            if (key.includes(`:${tokenHash}:`) && Array.isArray(entry.repos)) {
                entry.repos = entry.repos.filter(
                    (item) => (item.full_name || "").toLowerCase() !== targetFullName
                );
            }
        }
    }

    function clearCacheForToken(token) {
        const tokenHash = hashToken(token);
        for (const key of cache.keys()) {
            if (key.includes(`:${tokenHash}:`)) {
                cache.delete(key);
            }
        }
    }

    async function serveStatic(reqPath, res) {
        const cleanPath = reqPath === "/" ? "/index.html" : reqPath;
        let decodedPath;
        try {
            decodedPath = decodeURIComponent(cleanPath);
        } catch {
            res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Bad Request");
            return;
        }

        const relativePath = decodedPath.replace(/^\/+/, "");
        const filePath = path.resolve(resolvedPublicDir, relativePath);
        const rel = path.relative(resolvedPublicDir, filePath);

        if (rel.startsWith("..") || path.isAbsolute(rel)) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Forbidden");
            return;
        }

        try {
            const stat = await fsp.stat(filePath);
            if (!stat.isFile()) {
                res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("Not Found");
                return;
            }
            const ext = path.extname(filePath).toLowerCase();
            const contentType = MIME_TYPES[ext] || "application/octet-stream";
            const content = await fsp.readFile(filePath);
            res.writeHead(200, { "Content-Type": contentType });
            res.end(content);
        } catch (err) {
            if (err?.code === "ENOENT") {
                res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("Not Found");
                return;
            }
            res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Internal Server Error");
        }
    }

    return http.createServer(async (req, res) => {
        const method = (req.method || "GET").toUpperCase();
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const pathname = url.pathname;

        try {
            if (method === "GET" && pathname === "/api/config") {
                sendJson(res, 200, {
                    hasServerToken: Boolean(defaultToken),
                    hasBaseUrl: Boolean(defaultBaseUrl)
                });
                return;
            }

            if (method === "GET" && pathname === "/api/me") {
                const { token, baseUrl } = resolveAuth(req);
                if (!token) {
                    sendJson(res, 200, { authenticated: false });
                    return;
                }
                const api = createStarsApi({ pat: token, baseUrl: baseUrl || undefined });
                try {
                    const user = await api.me();
                    sendJson(res, 200, {
                        authenticated: true,
                        login: user.login,
                        name: user.name || null,
                        avatar_url: user.avatar_url || "",
                        html_url: user.html_url || ""
                    });
                } catch (err) {
                    const mapped = mapGitHubError(err, { action: "me" });
                    sendJson(res, mapped.status, { error: mapped.message });
                }
                return;
            }

            if (method === "GET" && pathname === "/api/stars") {
                const { token, baseUrl } = resolveAuth(req);
                const username = (url.searchParams.get("username") || "").trim();
                const refreshParam = url.searchParams.get("refresh");
                const forceRefresh = refreshParam === "1" || refreshParam === "true";

                if (!username && !token) {
                    sendJson(res, 401, {
                        error: "Provide a GitHub token (GITHUB_TOKEN env or PAT) or a public GitHub username."
                    });
                    return;
                }

                const mode = username ? "user" : "auth";
                const cacheKey = getCacheKey({ mode, username, token, baseUrl });
                const now = Date.now();
                const cachedEntry = !forceRefresh ? cache.get(cacheKey) : null;

                let entry;
                let fromCache = false;

                if (cachedEntry && cachedEntry.expiresAt > now) {
                    entry = cachedEntry;
                    fromCache = true;
                } else {
                    const api = createStarsApi({
                        pat: token || undefined,
                        baseUrl: baseUrl || undefined
                    });

                    try {
                        let authenticatedLogin = null;
                        if (token) {
                            const me = await api.me();
                            authenticatedLogin = me?.login || null;
                        }

                        const { repos, rateLimit } = await api.listStarred({
                            username: username || undefined
                        });

                        const targetUser = username || authenticatedLogin || "";
                        entry = {
                            repos,
                            rateLimit,
                            targetUser,
                            authenticatedLogin,
                            mode,
                            fetchedAt: new Date(now).toISOString(),
                            expiresAt: now + cacheTtlMs
                        };
                        cache.set(cacheKey, entry);
                    } catch (err) {
                        const mapped = mapGitHubError(err, {
                            action: username ? "user" : "read",
                            username
                        });
                        sendJson(res, mapped.status, { error: mapped.message });
                        return;
                    }
                }

                const canUnstar = Boolean(
                    token &&
                    (!username ||
                        (entry.authenticatedLogin &&
                            username.toLowerCase() === entry.authenticatedLogin.toLowerCase()))
                );

                const { owners, summary } = groupStarsByOwner(entry.repos);
                sendJson(res, 200, {
                    mode: entry.mode,
                    targetUser: entry.targetUser,
                    canUnstar,
                    fetchedAt: entry.fetchedAt,
                    cached: fromCache,
                    rateLimit: entry.rateLimit,
                    summary,
                    owners
                });
                return;
            }

            if (method === "POST" && pathname === "/api/stars/bulk-unstar") {
                const { token, baseUrl } = resolveAuth(req);
                if (!token) {
                    sendJson(res, 401, { error: "A GitHub token is required to unstar repositories." });
                    return;
                }

                let body;
                try {
                    body = await readJsonBody(req);
                } catch (err) {
                    sendJson(res, err.status || 400, { error: err.message });
                    return;
                }

                const repos = body?.repos;
                if (!Array.isArray(repos) || repos.length === 0) {
                    sendJson(res, 400, { error: "Request body must include a non-empty `repos` array." });
                    return;
                }

                const api = createStarsApi({ pat: token, baseUrl: baseUrl || undefined });
                const unstarred = [];
                const failed = [];
                const batchSize = 3;

                for (let i = 0; i < repos.length; i += batchSize) {
                    const batch = repos.slice(i, i + batchSize);
                    await Promise.all(
                        batch.map(async (item) => {
                            const owner = typeof item?.owner === "string" ? item.owner.trim() : "";
                            const repo = typeof item?.repo === "string" ? item.repo.trim() : "";
                            if (!owner || !repo) {
                                failed.push({ owner, repo, error: "Missing owner or repo name." });
                                return;
                            }
                            try {
                                await api.unstar(owner, repo);
                                removeRepoFromCache(token, baseUrl, owner, repo);
                                unstarred.push({ owner, repo });
                            } catch (err) {
                                const mapped = mapGitHubError(err, { action: "unstar" });
                                failed.push({ owner, repo, error: mapped.message });
                            }
                        })
                    );
                }

                sendJson(res, 200, { unstarred, failed });
                return;
            }

            const starMatch = pathname.match(/^\/api\/stars\/([^/]+)\/([^/]+)$/);
            if (starMatch && (method === "DELETE" || method === "PUT")) {
                const { token, baseUrl } = resolveAuth(req);
                if (!token) {
                    sendJson(res, 401, {
                        error: "A GitHub token is required to modify starred repositories."
                    });
                    return;
                }

                let owner;
                let repo;
                try {
                    owner = decodeURIComponent(starMatch[1]);
                    repo = decodeURIComponent(starMatch[2]);
                } catch {
                    sendJson(res, 400, { error: "Invalid owner or repository path segment." });
                    return;
                }

                const api = createStarsApi({ pat: token, baseUrl: baseUrl || undefined });

                if (method === "DELETE") {
                    try {
                        await api.unstar(owner, repo);
                        removeRepoFromCache(token, baseUrl, owner, repo);
                        sendJson(res, 200, { ok: true, owner, repo, action: "unstarred" });
                    } catch (err) {
                        const mapped = mapGitHubError(err, { action: "unstar" });
                        sendJson(res, mapped.status, { error: mapped.message });
                    }
                    return;
                }

                try {
                    await api.star(owner, repo);
                    clearCacheForToken(token);
                    sendJson(res, 200, { ok: true, owner, repo, action: "starred" });
                } catch (err) {
                    const mapped = mapGitHubError(err, { action: "star" });
                    sendJson(res, mapped.status, { error: mapped.message });
                }
                return;
            }

            if (pathname.startsWith("/api/")) {
                sendJson(res, 404, { error: "API route not found." });
                return;
            }

            if (method === "GET" || method === "HEAD") {
                await serveStatic(pathname, res);
                return;
            }

            res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Method Not Allowed");
        } catch (err) {
            sendJson(res, 500, { error: err?.message || "Internal Server Error" });
        }
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    loadDotEnv();
    const port = Number(process.env.PORT) || 3000;
    const host = process.env.HOST || "127.0.0.1";
    const server = createAppServer({
        defaultToken: process.env.GITHUB_TOKEN || "",
        defaultBaseUrl: process.env.GITHUB_BASE_URL || ""
    });
    server.listen(port, host, () => {
        console.log(`GitHub Stars Housekeeper listening at http://${host}:${port}`);
    });
}
