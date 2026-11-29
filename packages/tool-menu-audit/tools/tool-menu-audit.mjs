import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

function measureSchemaBytes(schema, label) {
  if (schema === null || schema === undefined) {
    return { schemaBytes: 0, schemaMissing: true };
  }
  if (typeof schema === 'string') {
    const text = requireText(schema, label, 1_048_576);
    if (!text.trim()) {
      return { schemaBytes: 0, schemaMissing: true };
    }
    return { schemaBytes: Buffer.byteLength(text, 'utf8'), schemaMissing: false };
  }
  if (typeof schema === 'object') {
    const serialized = JSON.stringify(schema);
    return { schemaBytes: Buffer.byteLength(serialized, 'utf8'), schemaMissing: false };
  }
  throw new InputError(label + ' must be a schema object, string, or null.');
}

function normalizeOptionalText(value, label, max = 256) {
  if (value === null || value === undefined) return null;
  const text = requireText(value, label, max).trim();
  return text || null;
}

function normalizeRequiredText(value, label, max = 256) {
  const text = requireText(value, label, max).trim();
  if (!text) {
    throw new InputError(label + ' must be non-empty text.');
  }
  return text;
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const rawCatalogs = requireArray(root.catalogs, 'catalogs');
  const rawObservedCalls = requireArray(root.observedCalls, 'observedCalls');

  const callCountsByServer = new Map();
  const unattributedCalls = [];

  for (let i = 0; i < rawObservedCalls.length; i += 1) {
    const call = requireRecord(rawObservedCalls[i], `observedCalls[${i}]`);
    const server = normalizeOptionalText(call.server, `observedCalls[${i}].server`, 256);
    const tool = normalizeOptionalText(call.tool, `observedCalls[${i}].tool`, 256);

    if (!server || !tool) {
      unattributedCalls.push({
        index: i,
        server,
        tool,
        missingFields: [...(!server ? ['server'] : []), ...(!tool ? ['tool'] : [])],
      });
      continue;
    }

    let toolCounts = callCountsByServer.get(server);
    if (!toolCounts) {
      toolCounts = new Map();
      callCountsByServer.set(server, toolCounts);
    }
    toolCounts.set(tool, (toolCounts.get(tool) ?? 0) + 1);
  }

  const seenServers = new Set();
  const servers = [];
  const allDeferralCandidates = [];

  let totalDefinitions = 0;
  let totalUsedDefinitions = 0;
  let totalUnobservedDefinitions = 0;
  let totalSchemaBytes = 0;
  let totalUsedSchemaBytes = 0;
  let totalUnobservedSchemaBytes = 0;
  let totalMissingSchemaCount = 0;

  for (let i = 0; i < rawCatalogs.length; i += 1) {
    const cat = requireRecord(rawCatalogs[i], `catalogs[${i}]`);
    const serverId = normalizeRequiredText(cat.id, `catalogs[${i}].id`, 256);
    if (seenServers.has(serverId)) {
      throw new InputError(`Duplicate catalog id: ${serverId}.`);
    }
    seenServers.add(serverId);

    const rawTools = requireArray(cat.tools, `catalogs[${i}].tools`);
    const seenToolNames = new Set();
    const serverCallCounts = callCountsByServer.get(serverId) ?? new Map();

    const used = [];
    const unobserved = [];
    let serverTotalBytes = 0;
    let serverUsedBytes = 0;
    let serverUnobservedBytes = 0;
    let serverMissingSchemaCount = 0;

    for (let j = 0; j < rawTools.length; j += 1) {
      const def = requireRecord(rawTools[j], `catalogs[${i}].tools[${j}]`);
      const toolName = normalizeRequiredText(def.name, `catalogs[${i}].tools[${j}].name`, 256);
      if (seenToolNames.has(toolName)) {
        throw new InputError(`Duplicate tool name '${toolName}' in catalog '${serverId}'.`);
      }
      seenToolNames.add(toolName);

      const { schemaBytes, schemaMissing } = measureSchemaBytes(
        def.schema,
        `catalogs[${i}].tools[${j}].schema`
      );
      if (schemaMissing) {
        serverMissingSchemaCount += 1;
      }

      const callCount = serverCallCounts.get(toolName) ?? 0;
      serverTotalBytes += schemaBytes;

      if (callCount > 0) {
        serverUsedBytes += schemaBytes;
        used.push({
          server: serverId,
          name: toolName,
          schemaBytes,
          schemaMissing,
          callCount,
          disposition: 'used',
        });
      } else {
        serverUnobservedBytes += schemaBytes;
        const candidate = {
          server: serverId,
          name: toolName,
          schemaBytes,
          schemaMissing,
          callCount: 0,
          disposition: 'deferral-candidate',
          note: 'Unobserved in supplied calls; deferral candidate only.',
        };
        unobserved.push(candidate);
        allDeferralCandidates.push(candidate);
      }
    }

    used.sort((a, b) => b.schemaBytes - a.schemaBytes || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    unobserved.sort(
      (a, b) => b.schemaBytes - a.schemaBytes || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    );

    totalDefinitions += rawTools.length;
    totalUsedDefinitions += used.length;
    totalUnobservedDefinitions += unobserved.length;
    totalSchemaBytes += serverTotalBytes;
    totalUsedSchemaBytes += serverUsedBytes;
    totalUnobservedSchemaBytes += serverUnobservedBytes;
    totalMissingSchemaCount += serverMissingSchemaCount;

    servers.push({
      id: serverId,
      totalDefinitions: rawTools.length,
      usedCount: used.length,
      unobservedCount: unobserved.length,
      totalSchemaBytes: serverTotalBytes,
      usedSchemaBytes: serverUsedBytes,
      unobservedSchemaBytes: serverUnobservedBytes,
      missingSchemaCount: serverMissingSchemaCount,
      used,
      unobserved,
    });
  }

  servers.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  allDeferralCandidates.sort(
    (a, b) =>
      b.schemaBytes - a.schemaBytes ||
      (a.server < b.server ? -1 : a.server > b.server ? 1 : 0) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );

  const unmatchedObservedCalls = [];
  const serverToolMap = new Map(
    servers.map(s => [s.id, new Set([...s.used.map(t => t.name), ...s.unobserved.map(t => t.name)])])
  );

  for (const [serverId, toolCounts] of callCountsByServer.entries()) {
    const knownTools = serverToolMap.get(serverId);
    for (const [toolName, callCount] of toolCounts.entries()) {
      if (!knownTools || !knownTools.has(toolName)) {
        unmatchedObservedCalls.push({
          server: serverId,
          tool: toolName,
          callCount,
          reason: knownTools ? 'tool-not-in-catalog' : 'server-not-in-catalog',
        });
      }
    }
  }
  unmatchedObservedCalls.sort(
    (a, b) =>
      (a.server < b.server ? -1 : a.server > b.server ? 1 : 0) ||
      (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0)
  );

  const summary =
    `Audited ${totalDefinitions} tool definition(s) across ${servers.length} server(s) (${totalSchemaBytes} UTF-8 schema bytes): ` +
    `${totalUsedDefinitions} used (${totalUsedSchemaBytes} B), ` +
    `${totalUnobservedDefinitions} unobserved deferral candidate(s) (${totalUnobservedSchemaBytes} B).`;

  return {
    summary,
    counts: {
      servers: servers.length,
      definitions: totalDefinitions,
      usedDefinitions: totalUsedDefinitions,
      unobservedDefinitions: totalUnobservedDefinitions,
      observedCalls: rawObservedCalls.length,
      unmatchedObservedCalls: unmatchedObservedCalls.length,
      unattributedCalls: unattributedCalls.length,
      missingSchemaCount: totalMissingSchemaCount,
    },
    bytes: {
      totalSchemaBytes,
      usedSchemaBytes: totalUsedSchemaBytes,
      unobservedSchemaBytes: totalUnobservedSchemaBytes,
    },
    servers,
    deferralCandidates: allDeferralCandidates,
    unmatchedObservedCalls,
    unattributedCalls,
  };
}
