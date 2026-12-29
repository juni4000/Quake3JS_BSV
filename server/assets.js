import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_BASES = new Set(['baseq3', 'baseoa']);
const ENGINE_FILES = new Set(['ioquake3.js', 'ioquake3.wasm']);

function decodePath(urlPath) {
  try {
    return decodeURIComponent(String(urlPath || ''));
  } catch {
    return null;
  }
}

function hasUnsafeSegment(parts) {
  return parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0') || part.includes('\\'));
}

function insideRoot(root, candidate) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
}

function realFileInside(root, candidate) {
  if (!fs.existsSync(candidate)) return null;
  const realRoot = fs.realpathSync(root);
  const realFile = fs.realpathSync(candidate);
  if (!insideRoot(realRoot, realFile)) return null;
  const stat = fs.statSync(realFile);
  if (!stat.isFile()) return null;
  return realFile;
}

export function resolveGameAsset(dataDir, urlPath) {
  const decoded = decodePath(urlPath);
  if (decoded == null) return null;
  const parts = decoded.split('/').filter((part, index, all) => !(part === '' && (index === 0 || index === all.length - 1)));
  if (hasUnsafeSegment(parts)) return null;

  let base;
  let relative;
  if (parts.length === 2 && ALLOWED_BASES.has(parts[0]) && parts[1].endsWith('.pk3') && !parts[1].includes('/')) {
    base = parts[0];
    relative = parts[1];
  } else if (
    parts.length === 3
    && ALLOWED_BASES.has(parts[0])
    && parts[1] === 'vm'
    && parts[2].endsWith('.qvm')
  ) {
    base = parts[0];
    relative = path.join('vm', parts[2]);
  } else {
    return null;
  }

  const root = path.join(dataDir, base);
  const candidate = path.join(root, relative);
  if (!insideRoot(root, candidate)) return null;
  const realFile = realFileInside(root, candidate);
  if (!realFile) return null;
  if (relative.endsWith('.pk3') && !realFile.endsWith('.pk3')) return null;
  if (relative.endsWith('.qvm') && !realFile.endsWith('.qvm')) return null;
  return realFile;
}

export function resolveEngineAsset(engineDir, urlPath) {
  const decoded = decodePath(urlPath);
  if (decoded == null) return null;
  const parts = decoded.split('/').filter((part, index, all) => !(part === '' && (index === 0 || index === all.length - 1)));
  if (parts.length !== 1 || hasUnsafeSegment(parts) || !ENGINE_FILES.has(parts[0])) return null;
  const candidate = path.join(engineDir, parts[0]);
  if (!insideRoot(engineDir, candidate)) return null;
  return realFileInside(engineDir, candidate);
}

export function sendAllowedFile(res, filePath) {
  if (!filePath) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.sendFile(filePath);
}
