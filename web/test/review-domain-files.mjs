import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function uploadReviewBooks(page, dir, name, baseline, proposal) {
  async function upload(testid, filename, content, notice) {
    const path = join(dir, filename);
    writeFileSync(path, content);
    // A repaint can replace the input between the CDP node lookup and file selection.
    for (let attempt = 1; ; attempt++) {
      try {
        await page.setFiles(`[data-testid=${testid}]`, [path]);
        break;
      } catch (err) {
        if (attempt >= 5 || !/Could not find node/.test(err.message)) throw err;
        await delay(150);
      }
    }
    await page.waitFor(`document.querySelector('[data-testid=msg]')?.textContent.startsWith(${JSON.stringify(notice)})`, `desk acknowledged ${filename}`);
  }

  await upload('baseline-json', `${name}.baseline.json`, JSON.stringify(baseline.book), `Read the raw baseline "${baseline.book.name}"`);
  await upload('baseline-md', `${name}.baseline.md`, baseline.source, 'Read the baseline Markdown.');
  await upload('proposal-json', `${name}.proposal.json`, JSON.stringify(proposal.book), `Read the proposal "${proposal.book.name}"`);
  await upload('proposal-md', `${name}.proposal.md`, proposal.source, 'Read the proposal Markdown.');
}

export async function downloadReviewReceipt(browser, page, dir) {
  const downloadPath = mkdtempSync(join(dir, 'receipt-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath });
  await page.eval(`document.querySelector('[data-testid=download-receipt]').click()`);
  const deadline = Date.now() + 10000;
  let lastError;
  do {
    const filename = readdirSync(downloadPath).find((name) => name.endsWith('.receipt.json'));
    if (filename) {
      try {
        return JSON.parse(readFileSync(join(downloadPath, filename), 'utf8'));
      } catch (err) {
        // Chromium can expose the final filename before the receipt contents are readable.
        if (!(err instanceof SyntaxError) && !['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(err.code)) throw err;
        lastError = err;
      }
    }
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for a complete .receipt.json download', { cause: lastError });
}
