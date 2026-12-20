import API from "../rest.js";
import {
    STAR_ACCEPT_HEADER,
    parseLastPage,
    normalizeStarItem,
    groupStarsByOwner,
    extractRateLimit
} from "./public/stars-core.js";

export { parseLastPage, normalizeStarItem, groupStarsByOwner };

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
