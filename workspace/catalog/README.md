# Default catalog

Books used when neither `AS_PROMISED_RULEBOOKS` nor `./rulebooks` holds a book.

- `rulebooks/<id>.json`: a checked book `{sha256, book}`, a `{book, source}` document or a raw book.
- `policies/<id>.md`: optional labeled source, `# name` then one `ID. exact sentence` paragraph per rule.

Defaults are read-only. `approve` refuses to change them; copy a book into `./rulebooks` first.
This directory ships empty. Add books as plain files, no code change needed.
