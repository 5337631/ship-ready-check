# Ship-Ready Check — Privacy Policy

Last updated: 13 December 2026

Ship-Ready Check is an Atlassian Forge app (Rovo agent + Rovo MCP tools) that
answers "can this epic ship?" from Jira and Confluence data on the site where
it is installed.

## What data the app accesses

- Jira work items related to the epic you ask about: keys, summaries,
  statuses, issue links, and assignee display names.
- Confluence pages matching a release-notes search for that epic: titles and
  links.

Access uses the app's Forge scopes (`read:jira-work`, `write:jira-work`,
`search:confluence`) and only happens when a user invokes the agent or one of
its tools.

## What the app stores or sends

- The app stores nothing. It has no database and keeps no copies of Jira or
  Confluence content after answering.
- The app makes no external network calls. All requests go through Atlassian
  Forge product APIs to the site the app is installed on; no data is sent to
  the developer or any third party.
- The app's only write action is posting a readiness summary comment to a
  Jira epic, and only after the user explicitly confirms in the conversation.

## Contact

Questions about this policy: agnes@rencai.cc.cd
