// Public rate authoring commands: typed-template [name], typed-author <rates.csv|workspace.json>, typed-init <input> <DIR>.
// The engine and argument handling are typed/public-author-cli.mjs; this file only lets the root adapter register them.
// The native typed-workflows forms stay reachable as `native typed-template ...` and `typed-workflows template ...`.
export { handlers } from '../typed/public-author-cli.mjs';
