import API from "../rest.js";

const STAR_ACCEPT_HEADER = "application/vnd.github.star+json";
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Parse the last page number from a GitHub `Link` header.
 * @param {string|null|undefined} linkHeader
 * @returns {number|null}
 */
export function parseLastPage(linkHeader) {
    if (!linkHeader || typeof linkHeader !== "string") {
        return null;
    }
    const match = linkHeader.match(/<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/i);
    if (!match) {
        return null;
    }
    const page = Number.parseInt(match[1], 10);
    return Number.isFinite(page) && page > 0 ? page : null;
}

/**
 * Normalize a starred repository entry from `application/vnd.github.star+json`
 * or a standard GitHub repository object into a compact, consistent structure.
 * @param {object} item
 * @returns {object}
 */
export function normalizeStarItem(item) {
    const isWrapped = item && typeof item === "object" && item.repo && typeof item.repo === "object";
    const repo = isWrapped ? item.repo : item || {};
    const starredAt = isWrapped ? (item.starred_at ?? null) : (repo.starred_at ?? null);
    const owner = repo.owner || {};

    return {
        id: repo.id ?? null,
        name: repo.name || "",
        full_name: repo.full_name || (owner.login && repo.name ? `${owner.login}/${repo.name}` : ""),
        html_url: repo.html_url || "",
        description: repo.description || "",
        language: repo.language || null,
        topics: Array.isArray(repo.topics) ? repo.topics : [],
        stargazers_count: Number(repo.stargazers_count) || 0,
        forks_count: Number(repo.forks_count) || 0,
        open_issues_count: Number(repo.open_issues_count) || 0,
        archived: Boolean(repo.archived),
        disabled: Boolean(repo.disabled),
        fork: Boolean(repo.fork),
        private: Boolean(repo.private),
        license: repo.license?.spdx_id || repo.license?.name || null,
        created_at: repo.created_at || null,
        updated_at: repo.updated_at || null,
        pushed_at: repo.pushed_at || null,
        starred_at: starredAt,
        owner: {
            id: owner.id ?? null,
            login: owner.login || "unknown",
            avatar_url: owner.avatar_url || "",
            html_url: owner.html_url || "",
            type: owner.type || "User"
        }
    };
}

function toTimestamp(iso) {
    if (!iso) return null;
    const ts = Date.parse(iso);
    return Number.isFinite(ts) ? ts : null;
}

/**
 * Group normalized starred repositories by owner (User or Organization/team).
 * @param {Array<object>} repos
 * @param {{ staleDays?: number, now?: number }} [options]
 * @returns {{ owners: Array<object>, summary: object }}
 */
export function groupStarsByOwner(repos, { staleDays = 365, now = Date.now() } = {}) {
    const staleCutoff = now - staleDays * MS_PER_DAY;
    const ownerMap = new Map();
    const globalLanguages = new Map();

    let archivedRepos = 0;
    let staleRepos = 0;
    let forkRepos = 0;

    for (const rawRepo of repos || []) {
        const ownerInfo = rawRepo.owner || { login: "unknown", type: "User" };
        const key = (ownerInfo.login || "unknown").toLowerCase();
        const pushedTs = toTimestamp(rawRepo.pushed_at);
        const isStale = pushedTs !== null ? pushedTs < staleCutoff : false;

        if (rawRepo.archived) archivedRepos += 1;
        if (isStale) staleRepos += 1;
        if (rawRepo.fork) forkRepos += 1;

        if (rawRepo.language) {
            globalLanguages.set(rawRepo.language, (globalLanguages.get(rawRepo.language) || 0) + 1);
        }

        const repoEntry = { ...rawRepo, isStale };

        let group = ownerMap.get(key);
        if (!group) {
            group = {
                login: ownerInfo.login || "unknown",
                id: ownerInfo.id ?? null,
                avatar_url: ownerInfo.avatar_url || "",
                html_url: ownerInfo.html_url || "",
                type: ownerInfo.type || "User",
                repoCount: 0,
                archivedCount: 0,
                staleCount: 0,
                forkCount: 0,
                privateCount: 0,
                languageCounts: new Map(),
                latestStarredAt: null,
                earliestStarredAt: null,
                latestPushedAt: null,
                oldestPushedAt: null,
                totalStargazers: 0,
                repos: []
            };
            ownerMap.set(key, group);
        }

        group.repoCount += 1;
        if (rawRepo.archived) group.archivedCount += 1;
        if (isStale) group.staleCount += 1;
        if (rawRepo.fork) group.forkCount += 1;
        if (rawRepo.private) group.privateCount += 1;
        group.totalStargazers += Number(rawRepo.stargazers_count) || 0;

        if (rawRepo.language) {
            group.languageCounts.set(
                rawRepo.language,
                (group.languageCounts.get(rawRepo.language) || 0) + 1
            );
        }

        if (rawRepo.starred_at) {
            if (!group.latestStarredAt || rawRepo.starred_at > group.latestStarredAt) {
                group.latestStarredAt = rawRepo.starred_at;
            }
            if (!group.earliestStarredAt || rawRepo.starred_at < group.earliestStarredAt) {
                group.earliestStarredAt = rawRepo.starred_at;
            }
        }

        if (rawRepo.pushed_at) {
            if (!group.latestPushedAt || rawRepo.pushed_at > group.latestPushedAt) {
                group.latestPushedAt = rawRepo.pushed_at;
            }
            if (!group.oldestPushedAt || rawRepo.pushed_at < group.oldestPushedAt) {
                group.oldestPushedAt = rawRepo.pushed_at;
            }
        }

        group.repos.push(repoEntry);
    }

    const owners = [];
    let userCount = 0;
    let orgCount = 0;

    for (const group of ownerMap.values()) {
        if (group.type === "Organization") {
            orgCount += 1;
        } else {
            userCount += 1;
        }

        group.repos.sort((a, b) => {
            if (a.starred_at && b.starred_at && a.starred_at !== b.starred_at) {
                return b.starred_at.localeCompare(a.starred_at);
            }
            if (a.starred_at && !b.starred_at) return -1;
            if (!a.starred_at && b.starred_at) return 1;
            return (a.name || "").localeCompare(b.name || "");
        });

        const languages = Array.from(group.languageCounts.entries())
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([name]) => name);

        const { languageCounts: _omit, ...rest } = group;
        owners.push({
            ...rest,
            languages
        });
    }

    owners.sort((a, b) => {
        if (b.repoCount !== a.repoCount) return b.repoCount - a.repoCount;
        if (a.latestStarredAt && b.latestStarredAt && a.latestStarredAt !== b.latestStarredAt) {
            return b.latestStarredAt.localeCompare(a.latestStarredAt);
        }
        return a.login.localeCompare(b.login);
    });

    const languages = Array.from(globalLanguages.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, count]) => ({ name, count }));

    return {
        owners,
        summary: {
            totalRepos: (repos || []).length,
            totalOwners: owners.length,
            userCount,
            orgCount,
            archivedRepos,
            staleRepos,
            forkRepos,
            languages
        }
    };
}

function extractRateLimit(headers) {
    if (!headers || typeof headers !== "object") return null;
    const limit = headers["x-ratelimit-limit"];
    const remaining = headers["x-ratelimit-remaining"];
    const reset = headers["x-ratelimit-reset"];
    if (limit === undefined && remaining === undefined && reset === undefined) {
        return null;
    }
    return {
        limit: limit !== undefined ? Number(limit) : null,
        remaining: remaining !== undefined ? Number(remaining) : null,
        reset: reset !== undefined ? Number(reset) : null
    };
}

export class StarsAPI extends API {
    /**
     * Fetch all starred repositories for a specific username or the authenticated user.
     * @param {{ username?: string, perPage?: number, concurrency?: number }} [options]
     * @returns {Promise<{ repos: Array<object>, rateLimit: object|null }>}
     */
    async listStarred({ username, perPage = 100, concurrency = 4 } = {}) {
        const headers = { accept: STAR_ACCEPT_HEADER };
        const fetchPage = async (page) => {
            if (username) {
                return this.client.activity.listReposStarredByUser({
                    username,
                    per_page: perPage,
                    page,
                    headers
                });
            }
            return this.client.activity.listReposStarredByAuthenticatedUser({
                per_page: perPage,
                page,
                headers
            });
        };

        const firstResponse = await fetchPage(1);
        const firstData = Array.isArray(firstResponse?.data) ? firstResponse.data : [];
        let rateLimit = extractRateLimit(firstResponse?.headers);
        const lastPage = parseLastPage(firstResponse?.headers?.link);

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
                for (const res of responses) {
                    pages.push(Array.isArray(res?.data) ? res.data : []);
                    const rl = extractRateLimit(res?.headers);
                    if (rl) rateLimit = rl;
                }
            }
        } else if (lastPage === null && firstData.length === perPage) {
            let page = 2;
            while (true) {
                const res = await fetchPage(page);
                const data = Array.isArray(res?.data) ? res.data : [];
                const rl = extractRateLimit(res?.headers);
                if (rl) rateLimit = rl;
                pages.push(data);
                if (data.length < perPage) break;
                page += 1;
            }
        }

        const repos = pages.flat().map(normalizeStarItem);
        return { repos, rateLimit };
    }

    async unstar(owner, repo) {
        await this.client.activity.unstarRepoForAuthenticatedUser({ owner, repo });
    }

    async star(owner, repo) {
        await this.client.activity.starRepoForAuthenticatedUser({ owner, repo });
    }
}
