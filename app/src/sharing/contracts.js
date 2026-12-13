import { fail } from './errors.js';

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const ENVELOPE_VERSION = 1;
export const isSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
export const isId = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);

export function sourcePath(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\\\x00-\x1f\x7f]/.test(value) || value.split('/').some(p => !p || p === '.' || p === '..'))
    fail(422, 'Invalid source path.');
  return value;
}

function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    fail(422, `Invalid ${label}.`);
}
function string(value, label, max = 16000, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || value.includes('\0')) fail(422, `Invalid ${label}.`);
  return value;
}
function array(value, label, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(422, `Invalid ${label}.`);
}

// Deliberately separate structural validation from local complete-diff verification.
// Only allowlisted prose is accepted. Source evidence is reconstructed from the snapshot.
export function validatePublication(input, snapshot) {
  object(input, ['schemaVersion', 'snapshotId', 'baseSha', 'headSha', 'scope', 'startSha', 'endSha', 'runner', 'model', 'generatedAt', 'result'], 'publication');
  if (input.schemaVersion !== ENVELOPE_VERSION) fail(422, 'Unsupported publication schema version.');
  if (!['full','since','range'].includes(input.scope) || input.scope !== (snapshot?.scope || 'full')) fail(422, 'Walkthrough scope does not match its snapshot.');
  if (input.scope !== 'full' && (input.startSha !== snapshot.startSha || input.endSha !== snapshot.endSha)) fail(409,'The exact scope endpoints do not match.');
  if (!snapshot || input.snapshotId !== snapshot.id || input.baseSha !== snapshot.baseSha || input.headSha !== snapshot.headSha)
    fail(409, 'The walkthrough does not match a registered PR snapshot.');
  if (!['codex', 'claude'].includes(input.runner)) fail(422, 'Invalid reported runner.');
  string(input.model, 'reported model', 100, true);
  if (typeof input.generatedAt !== 'string' || input.generatedAt.length > 40 || !Number.isFinite(Date.parse(input.generatedAt))) fail(422, 'Invalid generation time.');
  const data = input.result;
  object(data, ['anchor', 'slices', 'omittedFiles'], 'result');
  array(snapshot.files, 'snapshot files', 1, 200);
  const files = new Set(snapshot.files.map(f => sourcePath(f.file)));
  const covered = new Set();
  function part(value, slice) {
    const common = ['title', 'explanation', 'file', 'excerpt'];
    const extra = slice ? ['navLabel', 'takeaway', 'next', 'risk', 'riskReason', 'importance', 'importanceReason', 'beats'] : ['rule'];
    object(value, [...common, ...extra], slice ? 'slice' : 'anchor');
    for (const key of common) string(value[key], key, key === 'file' ? 1024 : key === 'title' ? 300 : key === 'excerpt' ? 32000 : 16000);
    if (!files.has(sourcePath(value.file))) fail(422, 'Walkthrough references a file outside the snapshot.');
    covered.add(value.file);
    if (!slice) { string(value.rule, 'anchor rule', 2000); return; }
    string(value.navLabel, 'navigation label', 100);
    string(value.takeaway, 'takeaway', 2000);
    string(value.next, 'transition', 2000, true);
    for (const key of ['risk', 'importance']) {
      if (!['low', 'medium', 'high'].includes(value[key])) fail(422, `Invalid ${key}.`);
      string(value[`${key}Reason`], `${key} reason`, 2000);
    }
    array(value.beats, 'linked paragraphs', 1, 8);
    for (const beat of value.beats) {
      object(beat, ['title', 'text', 'excerpt'], 'linked paragraph');
      string(beat.title, 'paragraph title', 300);
      string(beat.text, 'paragraph text');
      string(beat.excerpt, 'paragraph excerpt', 32000);
    }
  }
  part(data.anchor, false);
  array(data.slices, 'slices', 1, 30);
  data.slices.forEach(slice => part(slice, true));
  array(data.omittedFiles, 'omitted files', 0, 200);
  for (const item of data.omittedFiles) {
    object(item, ['file', 'reason'], 'omitted file');
    if (!files.has(sourcePath(item.file))) fail(422, 'Omitted file is outside the snapshot.');
    string(item.reason, 'omission reason', 2000);
    covered.add(item.file);
  }
  if (files.size !== covered.size) fail(422, 'Every changed file must be accounted for.');
  return { ...structuredClone(data), schemaVersion: 2, evidence: {
    baseSha: snapshot.startSha || snapshot.mergeBaseSha, headSha: snapshot.endSha || snapshot.headSha,
    files: snapshot.files.map(f => f.file), commits: [],
    sourceFiles: Object.fromEntries(snapshot.files.map(f => [f.file, { base: f.base, head: f.head }]))
  } };
}

// Construct the transport payload from saved prose only, never chat, scratch state,
// client-supplied source links, locations, or credentials.
export function publicationEnvelope(run, snapshotId) {
  const pick = (value, keys) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
  const fields = ['title', 'explanation', 'file', 'excerpt'];
  return { schemaVersion: ENVELOPE_VERSION, snapshotId, baseSha: run.baseSha, headSha: run.headSha,
    ...(run.scope && run.scope !== 'full' ? { startSha: run.startSha, endSha: run.endSha } : {}),
    scope: run.scope || 'full', runner: run.runner, model: run.model || '', generatedAt: run.createdAt,
    result: { anchor: pick(run.result.anchor, [...fields, 'rule']),
      slices: run.result.slices.map(slice => ({ ...pick(slice, [...fields, 'navLabel', 'takeaway', 'risk', 'riskReason', 'importance', 'importanceReason']), next: slice.next || '',
        beats: slice.beats?.map(beat => pick(beat, ['title', 'text', 'excerpt'])) })),
      omittedFiles: run.result.omittedFiles.map(item => pick(item, ['file', 'reason'])) } };
}

export async function readJson(request, limit = MAX_UPLOAD_BYTES) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') fail(415, 'Expected application/json.');
  if (Number(request.headers.get('content-length')) > limit) fail(413, 'Request is too large.');
  const bytes=await readBytes(request,limit);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail(400, 'Invalid JSON.'); }
}

export async function readBytes(request,limit=MAX_UPLOAD_BYTES) {
  if (!request.body) fail(400, 'Expected a JSON body.');
  const reader = request.body.getReader();
  let size = 0; const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); fail(413, 'Request is too large.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
