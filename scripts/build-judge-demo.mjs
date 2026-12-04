import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkedBook, textDigest } from '../web/public/js/features/review-workbench/book.mjs';
import { buildOfflineHtml } from '../web/public/js/features/review-workbench/offline.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
export async function buildShippingDemo(appUrl) {
  const [earlierJson, laterJson, engineSource] = await Promise.all([
    read('../samples/previous.review.json'),
    read('../samples/later.policy.json'),
    read('../web/public/js/features/replay-compat-engine.mjs'),
  ]);

  // The approved candidate from the earlier review is the baseline for this comparison.
  const baseline = JSON.parse(earlierJson).candidate;
  const proposal = JSON.parse(laterJson);
  const cases = baseline.book.precedents;
  const disputed = cases.find((entry) => entry.id === 'scope-1');
  if (!disputed) throw new Error('The shipping fixture is missing the disputed scope-1 case.');

  function edition({ book, source }) {
    return { ...checkedBook(book), source, sourceSha256: textDigest(source) };
  }

  const review = buildOfflineHtml({
    title: 'Shipping credit review',
    note: 'A late standard shipment lost its promised credit when the policy changed. Switch the zone from remote to local to see which clause restores it.',
    engineSource,
    baseline: edition(baseline),
    proposal: edition(proposal),
    cases,
    facts: disputed.facts,
  });

  const repository = 'https://github.com/ahmedhabiboviclsu/as-promised';

  const links = `<footer class="review-footer"><nav aria-label="Full application"><a href="${repository}/releases/latest/download/as-promised-src.zip">Download the full app (ZIP)</a><a href="${repository}">Source and setup instructions</a></nav></footer>`;
  const guide = `<header class="sitebar"><div class="sitebar-inner">
    <a class="sitebrand" href="${appUrl}"><span class="brand-mark" aria-hidden="true"></span>As Promised</a>
    <a class="back-app" href="${appUrl}">Open the full As Promised app</a>
  </div></header>`;
  const back = `${appUrl}#/promises?demo=1`;
  const next = `${appUrl}#/tables?demo=3`;
  const step = `<section class="demo-guide" id="shipping-demo" tabindex="-1" aria-label="Guided demo" hidden>
    <p class="demo-progress">Guided demo · Step 2 of 4</p><p class="demo-title"><strong>Change the shipping zone</strong></p>
    <p>Under <strong>Choose the facts</strong>, change <strong>zone</strong> from <strong>remote</strong> to <strong>local</strong>. Leave service and arrival as they are.</p>
    <p class="demo-result">The proposal changes from no credit under S1 to service credit under RegionalCredit. The baseline still grants credit.</p>
    <nav class="demo-actions" aria-label="Demo steps"><a href="${back}">Previous: Promise check</a><a href="#f-zone">Go to zone</a><a class="demo-next" href="${next}">Next: Repair a case</a><a href="${appUrl}">End demo</a></nav></section>`;
  return review
    .replace('<title>Shipping credit review</title>', '<title>Shipping credit review · As Promised</title>')
    .replace('<body>', `<body>${guide}`)
    .replace('<main id="app">', `${step}<main id="app">`)
    .replace('</body>', `<footer class="review-footer"><nav aria-label="Continue walkthrough"><a href="${back}">Previous: Promise check</a><a class="demo-next" href="${next}">Next: Repair a case</a></nav></footer>${links}<script>if(new URLSearchParams(location.search).get('demo') === '2'){const guide=document.getElementById('shipping-demo');guide.hidden=false;guide.focus({preventScroll:true});window.scrollTo(0,0);}</script></body>`)
    .replace(/\r\n/g, '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const hosted = process.argv[3] === '--hosted';
  if (process.argv.length !== (hosted ? 4 : 3) || !process.argv[2]?.trim()) {
    console.error('Usage: node scripts/build-judge-demo.mjs <output-directory> [--hosted]');
    process.exit(2);
  }
  const directory = resolve(process.argv[2]);
  const output = resolve(directory, 'index.html');
  const html = await buildShippingDemo(hosted ? '../' : 'https://ahmedhabiboviclsu.github.io/as-promised/');
  await mkdir(directory, { recursive: true });
  await writeFile(output, html);
  console.log(output);
}
