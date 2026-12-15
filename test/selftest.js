'use strict';

// Local self-test: runs the real action handlers against mock Jira /
// Confluence clients (test/fixtures.js). No network, no Atlassian site and
// no @forge/api installation required.
// Run: node test/selftest.js   (or: npm test)

const assert = require('node:assert');
const handlers = require('../src/lib/handlers');
const logic = require('../src/lib/logic');
const { createRestClients } = require('../src/lib/clients');
const { createMockClients } = require('./fixtures');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

(async () => {
  const { clients, comments } = createMockClients();
  console.log('Ship-Ready Check — local self-test\n');

  await check('epic-status REL-100: 4/4 done (3 children + 1 subtask), 100%', async () => {
    const r = await handlers.getEpicStatus({ epicKey: 'REL-100' }, clients);
    assert.strictEqual(r.total, 4);
    assert.strictEqual(r.done, 4);
    assert.strictEqual(r.percentComplete, 100);
  });

  await check('epic-status REL-200: 1/4 done, 25%', async () => {
    const r = await handlers.getEpicStatus({ epicKey: 'REL-200' }, clients);
    assert.strictEqual(r.total, 4);
    assert.strictEqual(r.done, 1);
    assert.strictEqual(r.percentComplete, 25);
  });

  await check('blocked-work REL-100: no blockers (inwardIssue "blocks" entry on the blocking issue ignored)', async () => {
    const r = await handlers.getBlockedWork({ epicKey: 'REL-100' }, clients);
    assert.strictEqual(r.blockedCount, 0);
  });

  await check('blocked-work REL-200: REL-202 link-blocked by REL-210 (owner Dana Lee), REL-204 status-blocked', async () => {
    const r = await handlers.getBlockedWork({ epicKey: 'REL-200' }, clients);
    assert.strictEqual(r.blockedCount, 2);
    const link = r.blocked.find((b) => b.key === 'REL-202');
    assert.ok(link, 'REL-202 is reported');
    assert.strictEqual(link.reason, 'link');
    assert.strictEqual(link.blockedBy.key, 'REL-210');
    assert.strictEqual(link.blockedBy.assignee, 'Dana Lee');
    const byStatus = r.blocked.find((b) => b.key === 'REL-204');
    assert.ok(byStatus, 'REL-204 is reported');
    assert.strictEqual(byStatus.reason, 'status');
  });

  await check('release-notes-check REL-100: found, page title returned', async () => {
    const r = await handlers.checkReleaseNotes({ epicKey: 'REL-100' }, clients);
    assert.strictEqual(r.found, true);
    assert.strictEqual(r.pages.length, 1);
    assert.match(r.pages[0].title, /REL-100/);
  });

  await check('release-notes-check REL-200: not found', async () => {
    const r = await handlers.checkReleaseNotes({ epicKey: 'REL-200' }, clients);
    assert.strictEqual(r.found, false);
    assert.strictEqual(r.pages.length, 0);
  });

  await check('verdict REL-100 (composite of the 3 read actions): GO, no reasons', async () => {
    const statusR = await handlers.getEpicStatus({ epicKey: 'REL-100' }, clients);
    const blockedR = await handlers.getBlockedWork({ epicKey: 'REL-100' }, clients);
    const notesR = await handlers.checkReleaseNotes({ epicKey: 'REL-100' }, clients);
    const v = logic.computeVerdict({ summary: statusR, blockers: blockedR.blocked, releaseNotes: notesR });
    assert.strictEqual(v.verdict, 'GO');
    assert.strictEqual(v.reasons.length, 0);
  });

  await check('verdict REL-200: NO-GO with >= 3 reasons; checklist renders with blocker detail', async () => {
    const statusR = await handlers.getEpicStatus({ epicKey: 'REL-200' }, clients);
    const blockedR = await handlers.getBlockedWork({ epicKey: 'REL-200' }, clients);
    const notesR = await handlers.checkReleaseNotes({ epicKey: 'REL-200' }, clients);
    const v = logic.computeVerdict({ summary: statusR, blockers: blockedR.blocked, releaseNotes: notesR });
    assert.strictEqual(v.verdict, 'NO-GO');
    assert.ok(v.reasons.length >= 3, `expected >= 3 reasons, got ${v.reasons.length}`);
    const checklist = logic.renderChecklist({
      epicKey: 'REL-200',
      summary: statusR,
      blockers: blockedR.blocked,
      releaseNotes: notesR,
      verdict: v,
    });
    assert.match(checklist, /NO-GO/);
    assert.match(checklist, /REL-210/);
    assert.match(checklist, /Dana Lee/);
  });

  await check('post-readiness-summary: posts ADF comment, heading carries the verdict', async () => {
    const r = await handlers.postReadinessSummary(
      {
        epicKey: 'REL-200',
        verdict: 'NO-GO',
        summary: 'Ship-Ready Check — REL-200: NO-GO\n3 of 4 work items are not done.',
      },
      clients,
    );
    assert.strictEqual(r.posted, true);
    assert.ok(r.commentId, 'comment id returned');
    assert.strictEqual(comments.length, 1);
    assert.strictEqual(comments[0].issueKey, 'REL-200');
    const adf = comments[0].body;
    assert.strictEqual(adf.type, 'doc');
    assert.strictEqual(adf.version, 1);
    assert.strictEqual(adf.content[0].type, 'heading');
    assert.match(adf.content[0].content[0].text, /NO-GO/);
  });

  await check('post-readiness-summary: invalid verdict is rejected before any POST', async () => {
    await assert.rejects(
      () => handlers.postReadinessSummary({ epicKey: 'REL-200', verdict: 'MAYBE' }, clients),
      /verdict/,
    );
    assert.strictEqual(comments.length, 1, 'no extra comment was posted');
  });

  await check('handlers reject a missing epicKey', async () => {
    await assert.rejects(() => handlers.getEpicStatus({}, clients), /epicKey/);
  });

  await check('CQL builder strips quotes/backslashes from user input', async () => {
    const cql = logic.buildReleaseNotesCql('REL-"100\\', null);
    assert.ok(!cql.includes('REL-"'), 'injected quote removed');
    assert.match(cql, /label = "release-notes"/);
    assert.match(cql, /title ~ "REL-100"/);
  });

  await check('REST clients build URLs from the base URL argument (nothing hard-coded)', async () => {
    const calls = [];
    const fakeFetch = async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ key: 'REL-100', fields: {} }) };
    };
    const rest = createRestClients({
      baseUrl: 'https://example.atlassian.net/',
      email: 'a@b.c',
      apiToken: 'token',
      fetchImpl: fakeFetch,
    });
    await rest.jira.getIssue('REL-100');
    assert.strictEqual(calls.length, 1);
    assert.ok(
      calls[0].url.startsWith('https://example.atlassian.net/rest/api/3/issue/REL-100'),
      `unexpected URL: ${calls[0].url}`,
    );
    assert.ok(calls[0].options.headers.Authorization.startsWith('Basic '));
  });

  await check('REST clients refuse to run without a base URL', async () => {
    assert.throws(() => createRestClients({ baseUrl: '' }), /ATLASSIAN_BASE_URL/);
  });

  console.log(`\nSELFTEST RESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
