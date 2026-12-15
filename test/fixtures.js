'use strict';

// Mock Jira / Confluence data for the local self-test. Two epics:
//   REL-100 — the GO case: 3 children + 1 subtask, all done, no unresolved
//             blockers, and a Confluence release-notes page exists.
//   REL-200 — the NO-GO case: 4 children, only 1 done, REL-202 is blocked
//             by REL-210 (owner Dana Lee), REL-204 has status "Blocked",
//             and no release-notes page exists.
// REL-210 is the blocking issue; it is fetched separately by the
// blocked-work handler to enrich the blocker's owner.

function status(name, categoryKey) {
  return { name, statusCategory: { key: categoryKey } };
}
const DONE = () => status('Done', 'done');
const IN_PROGRESS = status('In Progress', 'indeterminate');
const TODO = status('To Do', 'new');
const BLOCKED = status('Blocked', 'indeterminate');

function issue(key, summary, st, assignee, extra = {}) {
  return {
    key,
    fields: {
      summary,
      status: st,
      assignee: assignee ? { displayName: assignee } : null,
      issuelinks: extra.issuelinks || [],
      subtasks: extra.subtasks || [],
    },
  };
}

// Jira REST shape for a Blocks link as seen on the BLOCKED issue:
// type.inward is 'is blocked by' and outwardIssue is the blocking issue.
// (On the blocking issue's own entry the same link shows inwardIssue
// pointing back at the blocked issue.)
function blocksLink(outwardIssue) {
  return {
    type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
    outwardIssue,
  };
}

const issues = {
  'REL-100': issue('REL-100', 'Payments v2.0 launch', IN_PROGRESS, 'Pat Owner', {
    subtasks: [issue('REL-104', 'Freeze scope doc', DONE(), 'Ana Dev')],
  }),
  'REL-101': issue('REL-101', 'Checkout API', DONE(), 'Ana Dev'),
  'REL-102': issue('REL-102', 'Refund flow', DONE(), 'Bo Dev', {
    // REL-102 *blocks* REL-103. On the blocking issue, Jira reports the
    // blocked issue as inwardIssue — not a blocker for REL-102 itself.
    issuelinks: [
      {
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: {
          key: 'REL-103',
          fields: { summary: 'Receipt emails', status: DONE() },
        },
      },
    ],
  }),
  'REL-103': issue('REL-103', 'Receipt emails', DONE(), 'Ana Dev'),

  'REL-200': issue('REL-200', 'Mobile app 3.0', IN_PROGRESS, 'Pat Owner'),
  'REL-201': issue('REL-201', 'New onboarding', DONE(), 'Cy Dev'),
  'REL-202': issue('REL-202', 'Push notifications', IN_PROGRESS, 'Cy Dev', {
    issuelinks: [
      blocksLink({
        key: 'REL-210',
        fields: { summary: 'Vendor push credentials', status: IN_PROGRESS },
      }),
    ],
  }),
  'REL-203': issue('REL-203', 'Offline mode', TODO, null),
  'REL-204': issue('REL-204', 'App store listing', BLOCKED, 'Dee PM'),
  'REL-210': issue('REL-210', 'Vendor push credentials', IN_PROGRESS, 'Dana Lee'),
};

const childrenByParent = {
  'REL-100': ['REL-101', 'REL-102', 'REL-103'],
  'REL-200': ['REL-201', 'REL-202', 'REL-203', 'REL-204'],
};

const confluencePages = [
  {
    id: '9001',
    title: 'Release notes — REL-100 Payments v2.0',
    labels: ['release-notes'],
    text: 'What is new in REL-100: checkout, refunds, receipts.',
    _links: { webui: '/spaces/ENG/pages/9001' },
  },
  {
    id: '9002',
    title: 'Team retro notes',
    labels: [],
    text: 'Nothing about any epic.',
    _links: { webui: '/spaces/ENG/pages/9002' },
  },
];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Returns { clients, comments } where `comments` records every addComment
// call so tests can inspect the ADF that would have been posted.
function createMockClients() {
  const comments = [];
  const jira = {
    async getIssue(key) {
      const found = issues[key];
      if (!found) throw new Error(`GET issue ${key} failed with HTTP 404`);
      return clone(found);
    },
    async searchChildren(epicKey) {
      return (childrenByParent[epicKey] || []).map((k) => clone(issues[k]));
    },
    async addComment(key, adfDoc) {
      const record = { id: `1000${comments.length + 1}`, issueKey: key, body: clone(adfDoc) };
      comments.push(record);
      return { id: record.id };
    },
  };
  const confluence = {
    async searchContent(cql) {
      // Toy matcher: extract the search needle from the CQL (the last quoted
      // token that is not the "release-notes" label) and match pages whose
      // title or text mention it. Good enough for fixture data.
      const needles = [...cql.matchAll(/"([^"]+)"/g)]
        .map((m) => m[1])
        .filter((n) => n !== 'release-notes');
      const needle = needles[needles.length - 1] || '';
      const matched = confluencePages.filter(
        (p) => p.title.includes(needle) || p.text.includes(needle),
      );
      return {
        results: matched.map((p) => ({
          content: { id: p.id, title: p.title, _links: p._links },
        })),
      };
    },
  };
  return { clients: { jira, confluence }, comments };
}

module.exports = { createMockClients, issues, confluencePages };
