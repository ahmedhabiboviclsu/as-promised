# __SLUG__

This folder holds one checked policy: `rulebooks/__SLUG__.json`, with its Markdown source in `policies/__SLUG__.md`.
The policy is a fictional carrier's rule. A late priority shipment earns a service credit in either zone. Standard and on-time shipments earn no credit. Rule S1 is the default, and rule S2 overrides it.

It needs Node.js 22.12 or newer. It has no dependencies, no install step, and it runs offline.

## Run the policy

    npm start

Open the printed local address (http://127.0.0.1:4177 by default). Choose service, arrival and zone, then check the decision. The page names the deciding clause. Set `PORT` to use another port. Stop the server with Ctrl+C.

## Test the policy

    npm test

The tests check all eight combinations of service, arrival and zone against their expected decisions and deciding clauses. To run the checks through a separate As Promised CLI, set `AS_PROMISED_CLI` to the absolute path of its Node entry point before running `npm test`.

## Use the policy from code

    import { queryPack } from './app.mjs';
    queryPack(process.cwd(), '__SLUG__', { service: 'priority', arrival: 'late', zone: 'remote' });
    // { kind: 'decision', outcome: 'service_credit', deciding: ['S2'], trace: [...] }

`queryPack` reads the checked files on every call. It refuses a rulebook whose sha256 no longer matches its book, and a Markdown file that does not quote the rules exactly.

## Protected examples

The rulebook lists two protected examples: a late priority remote shipment (service credit) and an on-time standard local shipment (no credit). Each records a decision the policy owner approved. A later change to the rules must keep them holding.

## Change the policy

Editing `rulebooks/__SLUG__.json` changes its sha256, so the app refuses to answer until the book is checked again. Change the rule and its Markdown sentence together, then check the result with the As Promised review tools before you replace the rulebook.

The bundled As Promised runtime in `app.mjs` is distributed under the MIT license in `LICENSE-As-Promised.txt`. Keep that notice with any copy of the runtime.
