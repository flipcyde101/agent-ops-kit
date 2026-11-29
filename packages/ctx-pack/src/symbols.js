const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);

export function extractSymbols(content, ext) {
  const symbols = [];
  const lines = content.split(/\r?\n/);

  if (JS_EXTS.has(ext)) {
    const fnRegex = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/;
    const classRegex = /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z0-9_$]+)/;
    const constExportRegex = /^\s*export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let match = fnRegex.exec(line);
      if (match) {
        symbols.push({ kind: 'function', name: match[1], line: i + 1 });
        continue;
      }
      match = classRegex.exec(line);
      if (match) {
        symbols.push({ kind: 'class', name: match[1], line: i + 1 });
        continue;
      }
      match = constExportRegex.exec(line);
      if (match) {
        symbols.push({ kind: 'export', name: match[1], line: i + 1 });
      }
    }
    return symbols;
  }

  if (ext === '.py') {
    const pyDef = /^(?:async\s+)?def\s+([A-Za-z0-9_]+)/;
    const pyClass = /^class\s+([A-Za-z0-9_]+)/;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let match = pyClass.exec(line);
      if (match) {
        symbols.push({ kind: 'class', name: match[1], line: i + 1 });
        continue;
      }
      match = pyDef.exec(line);
      if (match) {
        symbols.push({ kind: 'def', name: match[1], line: i + 1 });
      }
    }
  }

  return symbols;
}
