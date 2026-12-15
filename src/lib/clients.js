'use strict';

// Transport layer. Handlers only ever see the small client interface below,
// so the same handler code runs in three environments:
//
//   1. Forge runtime -> createForgeClients()  (@forge/api, asApp())
//   2. Local dry run -> createRestClients()   (plain fetch + env vars)
//   3. Unit tests    -> mock clients          (test/fixtures.js)
//
// Client interface:
//   jira.getIssue(issueKey)        -> Jira issue JSON
//   jira.searchChildren(epicKey)   -> array of child issue JSON (JQL parent =)
//   jira.addComment(issueKey, adf) -> created comment JSON
//   confluence.searchContent(cql)  -> Confluence content search JSON
//
// The site base address is NEVER hard-coded for the REST transport: it comes
// from the ATLASSIAN_BASE_URL environment variable, e.g.
//   ATLASSIAN_BASE_URL=https://your-site.atlassian.net
//   ATLASSIAN_EMAIL=you@example.com
//   ATLASSIAN_API_TOKEN=<api token>
// (Inside Forge, @forge/api routes requests to the site the app is installed
// on, so no base URL or credentials are needed there.)
//
// asApp() is used rather than asUser(): the same actions are also exposed as
// MCP tools, and Atlassian's Rovo MCP guidance recommends asApp() for
// reliable execution from third-party MCP clients (asUser() can fail there
// without a per-user consent entry). Access is bounded by the app scopes
// granted at install time.

const ISSUE_FIELDS = 'summary,status,assignee,subtasks,issuelinks';
const CHILD_FIELDS = 'summary,status,assignee,issuelinks';

function createForgeClients() {
  // Required lazily so this module can be loaded outside the Forge runtime
  // (for example by the local self-test) without @forge/api installed.
  const apiModule = require('@forge/api');
  const api = apiModule.default || apiModule;
  const { route } = apiModule;

  async function ensureOk(response, what) {
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`${what} failed with HTTP ${response.status}: ${body.slice(0, 300)}`);
    }
    return response;
  }

  const jira = {
    async getIssue(issueKey) {
      const res = await ensureOk(
        await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS}`),
        `GET issue ${issueKey}`,
      );
      return res.json();
    },

    async searchChildren(epicKey) {
      const jql = `parent = "${epicKey}" ORDER BY key ASC`;
      const issues = [];
      let nextPageToken;
      do {
        const res = nextPageToken
          ? await ensureOk(
              await api.asApp().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=${CHILD_FIELDS}&maxResults=100&nextPageToken=${nextPageToken}`),
              'JQL child search',
            )
          : await ensureOk(
              await api.asApp().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=${CHILD_FIELDS}&maxResults=100`),
              'JQL child search',
            );
        const page = await res.json();
        issues.push(...(page.issues || []));
        nextPageToken = page.isLast ? undefined : page.nextPageToken;
      } while (nextPageToken);
      return issues;
    },

    async addComment(issueKey, adfDoc) {
      const res = await ensureOk(
        await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ body: adfDoc }),
        }),
        `POST comment on ${issueKey}`,
      );
      return res.json();
    },
  };

  const confluence = {
    async searchContent(cql) {
      const res = await ensureOk(
        await api.asApp().requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=25`),
        'Confluence content search',
      );
      return res.json();
    },
  };

  return { jira, confluence };
}

function createRestClients({ baseUrl, email, apiToken, fetchImpl } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) {
    throw new Error('ATLASSIAN_BASE_URL is not set (for example https://your-site.atlassian.net).');
  }
  const doFetch = fetchImpl || globalThis.fetch;
  const auth = 'Basic ' + Buffer.from(`${email}:${apiToken}`).toString('base64');

  async function request(path, options = {}) {
    const res = await doFetch(`${base}${path}`, {
      ...options,
      headers: { Authorization: auth, Accept: 'application/json', ...(options.headers || {}) },
    });
    if (!res.ok) {
      const body = typeof res.text === 'function' ? await res.text() : '';
      throw new Error(`Request to ${path} failed with HTTP ${res.status}: ${String(body).slice(0, 300)}`);
    }
    return res.json();
  }

  const jira = {
    getIssue: (issueKey) =>
      request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${ISSUE_FIELDS}`),

    async searchChildren(epicKey) {
      const jql = `parent = "${epicKey}" ORDER BY key ASC`;
      const issues = [];
      let nextPageToken;
      do {
        const params = new URLSearchParams({ jql, fields: CHILD_FIELDS, maxResults: '100' });
        if (nextPageToken) params.set('nextPageToken', nextPageToken);
        const page = await request(`/rest/api/3/search/jql?${params.toString()}`);
        issues.push(...(page.issues || []));
        nextPageToken = page.isLast ? undefined : page.nextPageToken;
      } while (nextPageToken);
      return issues;
    },

    addComment: (issueKey, adfDoc) =>
      request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: adfDoc }),
      }),
  };

  const confluence = {
    searchContent: (cql) =>
      request(`/wiki/rest/api/content/search?${new URLSearchParams({ cql, limit: '25' }).toString()}`),
  };

  return { jira, confluence };
}

function createRestClientsFromEnv(env = process.env) {
  return createRestClients({
    baseUrl: env.ATLASSIAN_BASE_URL,
    email: env.ATLASSIAN_EMAIL,
    apiToken: env.ATLASSIAN_API_TOKEN,
  });
}

module.exports = { createForgeClients, createRestClients, createRestClientsFromEnv };
