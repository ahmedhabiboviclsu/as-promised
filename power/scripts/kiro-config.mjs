// The Kiro hook and agent configuration this Power ships, and the two ways its commands find the Power.
//
// A hook command or an MCP server command in a Kiro configuration file is a plain string. Kiro runs it from the
// project's working directory, which is usually NOT the folder the Power lives in, so `node power/scripts/x.mjs`
// only works when the project happens to hold a folder named `power`. Two forms are supported here, and
// test/kiro-config.test.mjs runs both from an unrelated working directory:
//
//   "resolve"   (the files in hooks/, agents/ and, for this repository, .kiro/): the command is a short
//               `node -e` launcher that looks for the Power and runs the named script with the same stdin, arguments
//               and exit code. It tries, in order: $LOOM_POWER_DIR; then, from the working directory and every parent
//               folder, `<dir>/power` and `<dir>/node_modules/as-promised/power`. A folder counts only if its
//               plugin.json is named loom-rebuild-review. When none is found the command exits 1 and says so on stderr.
//   "absolute"  (written by scripts/install-kiro.mjs): the path of the Power that ran the installer is written into
//               the project's own hook and agent files, so they resolve from any working directory without a search.
//
// This module only builds text. It reads and writes nothing.
import { posix } from 'node:path';

export const POWER_NAME = 'loom-rebuild-review';

// The launcher source. It uses no `$`, backtick, backslash or double quote, so one string is safe inside a JSON
// string and inside double quotes in cmd.exe, PowerShell-launched cmd and POSIX shells alike.
export const LAUNCHER = [
  "const p=require('path'),f=require('fs'),c=require('child_process'),r=process.argv[1],e=process.env.LOOM_POWER_DIR,s=[];",
  "if(e)s.push(p.resolve(e));",
  "for(let d=process.cwd();;d=p.dirname(d)){s.push(p.join(d,'power'),p.join(d,'node_modules','as-promised','power'),p.join(d,'node_modules','precedent-loom','power'));if(p.dirname(d)===d)break}",
  `const ok=x=>{try{return JSON.parse(f.readFileSync(p.join(x,'plugin.json'),'utf8')).name==='${POWER_NAME}'&&f.existsSync(p.join(x,r))}catch{return false}};`,
  "const h=s.find(ok);",
  "if(!h){console.error('loom: the loom-rebuild-review Power was not found from '+process.cwd()+'. Set LOOM_POWER_DIR to its folder, or run node <power>/scripts/install-kiro.mjs --target <project> --apply.');process.exit(1)}",
  "process.exit(c.spawnSync(process.execPath,[p.join(h,r),...process.argv.slice(2)],{stdio:'inherit'}).status??1)",
].join('');

const RELATIVE_SCRIPTS = {
  check: 'scripts/check-on-save.mjs',
  redraft: 'scripts/redraft.mjs',
  server: 'server/index.mjs',
  draftServer: 'server/draft-index.mjs',
};

/** Shell command line (hook `command`) for a script path under the Power. */
export function hookCommand(script, { mode = 'resolve', powerDir } = {}) {
  if (mode === 'absolute') return `node "${absoluteOf(powerDir, script)}"`;
  return `node -e "${LAUNCHER}" ${script}`;
}

/** `{ command, args }` of an MCP server entry in an agent file. */
export function serverEntry(script, { mode = 'resolve', powerDir } = {}) {
  if (mode === 'absolute') return { command: 'node', args: [absoluteOf(powerDir, script)] };
  return { command: 'node', args: ['-e', LAUNCHER, script] };
}

function absoluteOf(powerDir, script) {
  if (typeof powerDir !== 'string' || powerDir === '') throw new Error('absolute mode needs the Power folder');
  const dir = powerDir.replace(/\\/g, '/');
  if (!/^([A-Za-z]:)?\//.test(dir)) throw new Error(`the Power folder must be an absolute path: ${powerDir}`);
  if (/["\r\n]/.test(dir)) throw new Error('the Power folder path contains a character that cannot be quoted in a command');
  return posix.join(dir, script);
}

export function hookDocuments(options = {}) {
  return {
    'check-on-rule-save.json': {
      version: 'v1',
      hooks: [{
        name: 'loom-check-on-rule-save',
        description: 'Read-only save verification. When a rule book (rulebooks/<name>.json, *.book.json, or a .json in catalog/, books/, rulebooks/ or .loom/books/) or its labeled source (policies/<name>.md, *.source.md) is saved, check that the book loads, that each rule\'s sentence still matches its labeled source paragraph, and that its saved promises still hold. Writes nothing. Exit 1 for a book that does not load, an approved rule that differs from its source, or an approved promise that the later policy reverses (the save is refused with the case, the expected and actual outcome, and the deciding rule). Other findings are reported to the owner and exit 0. A saved file outside the project, or one that is not a rule book or source, is named as ignored and exits 0.',
        trigger: 'PostFileSave',
        matcher: '(\\.source\\.md$)|(\\.book\\.json$)|((^|[\\\\/])(catalog([\\\\/](rulebooks|books))?|workspace[\\\\/]catalog|books|rulebooks|\\.loom[\\\\/]books)[\\\\/][^\\\\/]+\\.json$)|((^|[\\\\/])policies[\\\\/][^\\\\/]+\\.md$)',
        action: { type: 'command', command: hookCommand(RELATIVE_SCRIPTS.check, options) },
        timeout: 30,
        enabled: true,
      }],
    },
    'redraft-on-source-change.json': {
      version: 'v1',
      hooks: [{
        name: 'loom-redraft-on-source-change',
        description: 'OFF BY DEFAULT. When a labeled policy source is saved (a policies/<name>.md beside a rule book, or a *.source.md), rebuild its draft rule book into the drafts directory (.runtime/drafts). Draft only: changed rules become status draft, no book or expected outcome is edited, nothing is approved. Set enabled to true to use it.',
        trigger: 'PostFileSave',
        matcher: '(\\.source\\.md$)|((^|[\\\\/])policies[\\\\/][^\\\\/]+\\.md$)',
        action: { type: 'command', command: hookCommand(RELATIVE_SCRIPTS.redraft, options) },
        timeout: 30,
        enabled: false,
      }],
    },
  };
}

export function agentDocument(options = {}) {
  const absolute = options.mode === 'absolute';
  return {
    name: 'loom-drafter',
    description: 'Draft-only agent for rule books. It reads policy text, drafts rule books and checks them with the As Promised tools. It cannot write files, run shell commands, search the web or approve anything. The only file it can create is a draft, through save_draft, and that call asks first. The native form writes .runtime/drafts/<name>.draft.json (or <name>.draft.json in $LOOM_DRAFTS_DIR when that is set); the legacy {name, json} form writes rulebooks/drafts/<name>.json only over an existing checked book of that name, keeping its inputs and derived values, and only when every rule is a draft. It never writes a book, a policy or a catalog file.',
    prompt: 'You draft rule books for the policy owner. You never decide what a policy means.\n\nWhat you may do:\n- Read policy text and existing books (list_books, decide, explain, consult on the read-only loom server).\n- Build a draft from labeled policy text with draft_rules. It writes nothing.\n- Save that draft with save_draft, only when the user asks. It writes one <name>.draft.json into the drafts directory and nothing else.\n- Check a draft with verify_draft and report every finding.\n\nRules that never bend:\n- A draft has no authority. Changed, new and removed rules stay status draft. Never mark a rule approved, never write an approver\'s name, and never invent a source sentence. A person approves outside this agent.\n- The policy owner decides expected outcomes. Never edit, delete or loosen a promise or its expected value. If verify_draft reports a promise as reversed or undecided, show the case, its facts, the clause and the conflict, then ask the owner.\n- Quote sources exactly as returned.\n- A new draft has no fields or conditions. Say so and ask the owner to define them; do not guess them.\n- You have no write, shell or web tools by design. If a task needs them, say what is needed and stop.',
    mcpServers: {
      loom: serverEntry(RELATIVE_SCRIPTS.server, options),
      'loom-draft': serverEntry(RELATIVE_SCRIPTS.draftServer, options),
    },
    tools: ['read', '@loom', '@loom-draft'],
    excludedTools: ['write', 'shell', 'web', 'subagent'],
    includeMcpJson: false,
    includePowers: false,
    permissions: {
      rules: [
        { capability: 'fs_read', match: ['**'], effect: 'allow' },
        { capability: 'fs_read', match: ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/id_rsa*'], effect: 'deny' },
        { capability: 'fs_write', match: ['**'], effect: 'deny' },
        { capability: 'shell', match: ['*'], effect: 'deny' },
        { capability: 'mcp', match: ['loom/*', 'loom-draft/draft_rules', 'loom-draft/list_drafts', 'loom-draft/verify_draft'], effect: 'allow' },
        { capability: 'mcp', match: ['loom-draft/save_draft'], effect: 'ask' },
      ],
    },
    resources: [
      ...(absolute ? [] : ['file://.kiro/steering/owner-expectations.md']),
      absolute ? `skill://${posix.join(options.powerDir.replace(/\\/g, '/'), 'skills/check-promise/SKILL.md')}` : 'skill://power/skills/check-promise/SKILL.md',
    ],
    welcomeMessage: 'Draft-only. I can draft and check rule books, and ask before saving a draft. I cannot approve a rule or change an expected outcome.',
  };
}

export const serialize = (doc) => `${JSON.stringify(doc, null, 2)}\n`;
