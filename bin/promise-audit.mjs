#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { preparePolicy, AuditInputError } from '../src/audit.mjs';

const [previousPath, laterPath, ...extra] = process.argv.slice(2);
if (!previousPath || !laterPath || extra.length > 0) {
  process.stderr.write('Usage: node bin/promise-audit.mjs previous.review.json later.policy.json\n');
  process.exit(2);
}

function read(path, label) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new AuditInputError(`${label} file "${path}" cannot be read: ${e.code ?? e.message}`);
  }
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new AuditInputError(`${label} file "${path}" is not valid JSON: ${e.message}`);
  }
}

try {
  const previous = read(previousPath, 'Previous review');
  const later = read(laterPath, 'Later policy');
  const report = preparePolicy(later).audit(previous);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (e) {
  if (e instanceof AuditInputError) {
    process.stderr.write(`promise-audit: ${e.message}\n`);
    process.exit(2);
  }
  throw e;
}
