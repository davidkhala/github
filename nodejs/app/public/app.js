import { createDirectGitHubClient } from "./github-client.js";

const SESSION_PAT_KEY = "stars-pat";

const LANGUAGE_COLORS = {
    JavaScript: "#f1e05a",
    TypeScript: "#3178c6",
    Python: "#3572A5",
    Go: "#00ADD8",
    Rust: "#dea584",
    Java: "#b07219",
    "C#": "#178600",
    "C++": "#f34b7d",
    C: "#555555",
    Shell: "#89e051",
    HTML: "#e34c26",
    CSS: "#563d7c",
    Ruby: "#701516",
    PHP: "#4F5D95",
    Swift: "#F05138",
    Kotlin: "#A97BFF",
    Dart: "#00B4AB",
    Vue: "#41b883",
    Dockerfile: "#384d54"
};

const directClient = createDirectGitHubClient();

const state = {
    backendAvailable: false,
    hasServerToken: false,
    sourceMode: "username", // "server" | "pat" | "username"
    pat: "",
    username: "",
    rawData: null, // { mode, targetUser, canUnstar, fetchedAt, cached, rateLimit, summary, owners }
    viewMode: "grouped", // "grouped" | "flat"
    filters: {
        search: "",
        ownerType: "all",
        housekeeping: "all",
        language: "all",
        sort: "most-repos",
        kpi: "all"
    },
    selectedRepos: new Set(), // full_name strings
    expandedOwners: new Set(), // lowercase owner login strings
    pendingBulkRepos: []
};

const els = {
    activeModePill: document.getElementById("active-mode-pill"),
    runtimeModeBadge: document.getElementById("runtime-mode-badge"),
    rateLimitBadge: document.getElementById("rate-limit-badge"),
    refreshBtn: document.getElementById("refresh-btn"),
    exportCsvBtn: document.getElementById("export-csv-btn"),
    exportJsonBtn: document.getElementById("export-json-btn"),
    themeToggleBtn: document.getElementById("theme-toggle-btn"),
    themeIcon: document.getElementById("theme-icon"),

    tabServer: document.getElementById("tab-server-token"),
    tabPat: document.getElementById("tab-pat"),
    tabUsername: document.getElementById("tab-username"),
    panelServer: document.getElementById("panel-server"),
    panelPat: document.getElementById("panel-pat"),
    panelUsername: document.getElementById("panel-username"),
    sourceForm: document.getElementById("source-form"),
    patInput: document.getElementById("pat-input"),
    patVisibilityBtn: document.getElementById("pat-visibility-btn"),
    patRememberSession: document.getElementById("pat-remember-session"),
    usernameInput: document.getElementById("username-input"),

    errorBanner: document.getElementById("error-banner"),
    errorMessage: document.getElementById("error-message"),
    errorDismissBtn: document.getElementById("error-dismiss-btn"),

    kpiStrip: document.getElementById("kpi-strip"),
    kpiTotalRepos: document.getElementById("kpi-total-repos"),
    kpiTotalOwners: document.getElementById("kpi-total-owners"),
    kpiUsers: document.getElementById("kpi-users"),
    kpiOrgs: document.getElementById("kpi-orgs"),
    kpiArchived: document.getElementById("kpi-archived"),
    kpiStale: document.getElementById("kpi-stale"),

    toolbar: document.getElementById("toolbar"),
    searchInput: document.getElementById("search-input"),
    ownerTypeFilter: document.getElementById("owner-type-filter"),
    housekeepingFilter: document.getElementById("housekeeping-filter"),
    languageFilter: document.getElementById("language-filter"),
    sortSelect: document.getElementById("sort-select"),
    viewGroupedBtn: document.getElementById("view-grouped-btn"),
    viewFlatBtn: document.getElementById("view-flat-btn"),
    resultsCount: document.getElementById("results-count"),
    toggleExpandBtn: document.getElementById("toggle-expand-btn"),

    onboardingState: document.getElementById("onboarding-state"),
    loadingState: document.getElementById("loading-state"),
    noResultsState: document.getElementById("no-results-state"),
    resetFiltersBtn: document.getElementById("reset-filters-btn"),
    ownersList: document.getElementById("owners-list"),
    flatList: document.getElementById("flat-list"),

    bulkBar: document.getElementById("bulk-bar"),
    bulkSummary: document.getElementById("bulk-selection-summary"),
    selectVisibleBtn: document.getElementById("select-visible-btn"),
    clearSelectionBtn: document.getElementById("clear-selection-btn"),
    bulkUnstarBtn: document.getElementById("bulk-unstar-btn"),

    confirmModal: document.getElementById("confirm-modal"),
    modalTitle: document.getElementById("modal-title"),
    modalDesc: document.getElementById("modal-description"),
    modalRepoList: document.getElementById("modal-repo-list"),
    modalCloseBtn: document.getElementById("modal-close-btn"),
    modalCancelBtn: document.getElementById("modal-cancel-btn"),
    modalConfirmBtn: document.getElementById("modal-confirm-btn"),

    toastContainer: document.getElementById("toast-container")
};

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function safeUrl(url) {
    if (typeof url !== "string") return "#";
    const trimmed = url.trim();
    if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
        return trimmed;
    }
    return "#";
}

function formatRelativeDate(iso) {
    if (!iso) return "unknown";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "unknown";
    const diffDays = Math.floor((Date.now() - ts) / (24 * 60 * 60 * 1000));
    if (diffDays <= 0) return "today";
    if (diffDays === 1) return "1d ago";
    if (diffDays < 30) return `${diffDays}d ago`;
    const months = Math.floor(diffDays / 30);
    if (months < 12) return `${months}mo ago`;
    const years = Math.floor(diffDays / 365);
    return `${years}y ago`;
}

function formatNumber(n) {
    return Number(n || 0).toLocaleString();
}

function showError(msg) {
    els.errorMessage.textContent = msg;
    els.errorBanner.classList.remove("hidden");
}

function hideError() {
    els.errorBanner.classList.add("hidden");
}

function showToast(message, { type = "info", actionLabel = "", onAction = null, durationMs = 6000 } = {}) {
    const toast = document.createElement("div");
    toast.className = `toast ${type === "error" ? "toast-error" : ""}`;

    const text = document.createElement("span");
    text.textContent = message;
    toast.appendChild(text);

    if (actionLabel && typeof onAction === "function") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-sm btn-secondary";
        btn.textContent = actionLabel;
        btn.addEventListener("click", async () => {
            btn.disabled = true;
            await onAction();
            toast.remove();
        });
        toast.appendChild(btn);
    }

    els.toastContainer.appendChild(toast);
    setTimeout(() => {
        if (toast.isConnected) toast.remove();
    }, durationMs);
}

function setSourceMode(mode) {
    state.sourceMode = mode;
    for (const [m, tab, panel] of [
        ["server", els.tabServer, els.panelServer],
        ["pat", els.tabPat, els.panelPat],
        ["username", els.tabUsername, els.panelUsername]
    ]) {
        const active = m === mode;
        tab.classList.toggle("active", active);
        panel.classList.toggle("hidden", !active);
    }
}

function authHeaders() {
    const headers = {};
    if (state.sourceMode === "pat" && state.pat.trim()) {
        headers["X-GitHub-Token"] = state.pat.trim();
    }
    return headers;
}

function syncSessionPatStorage() {
    const pat = els.patInput.value.trim();
    if (els.patRememberSession.checked && pat) {
        sessionStorage.setItem(SESSION_PAT_KEY, pat);
    } else {
        sessionStorage.removeItem(SESSION_PAT_KEY);
    }
}

function syncUrlUsername(username) {
    const url = new URL(window.location.href);
    if (username) {
        url.searchParams.set("user", username);
    } else {
        url.searchParams.delete("user");
    }
    window.history.replaceState(null, "", url.toString());
}

async function fetchStars({ refresh = false } = {}) {
    hideError();
    els.onboardingState.classList.add("hidden");
    els.noResultsState.classList.add("hidden");
    els.ownersList.classList.add("hidden");
    els.flatList.classList.add("hidden");
    els.loadingState.classList.remove("hidden");

    const params = new URLSearchParams();
    if (state.sourceMode === "username") {
        const user = els.usernameInput.value.trim();
        if (!user) {
            els.loadingState.classList.add("hidden");
            els.onboardingState.classList.remove("hidden");
            showError("Please enter a GitHub username.");
            return;
        }
        state.username = user;
        params.set("username", user);
        syncUrlUsername(user);
    } else if (state.sourceMode === "pat") {
        const pat = els.patInput.value.trim();
        if (!pat) {
            els.loadingState.classList.add("hidden");
            els.onboardingState.classList.remove("hidden");
            showError("Please enter a GitHub Personal Access Token.");
            return;
        }
        state.pat = pat;
        syncSessionPatStorage();
        syncUrlUsername("");
    } else {
        syncUrlUsername("");
    }

    if (refresh) {
        params.set("refresh", "1");
    }

    try {
        let data;
        if (state.backendAvailable) {
            const qs = params.toString();
            const res = await fetch(`api/stars${qs ? `?${qs}` : ""}`, {
                headers: authHeaders()
            });
            data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || `Request failed (${res.status})`);
            }
        } else {
            data = await directClient.fetchStars({
                token: state.sourceMode === "pat" ? state.pat : "",
                username: state.sourceMode === "username" ? state.username : "",
                refresh
            });
        }
        state.rawData = data;
        state.selectedRepos.clear();
        state.expandedOwners.clear();
        populateLanguageFilter();
        renderAll();
    } catch (err) {
        els.loadingState.classList.add("hidden");
        if (!state.rawData) {
            els.onboardingState.classList.remove("hidden");
        } else {
            renderAll();
        }
        showError(err.message);
    }
}

function populateLanguageFilter() {
    const langs = state.rawData?.summary?.languages || [];
    const current = state.filters.language;
    els.languageFilter.innerHTML = '<option value="all">All Languages</option>';
    for (const { name, count } of langs) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = `${name} (${count})`;
        els.languageFilter.appendChild(opt);
    }
    if (langs.some((l) => l.name === current)) {
        els.languageFilter.value = current;
    } else {
        state.filters.language = "all";
    }
}

function recomputeSummaryFromOwners() {
    if (!state.rawData) return;
    const owners = state.rawData.owners;
    let totalRepos = 0;
    let userCount = 0;
    let orgCount = 0;
    let archivedRepos = 0;
    let staleRepos = 0;
    let forkRepos = 0;
    const langCounts = new Map();

    for (const owner of owners) {
        owner.repoCount = owner.repos.length;
        owner.archivedCount = owner.repos.filter((r) => r.archived).length;
        owner.staleCount = owner.repos.filter((r) => r.isStale).length;
        owner.forkCount = owner.repos.filter((r) => r.fork).length;
        owner.latestStarredAt = owner.repos.reduce(
            (max, r) => (r.starred_at && (!max || r.starred_at > max) ? r.starred_at : max),
            null
        );
        owner.latestPushedAt = owner.repos.reduce(
            (max, r) => (r.pushed_at && (!max || r.pushed_at > max) ? r.pushed_at : max),
            null
        );

        const oLangs = new Map();
        for (const r of owner.repos) {
            if (r.language) {
                oLangs.set(r.language, (oLangs.get(r.language) || 0) + 1);
                langCounts.set(r.language, (langCounts.get(r.language) || 0) + 1);
            }
        }
        owner.languages = Array.from(oLangs.entries())
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([name]) => name);

        totalRepos += owner.repoCount;
        archivedRepos += owner.archivedCount;
        staleRepos += owner.staleCount;
        forkRepos += owner.forkCount;
        if (owner.type === "Organization") orgCount += 1;
        else userCount += 1;
    }

    state.rawData.summary = {
        totalRepos,
        totalOwners: owners.length,
        userCount,
        orgCount,
        archivedRepos,
        staleRepos,
        forkRepos,
        languages: Array.from(langCounts.entries())
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([name, count]) => ({ name, count }))
    };
}

function getFilteredOwners() {
    const owners = state.rawData?.owners || [];
    const { search, ownerType, housekeeping, language, sort } = state.filters;
    const q = search.trim().toLowerCase();

    const filtered = [];
    for (const owner of owners) {
        if (ownerType !== "all" && owner.type !== ownerType) continue;
        if (housekeeping === "multi" && owner.repoCount < 2) continue;
        if (housekeeping === "single" && owner.repoCount !== 1) continue;

        const ownerMatchesSearch = !q || owner.login.toLowerCase().includes(q);
        const matchingRepos = owner.repos.filter((repo) => {
            if (housekeeping === "archived" && !repo.archived) return false;
            if (housekeeping === "stale" && !repo.isStale) return false;
            if (housekeeping === "fork" && !repo.fork) return false;
            if (language !== "all" && repo.language !== language) return false;

            if (q && !ownerMatchesSearch) {
                const hay = [
                    repo.name,
                    repo.full_name,
                    repo.description,
                    repo.language || "",
                    ...(repo.topics || [])
                ]
                    .join(" ")
                    .toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        if (matchingRepos.length === 0) continue;

        filtered.push({
            ...owner,
            matchingRepos
        });
    }

    filtered.sort((a, b) => {
        if (sort === "most-repos") {
            return b.matchingRepos.length - a.matchingRepos.length || a.login.localeCompare(b.login);
        }
        if (sort === "recent-starred") {
            return (b.latestStarredAt || "").localeCompare(a.latestStarredAt || "") || a.login.localeCompare(b.login);
        }
        if (sort === "oldest-starred") {
            return (a.earliestStarredAt || "9999").localeCompare(b.earliestStarredAt || "9999") || a.login.localeCompare(b.login);
        }
        if (sort === "stalest-activity") {
            return (a.oldestPushedAt || "9999").localeCompare(b.oldestPushedAt || "9999") || a.login.localeCompare(b.login);
        }
        return a.login.localeCompare(b.login);
    });

    return filtered;
}

function renderRepoRow(repo, owner, { showOwnerPrefix = false } = {}) {
    const canUnstar = Boolean(state.rawData?.canUnstar);
    const checked = state.selectedRepos.has(repo.full_name) ? "checked" : "";
    const langColor = repo.language ? LANGUAGE_COLORS[repo.language] || "#8b949e" : "";
    const repoUrl = safeUrl(repo.html_url);
    const displayName = showOwnerPrefix ? repo.full_name : repo.name;

    const badges = [];
    if (repo.archived) badges.push('<span class="badge badge-danger">Archived</span>');
    if (repo.isStale) badges.push('<span class="badge badge-warn">Stale</span>');
    if (repo.fork) badges.push('<span class="badge">Fork</span>');
    if (repo.private) badges.push('<span class="badge">Private</span>');

    const topicsHtml = (repo.topics || [])
        .slice(0, 5)
        .map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`)
        .join("");

    return `
        <div class="repo-row" data-full-name="${escapeHtml(repo.full_name)}">
            <div class="repo-main">
                ${
                    canUnstar
                        ? `<input class="repo-check" type="checkbox" data-repo-check="${escapeHtml(repo.full_name)}" ${checked} aria-label="Select ${escapeHtml(repo.full_name)}">`
                        : ""
                }
                <div class="repo-info">
                    <div class="repo-title-line">
                        <a class="repo-name" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(displayName)}</a>
                        ${badges.join("")}
                    </div>
                    ${repo.description ? `<p class="repo-desc">${escapeHtml(repo.description)}</p>` : ""}
                    ${topicsHtml ? `<div class="repo-topics">${topicsHtml}</div>` : ""}
                    <div class="repo-meta">
                        ${
                            repo.language
                                ? `<span><span class="lang-dot" style="background:${escapeHtml(langColor)}"></span>${escapeHtml(repo.language)}</span>`
                                : ""
                        }
                        <span>★ ${formatNumber(repo.stargazers_count)}</span>
                        <span>Pushed ${escapeHtml(formatRelativeDate(repo.pushed_at))}</span>
                        ${repo.starred_at ? `<span>Starred ${escapeHtml(formatRelativeDate(repo.starred_at))}</span>` : ""}
                    </div>
                </div>
            </div>
            ${
                canUnstar
                    ? `<div class="repo-actions">
                        <button class="btn btn-sm btn-secondary" type="button" data-unstar-owner="${escapeHtml(owner.login)}" data-unstar-repo="${escapeHtml(repo.name)}">Unstar</button>
                       </div>`
                    : ""
            }
        </div>
    `;
}

function renderAll() {
    els.loadingState.classList.add("hidden");
    if (!state.rawData) {
        els.onboardingState.classList.remove("hidden");
        return;
    }

    const { targetUser, canUnstar, rateLimit, summary } = state.rawData;
    els.onboardingState.classList.add("hidden");
    els.kpiStrip.classList.remove("hidden");
    els.toolbar.classList.remove("hidden");

    els.refreshBtn.disabled = false;
    els.exportCsvBtn.disabled = summary.totalRepos === 0;
    els.exportJsonBtn.disabled = summary.totalRepos === 0;

    els.activeModePill.textContent = canUnstar
        ? `@${targetUser} · Read & Unstar`
        : `@${targetUser} · Read-only`;
    els.activeModePill.classList.remove("hidden");

    if (rateLimit && rateLimit.remaining !== null) {
        els.rateLimitBadge.textContent = `API: ${rateLimit.remaining}/${rateLimit.limit}`;
        els.rateLimitBadge.classList.remove("hidden");
    }

    els.kpiTotalRepos.textContent = formatNumber(summary.totalRepos);
    els.kpiTotalOwners.textContent = `${formatNumber(summary.totalOwners)} users & orgs`;
    els.kpiUsers.textContent = formatNumber(summary.userCount);
    els.kpiOrgs.textContent = formatNumber(summary.orgCount);
    els.kpiArchived.textContent = formatNumber(summary.archivedRepos);
    els.kpiStale.textContent = formatNumber(summary.staleRepos);

    const filteredOwners = getFilteredOwners();
    const visibleRepoCount = filteredOwners.reduce((sum, o) => sum + o.matchingRepos.length, 0);
    els.resultsCount.textContent = `Showing ${formatNumber(visibleRepoCount)} repos across ${formatNumber(filteredOwners.length)} owners`;

    els.toggleExpandBtn.classList.toggle("hidden", state.viewMode !== "grouped");
    els.viewGroupedBtn.classList.toggle("active", state.viewMode === "grouped");
    els.viewFlatBtn.classList.toggle("active", state.viewMode === "flat");

    if (filteredOwners.length === 0) {
        els.ownersList.classList.add("hidden");
        els.flatList.classList.add("hidden");
        els.noResultsState.classList.remove("hidden");
        updateBulkBar(filteredOwners);
        return;
    }

    els.noResultsState.classList.add("hidden");

    if (state.viewMode === "grouped") {
        els.flatList.classList.add("hidden");
        els.ownersList.classList.remove("hidden");

        els.ownersList.innerHTML = filteredOwners
            .map((owner) => {
                const ownerKey = owner.login.toLowerCase();
                const isExpanded = state.expandedOwners.has(ownerKey);
                const allSelected =
                    canUnstar &&
                    owner.matchingRepos.length > 0 &&
                    owner.matchingRepos.every((r) => state.selectedRepos.has(r.full_name));

                const typeBadge =
                    owner.type === "Organization"
                        ? '<span class="badge badge-org">Org</span>'
                        : '<span class="badge badge-user">User</span>';
                const archBadge =
                    owner.archivedCount > 0
                        ? `<span class="badge badge-danger">${owner.archivedCount} archived</span>`
                        : "";
                const staleBadge =
                    owner.staleCount > 0
                        ? `<span class="badge badge-warn">${owner.staleCount} stale</span>`
                        : "";
                const topLangs = owner.languages.slice(0, 3).join(", ");

                return `
                    <article class="owner-card card" data-owner-key="${escapeHtml(ownerKey)}">
                        <div class="owner-header" data-toggle-owner="${escapeHtml(ownerKey)}">
                            <div class="owner-left">
                                ${
                                    canUnstar
                                        ? `<input type="checkbox" data-owner-check="${escapeHtml(ownerKey)}" ${allSelected ? "checked" : ""} aria-label="Select all repos from ${escapeHtml(owner.login)}">`
                                        : ""
                                }
                                ${
                                    owner.avatar_url
                                        ? `<img class="owner-avatar" src="${escapeHtml(safeUrl(owner.avatar_url))}" alt="${escapeHtml(owner.login)}" loading="lazy">`
                                        : ""
                                }
                                <a class="owner-login" href="${escapeHtml(safeUrl(owner.html_url))}" target="_blank" rel="noopener noreferrer" data-stop-toggle="1">@${escapeHtml(owner.login)}</a>
                                ${typeBadge}
                                <span class="pill pill-muted">${owner.matchingRepos.length} ${owner.matchingRepos.length === 1 ? "repo" : "repos"}</span>
                                ${archBadge}
                                ${staleBadge}
                            </div>
                            <div class="owner-right">
                                ${topLangs ? `<span class="muted">${escapeHtml(topLangs)}</span>` : ""}
                                ${
                                    canUnstar
                                        ? `<button class="btn btn-sm btn-secondary" type="button" data-unstar-owner-all="${escapeHtml(owner.login)}">Unstar All</button>`
                                        : ""
                                }
                                <span class="muted">${isExpanded ? "▾" : "▸"}</span>
                            </div>
                        </div>
                        ${
                            isExpanded
                                ? `<div class="owner-repos">
                                    ${owner.matchingRepos.map((repo) => renderRepoRow(repo, owner)).join("")}
                                   </div>`
                                : ""
                        }
                    </article>
                `;
            })
            .join("");

        const allExpanded = filteredOwners.every((o) => state.expandedOwners.has(o.login.toLowerCase()));
        els.toggleExpandBtn.textContent = allExpanded ? "Collapse All" : "Expand All";
    } else {
        els.ownersList.classList.add("hidden");
        els.flatList.classList.remove("hidden");

        const flatRepos = [];
        for (const owner of filteredOwners) {
            for (const repo of owner.matchingRepos) {
                flatRepos.push({ owner, repo });
            }
        }

        els.flatList.innerHTML = flatRepos
            .map(({ owner, repo }) => renderRepoRow(repo, owner, { showOwnerPrefix: true }))
            .join("");
    }

    updateBulkBar(filteredOwners);
}

function updateBulkBar(filteredOwners) {
    const canUnstar = Boolean(state.rawData?.canUnstar);
    if (!canUnstar || state.selectedRepos.size === 0) {
        els.bulkBar.classList.add("hidden");
        return;
    }

    const ownerSet = new Set();
    for (const fullName of state.selectedRepos) {
        const ownerPart = fullName.split("/")[0]?.toLowerCase();
        if (ownerPart) ownerSet.add(ownerPart);
    }

    els.bulkSummary.innerHTML = `<strong>${state.selectedRepos.size}</strong> repos selected across <strong>${ownerSet.size}</strong> owners`;
    els.bulkBar.classList.remove("hidden");
    els.selectVisibleBtn.dataset.visibleCount = String(
        filteredOwners.reduce((sum, o) => sum + o.matchingRepos.length, 0)
    );
}

function removeRepoLocally(ownerLogin, repoName) {
    if (!state.rawData) return null;
    const ownerIdx = state.rawData.owners.findIndex(
        (o) => o.login.toLowerCase() === ownerLogin.toLowerCase()
    );
    if (ownerIdx === -1) return null;
    const owner = state.rawData.owners[ownerIdx];
    const repoIdx = owner.repos.findIndex((r) => r.name.toLowerCase() === repoName.toLowerCase());
    if (repoIdx === -1) return null;

    const [removed] = owner.repos.splice(repoIdx, 1);
    state.selectedRepos.delete(removed.full_name);
    if (owner.repos.length === 0) {
        state.rawData.owners.splice(ownerIdx, 1);
    }
    recomputeSummaryFromOwners();
    return { ownerSnapshot: { ...owner, repos: [] }, repo: removed };
}

function restoreRepoLocally(ownerSnapshot, repo) {
    if (!state.rawData) return;
    let owner = state.rawData.owners.find(
        (o) => o.login.toLowerCase() === ownerSnapshot.login.toLowerCase()
    );
    if (!owner) {
        owner = { ...ownerSnapshot, repos: [] };
        state.rawData.owners.push(owner);
    }
    owner.repos.unshift(repo);
    recomputeSummaryFromOwners();
    renderAll();
}

async function handleSingleUnstar(ownerLogin, repoName) {
    try {
        if (state.backendAvailable) {
            const res = await fetch(
                `api/stars/${encodeURIComponent(ownerLogin)}/${encodeURIComponent(repoName)}`,
                {
                    method: "DELETE",
                    headers: authHeaders()
                }
            );
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || "Failed to unstar repository.");
            }
        } else {
            await directClient.unstar({
                token: state.pat,
                owner: ownerLogin,
                repo: repoName
            });
        }
    } catch (err) {
        showToast(err.message || "Failed to unstar repository.", { type: "error" });
        return;
    }

    const removed = removeRepoLocally(ownerLogin, repoName);
    renderAll();

    showToast(`Unstarred ${ownerLogin}/${repoName}`, {
        actionLabel: "Undo",
        onAction: async () => {
            try {
                if (state.backendAvailable) {
                    const undoRes = await fetch(
                        `api/stars/${encodeURIComponent(ownerLogin)}/${encodeURIComponent(repoName)}`,
                        {
                            method: "PUT",
                            headers: authHeaders()
                        }
                    );
                    if (!undoRes.ok) {
                        const err = await undoRes.json().catch(() => ({}));
                        throw new Error(err.error || "Failed to re-star.");
                    }
                } else {
                    await directClient.star({
                        token: state.pat,
                        owner: ownerLogin,
                        repo: repoName
                    });
                }
                if (removed) {
                    restoreRepoLocally(removed.ownerSnapshot, removed.repo);
                }
                showToast(`Re-starred ${ownerLogin}/${repoName}`);
            } catch (err) {
                showToast(err.message || "Failed to re-star.", { type: "error" });
            }
        }
    });
}

function openBulkConfirmModal(repos, title) {
    state.pendingBulkRepos = repos;
    els.modalTitle.textContent = title;
    els.modalDesc.textContent = `You are about to unstar ${repos.length} ${repos.length === 1 ? "repository" : "repositories"}. This will immediately update your GitHub stars.`;
    els.modalRepoList.innerHTML = repos
        .map((r) => `<li>${escapeHtml(`${r.owner}/${r.repo}`)}</li>`)
        .join("");
    els.confirmModal.classList.remove("hidden");
}

function closeConfirmModal() {
    els.confirmModal.classList.add("hidden");
    state.pendingBulkRepos = [];
}

async function executeBulkUnstar() {
    const repos = state.pendingBulkRepos.slice();
    if (repos.length === 0) return;
    els.modalConfirmBtn.disabled = true;

    try {
        let data;
        if (state.backendAvailable) {
            const res = await fetch("api/stars/bulk-unstar", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders()
                },
                body: JSON.stringify({ repos })
            });
            data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || "Bulk unstar failed");
            }
        } else {
            data = await directClient.bulkUnstar({
                token: state.pat,
                repos
            });
        }

        for (const item of data.unstarred || []) {
            removeRepoLocally(item.owner, item.repo);
        }
        renderAll();
        closeConfirmModal();

        const failedCount = (data.failed || []).length;
        if (failedCount > 0) {
            showToast(
                `Unstarred ${(data.unstarred || []).length} repos; ${failedCount} failed.`,
                { type: "error" }
            );
        } else {
            showToast(`Unstarred ${(data.unstarred || []).length} repositories.`);
        }
    } catch (err) {
        showToast(err.message, { type: "error" });
    } finally {
        els.modalConfirmBtn.disabled = false;
    }
}

function csvEscape(value) {
    const str = String(value ?? "");
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function exportCsv() {
    const owners = getFilteredOwners();
    const header = [
        "owner_login",
        "owner_type",
        "repo_name",
        "full_name",
        "language",
        "stargazers_count",
        "archived",
        "stale",
        "fork",
        "pushed_at",
        "starred_at",
        "html_url",
        "description"
    ];
    const lines = [header.join(",")];
    for (const owner of owners) {
        for (const repo of owner.matchingRepos) {
            lines.push(
                [
                    owner.login,
                    owner.type,
                    repo.name,
                    repo.full_name,
                    repo.language || "",
                    repo.stargazers_count,
                    repo.archived,
                    repo.isStale,
                    repo.fork,
                    repo.pushed_at || "",
                    repo.starred_at || "",
                    repo.html_url,
                    repo.description || ""
                ]
                    .map(csvEscape)
                    .join(",")
            );
        }
    }
    const target = state.rawData?.targetUser || "github";
    downloadFile(`${target}-stars.csv`, lines.join("\r\n"), "text/csv;charset=utf-8");
}

function exportJson() {
    const owners = getFilteredOwners().map(({ matchingRepos, ...rest }) => ({
        ...rest,
        repos: matchingRepos
    }));
    const target = state.rawData?.targetUser || "github";
    downloadFile(
        `${target}-stars.json`,
        JSON.stringify({ targetUser: target, exportedAt: new Date().toISOString(), owners }, null, 2),
        "application/json;charset=utf-8"
    );
}

function initTheme() {
    const saved = localStorage.getItem("stars-theme");
    const theme = saved === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", theme);
    els.themeIcon.textContent = theme === "light" ? "🌙" : "☀️";
}

function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    const next = current === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("stars-theme", next);
    els.themeIcon.textContent = next === "light" ? "🌙" : "☀️";
}

function attachEvents() {
    els.themeToggleBtn.addEventListener("click", toggleTheme);
    els.errorDismissBtn.addEventListener("click", hideError);

    for (const tab of [els.tabServer, els.tabPat, els.tabUsername]) {
        tab.addEventListener("click", () => setSourceMode(tab.dataset.source));
    }

    els.patVisibilityBtn.addEventListener("click", () => {
        const isPassword = els.patInput.type === "password";
        els.patInput.type = isPassword ? "text" : "password";
        els.patVisibilityBtn.textContent = isPassword ? "Hide" : "Show";
    });

    els.patRememberSession.addEventListener("change", syncSessionPatStorage);
    els.patInput.addEventListener("input", () => {
        state.pat = els.patInput.value.trim();
        if (els.patRememberSession.checked) {
            syncSessionPatStorage();
        }
    });

    els.sourceForm.addEventListener("submit", (e) => {
        e.preventDefault();
        fetchStars({ refresh: false });
    });

    els.refreshBtn.addEventListener("click", () => fetchStars({ refresh: true }));
    els.exportCsvBtn.addEventListener("click", exportCsv);
    els.exportJsonBtn.addEventListener("click", exportJson);

    els.searchInput.addEventListener("input", () => {
        state.filters.search = els.searchInput.value;
        renderAll();
    });

    els.ownerTypeFilter.addEventListener("change", () => {
        state.filters.ownerType = els.ownerTypeFilter.value;
        renderAll();
    });

    els.housekeepingFilter.addEventListener("change", () => {
        state.filters.housekeeping = els.housekeepingFilter.value;
        renderAll();
    });

    els.languageFilter.addEventListener("change", () => {
        state.filters.language = els.languageFilter.value;
        renderAll();
    });

    els.sortSelect.addEventListener("change", () => {
        state.filters.sort = els.sortSelect.value;
        renderAll();
    });

    els.viewGroupedBtn.addEventListener("click", () => {
        state.viewMode = "grouped";
        renderAll();
    });

    els.viewFlatBtn.addEventListener("click", () => {
        state.viewMode = "flat";
        renderAll();
    });

    els.toggleExpandBtn.addEventListener("click", () => {
        const filtered = getFilteredOwners();
        const allExpanded = filtered.every((o) => state.expandedOwners.has(o.login.toLowerCase()));
        if (allExpanded) {
            state.expandedOwners.clear();
        } else {
            for (const o of filtered) {
                state.expandedOwners.add(o.login.toLowerCase());
            }
        }
        renderAll();
    });

    els.resetFiltersBtn.addEventListener("click", () => {
        state.filters = {
            search: "",
            ownerType: "all",
            housekeeping: "all",
            language: "all",
            sort: "most-repos",
            kpi: "all"
        };
        els.searchInput.value = "";
        els.ownerTypeFilter.value = "all";
        els.housekeepingFilter.value = "all";
        els.languageFilter.value = "all";
        els.sortSelect.value = "most-repos";
        document.querySelectorAll(".kpi-card").forEach((c) => c.classList.toggle("active", c.dataset.kpi === "all"));
        renderAll();
    });

    els.kpiStrip.addEventListener("click", (e) => {
        const card = e.target.closest(".kpi-card");
        if (!card) return;
        const kpi = card.dataset.kpi;
        state.filters.kpi = kpi;
        document.querySelectorAll(".kpi-card").forEach((c) => c.classList.toggle("active", c === card));

        if (kpi === "all") {
            state.filters.ownerType = "all";
            state.filters.housekeeping = "all";
        } else if (kpi === "users") {
            state.filters.ownerType = "User";
            state.filters.housekeeping = "all";
        } else if (kpi === "orgs") {
            state.filters.ownerType = "Organization";
            state.filters.housekeeping = "all";
        } else if (kpi === "archived") {
            state.filters.ownerType = "all";
            state.filters.housekeeping = "archived";
        } else if (kpi === "stale") {
            state.filters.ownerType = "all";
            state.filters.housekeeping = "stale";
        }

        els.ownerTypeFilter.value = state.filters.ownerType;
        els.housekeepingFilter.value = state.filters.housekeeping;
        renderAll();
    });

    const handleListInteraction = (e) => {
        if (e.target.closest("[data-stop-toggle]")) return;

        const ownerCheck = e.target.closest("[data-owner-check]");
        if (ownerCheck) {
            e.stopPropagation();
            const ownerKey = ownerCheck.dataset.ownerCheck;
            const owner = getFilteredOwners().find((o) => o.login.toLowerCase() === ownerKey);
            if (owner) {
                for (const r of owner.matchingRepos) {
                    if (ownerCheck.checked) state.selectedRepos.add(r.full_name);
                    else state.selectedRepos.delete(r.full_name);
                }
                renderAll();
            }
            return;
        }

        const repoCheck = e.target.closest("[data-repo-check]");
        if (repoCheck) {
            const fullName = repoCheck.dataset.repoCheck;
            if (repoCheck.checked) state.selectedRepos.add(fullName);
            else state.selectedRepos.delete(fullName);
            updateBulkBar(getFilteredOwners());
            return;
        }

        const unstarOwnerAll = e.target.closest("[data-unstar-owner-all]");
        if (unstarOwnerAll) {
            e.stopPropagation();
            const ownerLogin = unstarOwnerAll.dataset.unstarOwnerAll;
            const owner = getFilteredOwners().find(
                (o) => o.login.toLowerCase() === ownerLogin.toLowerCase()
            );
            if (owner) {
                openBulkConfirmModal(
                    owner.matchingRepos.map((r) => ({ owner: owner.login, repo: r.name })),
                    `Unstar all ${owner.matchingRepos.length} repos from @${owner.login}?`
                );
            }
            return;
        }

        const unstarBtn = e.target.closest("[data-unstar-owner]");
        if (unstarBtn) {
            unstarBtn.disabled = true;
            handleSingleUnstar(unstarBtn.dataset.unstarOwner, unstarBtn.dataset.unstarRepo);
            return;
        }

        const header = e.target.closest("[data-toggle-owner]");
        if (header) {
            const key = header.dataset.toggleOwner;
            if (state.expandedOwners.has(key)) state.expandedOwners.delete(key);
            else state.expandedOwners.add(key);
            renderAll();
        }
    };

    els.ownersList.addEventListener("click", handleListInteraction);
    els.flatList.addEventListener("click", handleListInteraction);

    els.selectVisibleBtn.addEventListener("click", () => {
        for (const owner of getFilteredOwners()) {
            for (const repo of owner.matchingRepos) {
                state.selectedRepos.add(repo.full_name);
            }
        }
        renderAll();
    });

    els.clearSelectionBtn.addEventListener("click", () => {
        state.selectedRepos.clear();
        renderAll();
    });

    els.bulkUnstarBtn.addEventListener("click", () => {
        const repos = Array.from(state.selectedRepos).map((fullName) => {
            const [owner, ...rest] = fullName.split("/");
            return { owner, repo: rest.join("/") };
        });
        openBulkConfirmModal(repos, `Unstar ${repos.length} selected repositories?`);
    });

    els.modalCloseBtn.addEventListener("click", closeConfirmModal);
    els.modalCancelBtn.addEventListener("click", closeConfirmModal);
    els.modalConfirmBtn.addEventListener("click", executeBulkUnstar);
    els.confirmModal.addEventListener("click", (e) => {
        if (e.target === els.confirmModal) closeConfirmModal();
    });
}

async function init() {
    initTheme();
    attachEvents();

    const savedSessionPat = sessionStorage.getItem(SESSION_PAT_KEY) || "";
    if (savedSessionPat) {
        els.patInput.value = savedSessionPat;
        els.patRememberSession.checked = true;
        state.pat = savedSessionPat;
    }

    try {
        const res = await fetch("api/config");
        const contentType = res.headers.get("content-type") || "";
        if (res.ok && contentType.includes("application/json")) {
            const cfg = await res.json();
            state.backendAvailable = true;
            state.hasServerToken = Boolean(cfg.hasServerToken);
        }
    } catch {
        state.backendAvailable = false;
    }

    if (!state.backendAvailable) {
        els.runtimeModeBadge.classList.remove("hidden");
    }

    const queryUser = new URLSearchParams(window.location.search).get("user")?.trim() || "";
    if (queryUser) {
        setSourceMode("username");
        els.usernameInput.value = queryUser;
        await fetchStars();
        return;
    }

    if (state.backendAvailable && state.hasServerToken) {
        els.tabServer.classList.remove("hidden");
        setSourceMode("server");
        await fetchStars();
    } else if (savedSessionPat) {
        setSourceMode("pat");
        await fetchStars();
    } else {
        setSourceMode("username");
    }
}

init();
