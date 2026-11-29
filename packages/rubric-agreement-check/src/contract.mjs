import { open } from 'node:fs/promises';

export const fixtureLimit = 1024 * 1024;
export const exitCodes = { pass: 0, fail: 1, unknown: 2, invalid: 3, error: 4 };

export class FixtureInputError extends TypeError {}

export class FixtureError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export async function loadFixture(path) {
  let handle;
  try {
    handle = await open(path, 'r');
    const info = await handle.stat();
    if (!info.isFile() || info.size > fixtureLimit) {
      throw new FixtureError('FIXTURE_SIZE', 'Supply a regular JSON fixture of at most 1 MiB.');
    }

    const bytes = Buffer.alloc(fixtureLimit + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await handle.read(bytes, size, bytes.length - size, size);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }

    if (size > fixtureLimit) {
      throw new FixtureError('FIXTURE_SIZE', 'Supply a regular JSON fixture of at most 1 MiB.');
    }

    let input;
    try {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
      input = JSON.parse(source);
    } catch {
      throw new FixtureError('FIXTURE_JSON', 'Supply valid UTF-8 JSON.');
    }
    if (input === null || typeof input !== 'object' || Array.isArray(input) || input.schemaVersion !== 1) {
      throw new FixtureError('FIXTURE_SCHEMA', 'The fixture must be an object with schemaVersion 1.');
    }
    return input;
  } catch (error) {
    if (error instanceof FixtureError) throw error;
    throw new FixtureError('FIXTURE_READ', 'Could not read the specified fixture.');
  } finally {
    if (handle) await handle.close();
  }
}

export function validateResult(result) {
  if (!result || !['pass', 'fail', 'unknown'].includes(result.status) ||
      !Array.isArray(result.findings) || !result.details || typeof result.details !== 'object' ||
      Array.isArray(result.details)) {
    throw new Error('Unexpected evaluator result.');
  }
  for (const finding of result.findings) {
    if (!finding || typeof finding.path !== 'string' ||
        typeof finding.message !== 'string' || typeof finding.code !== 'string') {
      throw new Error('Unexpected evaluator finding.');
    }
  }
  return result;
}
