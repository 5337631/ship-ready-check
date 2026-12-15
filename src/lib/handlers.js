'use strict';

// The four action implementations. Each takes the action payload (inputs
// declared in manifest.yml) plus a clients object (see lib/clients.js), and
// returns a JSON-serialisable object for the agent / MCP caller, including a
// short `text` field the agent can quote verbatim.

const logic = require('./logic');

function requireEpicKey(payload) {
  const epicKey = payload && payload.epicKey;
  if (!epicKey || typeof epicKey !== 'string' || !epicKey.trim()) {
    throw new Error('Missing required input: epicKey (for example "PROJ-123").');
  }
  return epicKey.trim();
}

async function loadEpicAndChildren(clients, epicKey) {
  const epic = await clients.jira.getIssue(epicKey);
  const children = await clients.jira.searchChildren(epicKey);
  return { epic, children };
}

// Action 1 (GET): epic completion — total / done / percent complete.
async function getEpicStatus(payload, clients) {
  const epicKey = requireEpicKey(payload);
  const { epic, children } = await loadEpicAndChildren(clients, epicKey);
  const items = logic.collectWorkItems(epic, children);
  const summary = logic.summarizeWorkItems(items);
  return {
    epicKey,
    epicSummary: (epic.fields && epic.fields.summary) || '',
    ...summary,
    items,
    text: `${epicKey}: ${summary.done}/${summary.total} work items done (${summary.percentComplete}% complete).`,
  };
}

// Action 2 (GET): blocked work — unfinished items that are blocked, why,
// and who owns each blocking issue.
async function getBlockedWork(payload, clients) {
  const epicKey = requireEpicKey(payload);
  const { epic, children } = await loadEpicAndChildren(clients, epicKey);
  const subtasks = (epic.fields && epic.fields.subtasks) || [];
  const blocked = logic.detectBlockers([...children, ...subtasks, epic]);
  // Enrich link-blockers with the blocking issue's assignee: the link
  // payload itself only carries the blocker's summary and status.
  for (const entry of blocked) {
    if (entry.reason === 'link' && entry.blockedBy) {
      try {
        const blockerIssue = await clients.jira.getIssue(entry.blockedBy.key);
        const assignee = blockerIssue.fields && blockerIssue.fields.assignee;
        entry.blockedBy.assignee = assignee ? assignee.displayName : null;
      } catch (err) {
        entry.blockedBy.assignee = null; // owner unknown; blocker still reported
      }
    }
  }
  return {
    epicKey,
    blockedCount: blocked.length,
    blocked,
    text:
      blocked.length === 0
        ? `${epicKey}: no unresolved blockers.`
        : `${epicKey}: ${blocked.length} blocked work item(s): ${blocked.map((b) => b.key).join(', ')}.`,
  };
}

// Action 3 (GET): does a Confluence release-notes page exist for this epic?
async function checkReleaseNotes(payload, clients) {
  const epicKey = requireEpicKey(payload);
  const cql = logic.buildReleaseNotesCql(epicKey, payload.releaseLabel);
  const response = await clients.confluence.searchContent(cql);
  const pages = logic.normalizeConfluenceResults(response);
  return {
    epicKey,
    found: pages.length > 0,
    pages,
    text:
      pages.length > 0
        ? `Release notes found for ${epicKey}: ${pages.map((p) => `"${p.title}"`).join(', ')}.`
        : `No Confluence release-notes page found for ${epicKey}.`,
  };
}

// Action 4 (POST, the only write): post the go / no-go summary as a comment
// on the epic. The agent is instructed to call this only after the user has
// seen the checklist and explicitly confirmed.
async function postReadinessSummary(payload, clients) {
  const epicKey = requireEpicKey(payload);
  const verdict = String((payload && payload.verdict) || '').toUpperCase();
  if (verdict !== 'GO' && verdict !== 'NO-GO') {
    throw new Error('Missing or invalid required input: verdict must be "GO" or "NO-GO".');
  }
  const adf = logic.buildCommentAdf({ epicKey, verdict, summaryText: payload.summary });
  const result = await clients.jira.addComment(epicKey, adf);
  return {
    epicKey,
    posted: true,
    commentId: result && result.id,
    text: `Posted the Ship-Ready Check ${verdict} summary as a comment on ${epicKey}.`,
  };
}

module.exports = {
  getEpicStatus,
  getBlockedWork,
  checkReleaseNotes,
  postReadinessSummary,
};
