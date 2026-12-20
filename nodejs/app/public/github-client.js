import {
    STAR_ACCEPT_HEADER,
    parseLastPage,
    normalizeStarItem,
    groupStarsByOwner,
    extractRateLimit
} from "./stars-core.js";

const DEFAULT_API_BASE = "https://api.github.com";

function buildHeaders(token, accept = "application/vnd.github+json") {
    const headers = {
        Accept: accept,
        "X-GitHub-Api-Version": "2022-11-28"
    };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
}

function throwMappedError(res, body, { action = "read", username = "" } = {}) {
    const status = res?.status || 500;
    const remaining = res?.headers?.get?.("x-ratelimit-remaining");
    const resetHeader = res?.headers?.get?.("x-ratelimit-reset");

    if (status === 403 && String(remaining) === "0") {
        const resetTime = resetHeader
            ? new Date(Number(resetHeader) * 1000).toLocaleTimeString()
            : "soon";
        const err = new Error(
            `GitHub API rate limit exceeded (resets at ${resetTime}). Provide a Personal Access Token (PAT) for 5,000 req/hr.`
        );
        err.status = 429;
        throw err;
    }

    if (status === 401) {
        const err = new Error("GitHub token is invalid or expired.");
        err.status = 401;
        throw err;
    }

    if (status === 403 && (action === "unstar" || action === "star")) {
        const err = new Error(
            "Permission denied. Ensure your PAT has `public_repo`/`repo` (classic) or `Starring: Read and write` (fine-grained) scope."
        );
        err.status = 403;
        throw err;
    }

    if (status === 404 && action === "user") {
        const err = new Error(`GitHub user "${username}" was not found.`);
        err.status = 404;
        throw err;
    }

    const err = new Error(body?.message || `GitHub API request failed (HTTP ${status}).`);
    err.status = status;
    throw err;
}

async function readJsonSafe(res) {
    try {
        return await res.json();
    } catch {
        return null;
    }
}

/**
 * Create a browser-compatible direct GitHub REST API client for static/GitHub Pages mode.
 * @param {object} [options]
 */
export function createDirectGitHubClient({
    fetchImpl = globalThis.fetch.bind(globalThis),
    apiBase = DEFAULT_API_BASE,
    cacheTtlMs = 10 * 60 * 1000
} = {}) {
    const base = apiBase.replace(/\/+$/, "");
    const cache = new Map();

    async function requestJson(url, { token = "", accept, action = "read", username = "" } = {}) {
        const res = await fetchImpl(url, {
            method: "GET",
            headers: buildHeaders(token, accept)
        });
        const body = await readJsonSafe(res);
        if (!res.ok) {
            throwMappedError(res, body, { action, username });
        }
        return { res, body };
    }

    function removeRepoFromCache(owner, repo) {
        const targetFullName = `${owner}/${repo}`.toLowerCase();
        for (const entry of cache.values()) {
            if (Array.isArray(entry.repos)) {
                entry.repos = entry.repos.filter(
                    (item) => (item.full_name || "").toLowerCase() !== targetFullName
                );
            }
        }
    }

    return {
        async fetchStars({
            token = "",
            username = "",
            refresh = false,
            perPage = 100,
            concurrency = 4
        } = {}) {
            const cleanToken = token.trim();
            const cleanUser = username.trim();

            if (!cleanUser && !cleanToken) {
                const err = new Error("Provide a GitHub Personal Access Token or a public GitHub username.");
                err.status = 401;
                throw err;
            }

            const mode = cleanUser ? "user" : "auth";
            const cacheKey = mode === "auth" ? "auth" : `user:${cleanUser.toLowerCase()}`;
            const now = Date.now();
            const cachedEntry = !refresh ? cache.get(cacheKey) : null;

            let entry;
            let fromCache = false;

            if (cachedEntry && cachedEntry.expiresAt > now && cachedEntry.tokenMatch === cleanToken) {
                entry = cachedEntry;
                fromCache = true;
            } else {
                let authenticatedLogin = null;
                if (cleanToken) {
                    const { body: me } = await requestJson(`${base}/user`, {
                        token: cleanToken,
                        action: "me"
                    });
                    authenticatedLogin = me?.login || null;
                }

                const buildPageUrl = (page) => {
                    if (cleanUser) {
                        return `${base}/users/${encodeURIComponent(cleanUser)}/starred?per_page=${perPage}&page=${page}`;
                    }
                    return `${base}/user/starred?per_page=${perPage}&page=${page}`;
                };

                const fetchPage = (page) =>
                    requestJson(buildPageUrl(page), {
                        token: cleanToken,
                        accept: STAR_ACCEPT_HEADER,
                        action: cleanUser ? "user" : "read",
                        username: cleanUser
                    });

                const first = await fetchPage(1);
                const firstData = Array.isArray(first.body) ? first.body : [];
                let rateLimit = extractRateLimit(first.res.headers);
                const lastPage = parseLastPage(first.res.headers?.get?.("link"));

                const pages = [firstData];

                if (lastPage && lastPage > 1) {
                    const pageNumbers = [];
                    for (let p = 2; p <= lastPage; p += 1) {
                        pageNumbers.push(p);
                    }
                    const batchSize = Math.max(1, concurrency);
                    for (let i = 0; i < pageNumbers.length; i += batchSize) {
                        const batch = pageNumbers.slice(i, i + batchSize);
                        const responses = await Promise.all(batch.map((p) => fetchPage(p)));
                        for (const { res, body } of responses) {
                            pages.push(Array.isArray(body) ? body : []);
                            const rl = extractRateLimit(res.headers);
                            if (rl) rateLimit = rl;
                        }
                    }
                } else if (lastPage === null && firstData.length === perPage) {
                    let page = 2;
                    while (true) {
                        const { res, body } = await fetchPage(page);
                        const data = Array.isArray(body) ? body : [];
                        const rl = extractRateLimit(res.headers);
                        if (rl) rateLimit = rl;
                        pages.push(data);
                        if (data.length < perPage) break;
                        page += 1;
                    }
                }

                const repos = pages.flat().map(normalizeStarItem);
                entry = {
                    repos,
                    rateLimit,
                    targetUser: cleanUser || authenticatedLogin || "",
                    authenticatedLogin,
                    mode,
                    tokenMatch: cleanToken,
                    fetchedAt: new Date(now).toISOString(),
                    expiresAt: now + cacheTtlMs
                };
                cache.set(cacheKey, entry);
            }

            const canUnstar = Boolean(
                cleanToken &&
                    (!cleanUser ||
                        (entry.authenticatedLogin &&
                            cleanUser.toLowerCase() === entry.authenticatedLogin.toLowerCase()))
            );

            const { owners, summary } = groupStarsByOwner(entry.repos);
            return {
                mode: entry.mode,
                targetUser: entry.targetUser,
                canUnstar,
                fetchedAt: entry.fetchedAt,
                cached: fromCache,
                rateLimit: entry.rateLimit,
                summary,
                owners
            };
        },

        async unstar({ token, owner, repo }) {
            const cleanToken = (token || "").trim();
            if (!cleanToken) {
                const err = new Error("A GitHub token is required to unstar repositories.");
                err.status = 401;
                throw err;
            }
            const res = await fetchImpl(
                `${base}/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
                {
                    method: "DELETE",
                    headers: buildHeaders(cleanToken)
                }
            );
            if (!res.ok) {
                const body = await readJsonSafe(res);
                throwMappedError(res, body, { action: "unstar" });
            }
            removeRepoFromCache(owner, repo);
            return { ok: true, owner, repo, action: "unstarred" };
        },

        async star({ token, owner, repo }) {
            const cleanToken = (token || "").trim();
            if (!cleanToken) {
                const err = new Error("A GitHub token is required to star repositories.");
                err.status = 401;
                throw err;
            }
            const res = await fetchImpl(
                `${base}/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
                {
                    method: "PUT",
                    headers: buildHeaders(cleanToken)
                }
            );
            if (!res.ok) {
                const body = await readJsonSafe(res);
                throwMappedError(res, body, { action: "star" });
            }
            cache.clear();
            return { ok: true, owner, repo, action: "starred" };
        },

        async bulkUnstar({ token, repos, concurrency = 3 }) {
            const cleanToken = (token || "").trim();
            if (!cleanToken) {
                const err = new Error("A GitHub token is required to unstar repositories.");
                err.status = 401;
                throw err;
            }
            if (!Array.isArray(repos) || repos.length === 0) {
                const err = new Error("Must provide a non-empty `repos` array.");
                err.status = 400;
                throw err;
            }

            const unstarred = [];
            const failed = [];
            const batchSize = Math.max(1, concurrency);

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
                            await this.unstar({ token: cleanToken, owner, repo });
                            unstarred.push({ owner, repo });
                        } catch (err) {
                            failed.push({ owner, repo, error: err.message });
                        }
                    })
                );
            }

            return { unstarred, failed };
        }
    };
}
