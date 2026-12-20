import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { parseLastPage, normalizeStarItem, groupStarsByOwner, StarsAPI } from "../stars.js";
import { createAppServer } from "../server.js";
import { createDirectGitHubClient } from "../public/github-client.js";

describe("parseLastPage", () => {
    it("extracts last page number from GitHub Link header", () => {
        const header =
            '<https://api.github.com/user/123/starred?per_page=100&page=2>; rel="next", ' +
            '<https://api.github.com/user/123/starred?per_page=100&page=8>; rel="last"';
        assert.equal(parseLastPage(header), 8);
    });

    it("returns null when rel=last is missing or header is empty", () => {
        assert.equal(
            parseLastPage('<https://api.github.com/user/123/starred?page=1>; rel="prev"'),
            null
        );
        assert.equal(parseLastPage(""), null);
        assert.equal(parseLastPage(null), null);
    });
});

describe("normalizeStarItem", () => {
    it("normalizes application/vnd.github.star+json wrapper", () => {
        const normalized = normalizeStarItem({
            starred_at: "2026-01-15T10:00:00Z",
            repo: {
                id: 42,
                name: "go-ora",
                full_name: "sijms/go-ora",
                html_url: "https://github.com/sijms/go-ora",
                description: "Pure go oracle client",
                language: "Go",
                topics: ["go", "oracle"],
                stargazers_count: 996,
                forks_count: 244,
                open_issues_count: 72,
                archived: false,
                disabled: false,
                fork: false,
                private: false,
                license: { spdx_id: "MIT", name: "MIT License" },
                created_at: "2020-09-06T16:24:49Z",
                updated_at: "2026-12-17T05:59:00Z",
                pushed_at: "2026-12-18T16:02:39Z",
                owner: {
                    id: 96,
                    login: "sijms",
                    avatar_url: "https://avatars.githubusercontent.com/u/96?v=4",
                    html_url: "https://github.com/sijms",
                    type: "User"
                }
            }
        });

        assert.equal(normalized.full_name, "sijms/go-ora");
        assert.equal(normalized.starred_at, "2026-01-15T10:00:00Z");
        assert.equal(normalized.license, "MIT");
        assert.equal(normalized.owner.login, "sijms");
        assert.equal(normalized.owner.type, "User");
    });

    it("normalizes plain repository object", () => {
        const normalized = normalizeStarItem({
            id: 7,
            name: "octokit.js",
            full_name: "octokit/octokit.js",
            owner: { login: "octokit", type: "Organization" }
        });
        assert.equal(normalized.full_name, "octokit/octokit.js");
        assert.equal(normalized.starred_at, null);
        assert.equal(normalized.owner.type, "Organization");
    });
});

describe("groupStarsByOwner", () => {
    it("groups repos by owner, computes counts, languages, and sorts properly", () => {
        const now = Date.parse("2026-12-19T00:00:00Z");
        const repos = [
            normalizeStarItem({
                starred_at: "2026-10-01T00:00:00Z",
                repo: {
                    id: 1,
                    name: "repo-a",
                    full_name: "OrgOne/repo-a",
                    language: "TypeScript",
                    archived: true,
                    fork: false,
                    pushed_at: "2024-01-01T00:00:00Z",
                    stargazers_count: 100,
                    owner: { id: 10, login: "OrgOne", type: "Organization" }
                }
            }),
            normalizeStarItem({
                starred_at: "2026-11-01T00:00:00Z",
                repo: {
                    id: 2,
                    name: "repo-b",
                    full_name: "orgone/repo-b",
                    language: "JavaScript",
                    archived: false,
                    fork: true,
                    pushed_at: "2026-12-01T00:00:00Z",
                    stargazers_count: 50,
                    owner: { id: 10, login: "OrgOne", type: "Organization" }
                }
            }),
            normalizeStarItem({
                starred_at: "2026-12-01T00:00:00Z",
                repo: {
                    id: 3,
                    name: "solo",
                    full_name: "alice/solo",
                    language: "TypeScript",
                    archived: false,
                    fork: false,
                    pushed_at: "2026-12-10T00:00:00Z",
                    stargazers_count: 10,
                    owner: { id: 20, login: "alice", type: "User" }
                }
            })
        ];

        const { owners, summary } = groupStarsByOwner(repos, { staleDays: 365, now });

        assert.equal(summary.totalRepos, 3);
        assert.equal(summary.totalOwners, 2);
        assert.equal(summary.orgCount, 1);
        assert.equal(summary.userCount, 1);
        assert.equal(summary.archivedRepos, 1);
        assert.equal(summary.staleRepos, 1);
        assert.equal(summary.forkRepos, 1);
        assert.deepEqual(summary.languages, [
            { name: "TypeScript", count: 2 },
            { name: "JavaScript", count: 1 }
        ]);

        assert.equal(owners[0].login, "OrgOne");
        assert.equal(owners[0].repoCount, 2);
        assert.equal(owners[0].archivedCount, 1);
        assert.equal(owners[0].staleCount, 1);
        assert.equal(owners[0].forkCount, 1);
        assert.equal(owners[0].repos[0].name, "repo-b"); // newer starred_at first
        assert.equal(owners[1].login, "alice");
    });

    it("handles empty list", () => {
        const { owners, summary } = groupStarsByOwner([]);
        assert.deepEqual(owners, []);
        assert.equal(summary.totalRepos, 0);
        assert.equal(summary.totalOwners, 0);
    });
});

describe("StarsAPI.listStarred", () => {
    it("paginates concurrently using Link header and parses rate limit", async () => {
        const api = new StarsAPI();
        const calledPages = [];
        api.client = {
            activity: {
                listReposStarredByUser: async ({ page }) => {
                    calledPages.push(page);
                    if (page === 1) {
                        return {
                            data: [{ id: 1, name: "r1", full_name: "u1/r1", owner: { login: "u1", type: "User" } }],
                            headers: {
                                link: '<https://api.github.com/users/test/starred?page=3>; rel="last"',
                                "x-ratelimit-limit": "60",
                                "x-ratelimit-remaining": "57",
                                "x-ratelimit-reset": "1700000000"
                            }
                        };
                    }
                    return {
                        data: [
                            {
                                id: page,
                                name: `r${page}`,
                                full_name: `u1/r${page}`,
                                owner: { login: "u1", type: "User" }
                            }
                        ],
                        headers: {
                            "x-ratelimit-limit": "60",
                            "x-ratelimit-remaining": String(58 - page),
                            "x-ratelimit-reset": "1700000000"
                        }
                    };
                }
            }
        };

        const result = await api.listStarred({ username: "test", perPage: 1, concurrency: 2 });
        assert.deepEqual(calledPages.sort((a, b) => a - b), [1, 2, 3]);
        assert.equal(result.repos.length, 3);
        assert.equal(result.repos[2].name, "r3");
        assert.equal(result.rateLimit.limit, 60);
        assert.equal(result.rateLimit.remaining, 55);
    });
});

async function startTestServer(options) {
    const server = createAppServer(options);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    return {
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`
    };
}

describe("HTTP server integration", () => {
    it("serves static files, caches stars, supports unstar/re-star/bulk-unstar, and blocks traversal", async () => {
        let listCalls = 0;
        const unstarredCalls = [];
        const starredCalls = [];

        const makeMockApi = () => ({
            me: async () => ({
                login: "davidkhala",
                name: "David",
                avatar_url: "https://example.com/a.png",
                html_url: "https://github.com/davidkhala"
            }),
            listStarred: async ({ username }) => {
                listCalls += 1;
                return {
                    repos: [
                        normalizeStarItem({
                            starred_at: "2026-12-01T00:00:00Z",
                            repo: {
                                id: 1,
                                name: "repo.js",
                                full_name: "octo/repo.js",
                                html_url: "https://github.com/octo/repo.js",
                                owner: { id: 11, login: "octo", type: "Organization" }
                            }
                        }),
                        normalizeStarItem({
                            starred_at: "2026-11-01T00:00:00Z",
                            repo: {
                                id: 2,
                                name: "fail-repo",
                                full_name: "octo/fail-repo",
                                html_url: "https://github.com/octo/fail-repo",
                                owner: { id: 11, login: "octo", type: "Organization" }
                            }
                        }),
                        normalizeStarItem({
                            starred_at: "2026-10-01T00:00:00Z",
                            repo: {
                                id: 3,
                                name: "keep-repo",
                                full_name: `${username || "alice"}/keep-repo`,
                                html_url: "https://github.com/alice/keep-repo",
                                owner: { id: 12, login: username || "alice", type: "User" }
                            }
                        })
                    ],
                    rateLimit: { limit: 5000, remaining: 4999, reset: 1700000000 }
                };
            },
            unstar: async (owner, repo) => {
                if (repo === "fail-repo") {
                    const err = new Error("Forbidden");
                    err.status = 403;
                    throw err;
                }
                unstarredCalls.push(`${owner}/${repo}`);
            },
            star: async (owner, repo) => {
                starredCalls.push(`${owner}/${repo}`);
            }
        });

        const { server, baseUrl } = await startTestServer({
            createStarsApi: makeMockApi
        });

        try {
            // 1. GET / serves HTML
            const htmlRes = await fetch(`${baseUrl}/`);
            assert.equal(htmlRes.status, 200);
            const html = await htmlRes.text();
            assert.match(html, /GitHub Stars Housekeeper/);

            // 2. GET /api/config
            const cfgRes = await fetch(`${baseUrl}/api/config`);
            assert.equal(cfgRes.status, 200);
            assert.deepEqual(await cfgRes.json(), { hasServerToken: false, hasBaseUrl: false });

            // 3. GET /api/stars without token or username -> 401
            const unauthRes = await fetch(`${baseUrl}/api/stars`);
            assert.equal(unauthRes.status, 401);

            // 4. GET /api/stars?username=alice -> cached, canUnstar: false
            const userRes1 = await fetch(`${baseUrl}/api/stars?username=alice`);
            assert.equal(userRes1.status, 200);
            const userBody1 = await userRes1.json();
            assert.equal(userBody1.canUnstar, false);
            assert.equal(userBody1.cached, false);
            assert.equal(userBody1.summary.totalRepos, 3);
            assert.equal(listCalls, 1);

            const userRes2 = await fetch(`${baseUrl}/api/stars?username=alice`);
            const userBody2 = await userRes2.json();
            assert.equal(userBody2.cached, true);
            assert.equal(listCalls, 1);

            // refresh=1 bypasses cache
            const userRes3 = await fetch(`${baseUrl}/api/stars?username=alice&refresh=1`);
            const userBody3 = await userRes3.json();
            assert.equal(userBody3.cached, false);
            assert.equal(listCalls, 2);

            // 5. GET /api/stars with token -> canUnstar: true
            const authRes = await fetch(`${baseUrl}/api/stars`, {
                headers: { "X-GitHub-Token": "test-pat-123" }
            });
            assert.equal(authRes.status, 200);
            const authBody = await authRes.json();
            assert.equal(authBody.canUnstar, true);
            assert.equal(authBody.targetUser, "davidkhala");

            // 6. DELETE /api/stars/octo/repo.js -> unstars and updates cache
            const delRes = await fetch(`${baseUrl}/api/stars/octo/repo.js`, {
                method: "DELETE",
                headers: { "X-GitHub-Token": "test-pat-123" }
            });
            assert.equal(delRes.status, 200);
            assert.deepEqual(unstarredCalls, ["octo/repo.js"]);

            const afterDelRes = await fetch(`${baseUrl}/api/stars`, {
                headers: { "X-GitHub-Token": "test-pat-123" }
            });
            const afterDelBody = await afterDelRes.json();
            assert.equal(afterDelBody.cached, true);
            assert.equal(afterDelBody.summary.totalRepos, 2);

            // 7. POST /api/stars/bulk-unstar -> partial success/failure and updates cache
            const bulkRes = await fetch(`${baseUrl}/api/stars/bulk-unstar`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-GitHub-Token": "test-pat-123"
                },
                body: JSON.stringify({
                    repos: [
                        { owner: "alice", repo: "keep-repo" },
                        { owner: "octo", repo: "fail-repo" }
                    ]
                })
            });
            assert.equal(bulkRes.status, 200);
            const bulkBody = await bulkRes.json();
            assert.equal(bulkBody.unstarred.length, 1);
            assert.equal(bulkBody.failed.length, 1);

            const afterBulkRes = await fetch(`${baseUrl}/api/stars`, {
                headers: { "X-GitHub-Token": "test-pat-123" }
            });
            const afterBulkBody = await afterBulkRes.json();
            assert.equal(afterBulkBody.summary.totalRepos, 1);

            // 8. PUT /api/stars/octo/repo.js -> re-stars
            const putRes = await fetch(`${baseUrl}/api/stars/octo/repo.js`, {
                method: "PUT",
                headers: { "X-GitHub-Token": "test-pat-123" }
            });
            assert.equal(putRes.status, 200);
            assert.deepEqual(starredCalls, ["octo/repo.js"]);

            // 9. Path traversal blocked (raw TCP request to prevent URL normalization)
            const traversalStatus = await new Promise((resolve, reject) => {
                const req = http.request(
                    `${baseUrl}/../package.json`,
                    { method: "GET" },
                    (res) => {
                        res.resume();
                        resolve(res.statusCode);
                    }
                );
                req.on("error", reject);
                req.end();
            });
            assert.ok(traversalStatus === 403 || traversalStatus === 404);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });
});

describe("createDirectGitHubClient (static/GitHub Pages mode)", () => {
    function makeResponse(status, body, headersObj = {}) {
        const headers = new Headers(headersObj);
        return new Response(body === null ? null : JSON.stringify(body), {
            status,
            headers
        });
    }

    it("fetches paginated public user stars, extracts rate limit, caches, and supports refresh", async () => {
        const calls = [];
        const fetchImpl = async (url) => {
            calls.push(url);
            const u = new URL(url);
            const page = Number(u.searchParams.get("page") || "1");
            if (page === 1) {
                return makeResponse(
                    200,
                    [
                        {
                            starred_at: "2026-12-01T00:00:00Z",
                            repo: {
                                id: 1,
                                name: "r1",
                                full_name: "org1/r1",
                                owner: { id: 10, login: "org1", type: "Organization" }
                            }
                        }
                    ],
                    {
                        link: '<https://api.github.com/users/alice/starred?per_page=1&page=2>; rel="last"',
                        "x-ratelimit-limit": "60",
                        "x-ratelimit-remaining": "58",
                        "x-ratelimit-reset": "1700000000"
                    }
                );
            }
            return makeResponse(
                200,
                [
                    {
                        starred_at: "2026-11-01T00:00:00Z",
                        repo: {
                            id: 2,
                            name: "r2",
                            full_name: "alice/r2",
                            owner: { id: 11, login: "alice", type: "User" }
                        }
                    }
                ],
                {
                    "x-ratelimit-limit": "60",
                    "x-ratelimit-remaining": "57",
                    "x-ratelimit-reset": "1700000000"
                }
            );
        };

        const client = createDirectGitHubClient({ fetchImpl });
        const res1 = await client.fetchStars({ username: "alice", perPage: 1, concurrency: 2 });
        assert.equal(res1.canUnstar, false);
        assert.equal(res1.cached, false);
        assert.equal(res1.summary.totalRepos, 2);
        assert.equal(res1.rateLimit.remaining, 57);
        assert.equal(calls.length, 2);

        const res2 = await client.fetchStars({ username: "alice", perPage: 1 });
        assert.equal(res2.cached, true);
        assert.equal(calls.length, 2);

        const res3 = await client.fetchStars({ username: "alice", perPage: 1, refresh: true });
        assert.equal(res3.cached, false);
        assert.equal(calls.length, 4);
    });

    it("supports authenticated fetch, unstar, star, and bulkUnstar", async () => {
        const requests = [];
        const fetchImpl = async (url, init = {}) => {
            requests.push({ url, method: init.method, auth: init.headers?.Authorization });
            if (url.endsWith("/user")) {
                return makeResponse(200, { login: "davidkhala" });
            }
            if (url.includes("/user/starred?")) {
                return makeResponse(200, [
                    {
                        starred_at: "2026-12-01T00:00:00Z",
                        repo: {
                            id: 1,
                            name: "repo-a",
                            full_name: "octo/repo-a",
                            owner: { id: 10, login: "octo", type: "Organization" }
                        }
                    },
                    {
                        starred_at: "2026-11-01T00:00:00Z",
                        repo: {
                            id: 2,
                            name: "repo-b",
                            full_name: "octo/repo-b",
                            owner: { id: 10, login: "octo", type: "Organization" }
                        }
                    },
                    {
                        starred_at: "2026-10-01T00:00:00Z",
                        repo: {
                            id: 3,
                            name: "fail-repo",
                            full_name: "octo/fail-repo",
                            owner: { id: 10, login: "octo", type: "Organization" }
                        }
                    }
                ]);
            }
            if (init.method === "DELETE" && url.endsWith("/octo/fail-repo")) {
                return makeResponse(403, { message: "Forbidden" });
            }
            if (init.method === "DELETE" || init.method === "PUT") {
                return new Response(null, { status: 204 });
            }
            return makeResponse(404, { message: "Not Found" });
        };

        const client = createDirectGitHubClient({ fetchImpl });
        const initial = await client.fetchStars({ token: "pat-xyz" });
        assert.equal(initial.canUnstar, true);
        assert.equal(initial.targetUser, "davidkhala");
        assert.equal(initial.summary.totalRepos, 3);
        assert.equal(requests[0].auth, "Bearer pat-xyz");

        const delRes = await client.unstar({ token: "pat-xyz", owner: "octo", repo: "repo-a" });
        assert.equal(delRes.action, "unstarred");

        const afterDel = await client.fetchStars({ token: "pat-xyz" });
        assert.equal(afterDel.cached, true);
        assert.equal(afterDel.summary.totalRepos, 2);

        const bulkRes = await client.bulkUnstar({
            token: "pat-xyz",
            repos: [
                { owner: "octo", repo: "repo-b" },
                { owner: "octo", repo: "fail-repo" }
            ]
        });
        assert.equal(bulkRes.unstarred.length, 1);
        assert.equal(bulkRes.failed.length, 1);

        const afterBulk = await client.fetchStars({ token: "pat-xyz" });
        assert.equal(afterBulk.summary.totalRepos, 1);

        const starRes = await client.star({ token: "pat-xyz", owner: "octo", repo: "repo-a" });
        assert.equal(starRes.action, "starred");
        const afterStar = await client.fetchStars({ token: "pat-xyz" });
        assert.equal(afterStar.cached, false);
    });

    it("maps 403 rate-limit exhausted response to HTTP 429 error", async () => {
        const fetchImpl = async () =>
            makeResponse(
                403,
                { message: "API rate limit exceeded" },
                {
                    "x-ratelimit-remaining": "0",
                    "x-ratelimit-reset": "1700000000"
                }
            );

        const client = createDirectGitHubClient({ fetchImpl });
        await assert.rejects(
            () => client.fetchStars({ username: "alice" }),
            (err) => err.status === 429 && /rate limit exceeded/i.test(err.message)
        );
    });
});
