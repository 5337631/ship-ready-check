'use strict';

// Forge function entry points. manifest.yml maps each action's `function`
// key to one of the exports below (handler: index.<name>). The same
// handlers back both the Rovo Agent actions and the Rovo MCP tools.

const handlers = require('./lib/handlers');
const { createForgeClients } = require('./lib/clients');

let cachedClients;
function clients() {
  if (!cachedClients) cachedClients = createForgeClients();
  return cachedClients;
}

exports.getEpicStatus = (payload) => handlers.getEpicStatus(payload, clients());
exports.getBlockedWork = (payload) => handlers.getBlockedWork(payload, clients());
exports.checkReleaseNotes = (payload) => handlers.checkReleaseNotes(payload, clients());
exports.postReadinessSummary = (payload) => handlers.postReadinessSummary(payload, clients());
