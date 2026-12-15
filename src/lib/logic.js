'use strict';

// Pure, side-effect-free helpers shared by every action handler.
// Nothing in this file talks to the network, which is what makes the
// handlers testable with mock clients (see test/selftest.js).

function isDoneStatus(status) {
  if (!status) return false;
  if (status.statusCategory && status.statusCategory.key) {
    return status.statusCategory.key === 'done';
  }
  return /^(done|closed|resolved)$/i.test(status.name || '');
}

function normalizeWorkItem(issue) {
  const fields = issue.fields || {};
  const status = fields.status || {};
  return {
    key: issue.key,
    summary: fields.summary || '',
    statusName: status.name || 'Unknown',
    done: isDoneStatus(status),
    assignee: fields.assignee ? fields.assignee.displayName : null,
  };
}

// Merge an epic's subtasks (embedded in the epic issue payload) with its
// child issues (returned by a `parent = <epic>` JQL search), de-duplicated
// by issue key.
function collectWorkItems(epicIssue, childIssues) {
  const byKey = new Map();
  const subtasks = (epicIssue.fields && epicIssue.fields.subtasks) || [];
  for (const sub of subtasks) {
    byKey.set(sub.key, normalizeWorkItem(sub));
  }
  for (const child of childIssues || []) {
    byKey.set(child.key, normalizeWorkItem(child));
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function summarizeWorkItems(items) {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  return {
    total,
    done,
    remaining: total - done,
    percentComplete: total === 0 ? 0 : Math.round((done / total) * 100),
  };
}

// A work item counts as blocked when it is not done AND either its status
// is literally "Blocked", or it has an unresolved "is blocked by" link.
// Jira REST direction: on the BLOCKED issue, a Blocks link carries
// type.inward === 'is blocked by' and outwardIssue === the blocking issue
// (inwardIssue appears on the blocking issue's entry, pointing back).
// The outwardIssue payload only carries summary + status, so the blocking
// issue's owner is enriched later by the handler (extra GET).
function detectBlockers(rawIssues) {
  const blockers = [];
  for (const issue of rawIssues || []) {
    const item = normalizeWorkItem(issue);
    if (item.done) continue;
    if (/^blocked$/i.test(item.statusName)) {
      blockers.push({ ...item, reason: 'status', blockedBy: null });
      continue;
    }
    const links = (issue.fields && issue.fields.issuelinks) || [];
    for (const link of links) {
      const outward = link.outwardIssue;
      if (!outward || !link.type || link.type.inward !== 'is blocked by') continue;
      const blockerStatus = outward.fields && outward.fields.status;
      if (isDoneStatus(blockerStatus)) continue;
      blockers.push({
        ...item,
        reason: 'link',
        blockedBy: {
          key: outward.key,
          summary: (outward.fields && outward.fields.summary) || '',
          statusName: blockerStatus ? blockerStatus.name : 'Unknown',
          assignee: null,
        },
      });
      break; // one entry per blocked item is enough for the checklist
    }
  }
  return blockers;
}

function sanitizeCqlToken(value) {
  return String(value || '').replace(/["\\]/g, '').trim();
}

function buildReleaseNotesCql(epicKey, releaseLabel) {
  const needle = sanitizeCqlToken(releaseLabel) || sanitizeCqlToken(epicKey);
  // Two ways a release-notes page can match: it carries the team's
  // "release-notes" label and mentions the epic, or its title names the epic.
  return `type = page AND ((label = "release-notes" AND text ~ "${needle}") OR title ~ "${needle}")`;
}

function normalizeConfluenceResults(response) {
  const results = (response && response.results) || [];
  return results.map((r) => {
    const content = r.content || r;
    return {
      id: content.id,
      title: content.title || r.title || '',
      url: content._links ? content._links.webui : undefined,
    };
  });
}

// GO requires: at least one work item, all of them done, zero blockers,
// and a release-notes page. Anything else is NO-GO with itemised reasons.
function computeVerdict({ summary, blockers, releaseNotes }) {
  const reasons = [];
  if (summary.total === 0) {
    reasons.push('No child work items or subtasks found under the epic.');
  }
  if (summary.done < summary.total) {
    reasons.push(`${summary.total - summary.done} of ${summary.total} work items are not done.`);
  }
  if (blockers.length > 0) {
    reasons.push(`${blockers.length} work item(s) are blocked.`);
  }
  if (!releaseNotes.found) {
    reasons.push('No Confluence release-notes page found.');
  }
  return { verdict: reasons.length === 0 ? 'GO' : 'NO-GO', reasons };
}

function renderChecklist({ epicKey, summary, blockers, releaseNotes, verdict }) {
  const box = (ok) => (ok ? '[x]' : '[ ]');
  const lines = [
    `Ship-Ready Check — ${epicKey}: ${verdict.verdict}`,
    `${box(summary.total > 0 && summary.done === summary.total)} Work items complete: ${summary.done}/${summary.total} done (${summary.percentComplete}%)`,
    `${box(blockers.length === 0)} No unresolved blockers: ${blockers.length} blocked`,
  ];
  if (releaseNotes.found) {
    const page = releaseNotes.pages[0];
    lines.push(`${box(true)} Release notes found: ${page.title}${page.url ? ` (${page.url})` : ''}`);
  } else {
    lines.push(`${box(false)} Release notes found: none`);
  }
  if (blockers.length > 0) {
    lines.push('Blockers:');
    for (const b of blockers) {
      const by = b.blockedBy
        ? ` — blocked by ${b.blockedBy.key} "${b.blockedBy.summary}" (${b.blockedBy.statusName}${b.blockedBy.assignee ? `, owner: ${b.blockedBy.assignee}` : ''})`
        : ' — status is Blocked';
      lines.push(`- ${b.key} "${b.summary}"${by}`);
    }
  }
  lines.push(`Verdict: ${verdict.verdict}${verdict.reasons.length ? ` — ${verdict.reasons.join(' ')}` : ''}`);
  return lines.join('\n');
}

// Jira Cloud comment bodies must be Atlassian Document Format (ADF).
function buildCommentAdf({ epicKey, verdict, summaryText }) {
  const content = [
    {
      type: 'heading',
      attrs: { level: 3 },
      content: [{ type: 'text', text: `Ship-Ready Check — ${epicKey}: ${verdict}` }],
    },
  ];
  const lines = String(summaryText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    content.push({ type: 'paragraph', content: [{ type: 'text', text: line }] });
  }
  if (lines.length === 0) {
    content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: `Verdict: ${verdict}` }],
    });
  }
  return { type: 'doc', version: 1, content };
}

module.exports = {
  isDoneStatus,
  normalizeWorkItem,
  collectWorkItems,
  summarizeWorkItems,
  detectBlockers,
  sanitizeCqlToken,
  buildReleaseNotesCql,
  normalizeConfluenceResults,
  computeVerdict,
  renderChecklist,
  buildCommentAdf,
};
