// ALICO Business Suite — automated end-to-end check (offline demo mode, no real Firebase).
// Usage: node alico.e2e.mjs <site-url> <screenshot-dir>
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const [, , SITE, OUT] = process.argv;
const STUBS = path.join(path.dirname(new URL(import.meta.url).pathname), 'firebase-stubs');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function newPage(demo) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.route(/cdnjs|googleapis|gstatic\.com\/(?!firebasejs)/, r => r.abort());
  await ctx.route(/gstatic\.com\/firebasejs\/[\d.]+\/([\w-]+)\.js/, r => {
    const name = r.request().url().match(/([\w-]+)\.js$/)[1];
    r.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(path.join(STUBS, `${name}.js`), 'utf8') });
  });
  const page = await ctx.newPage();
  page.jsErrors = [];
  page.on('pageerror', e => page.jsErrors.push(e.message.slice(0, 200)));
  page.on('dialog', d => d.accept());
  if (demo) await page.addInitScript(() => { try { localStorage.setItem('alico_demo', '1'); } catch {} });
  return page;
}
const text = page => page.evaluate(() => document.body.innerText);

// ── 1. Login screen (normal, non-demo start) ──────────────────────────────
{
  const page = await newPage(false);
  await page.goto(SITE); await page.waitForTimeout(1500);
  const t = await text(page);
  check('Login screen shows company name', /ALICO ENTERPRISES/i.test(t));
  check('Login has email sign-in and Google sign-in buttons', /Sign In/.test(t) && /Sign in with Google/i.test(t));
  await page.screenshot({ path: path.join(OUT, '01-login.png') });
  check('No JavaScript errors on the login screen', page.jsErrors.length === 0, page.jsErrors.join(' | '));
}

// ── 2. Workspace (demo mode) ───────────────────────────────────────────────
const page = await newPage(true);
await page.goto(SITE); await page.waitForTimeout(1800);
const go = async v => { await page.evaluate(x => { document.querySelectorAll('.modal-bg').forEach(e => e.remove()); window.go(x); }, v); await page.waitForTimeout(350); };
const clickText = async re => { await page.getByRole('button', { name: re }).first().click(); await page.waitForTimeout(350); };
const tabs = await page.$$eval('.nav-tab', t => t.map(x => x.textContent.trim()));
check('Workspace opens with all menu tabs', tabs.length >= 13, `${tabs.length} tabs`);
await page.screenshot({ path: path.join(OUT, '02-dashboard.png') });

// ── 3. Customer with tricky characters; Edit must reopen it intact ─────────
const TRICKY = `O'Brien & Sons \\ "Traders"`;
await go('parties'); await clickText(/Add Customer/);
await page.fill('#pName', TRICKY); await page.fill('#pPhone', '03001234567');
await clickText(/Save/);
check('Customer with quote, ampersand, backslash saved', (await text(page)).includes('Sons'));
await page.getByRole('button', { name: /Edit/ }).first().click(); await page.waitForTimeout(400);
const editedName = await page.inputValue('#pName').catch(() => '(edit form did not open)');
check('Edit button reopens that customer with the exact name', editedName === TRICKY, editedName);
await page.evaluate(() => { try { window.closeAllMods && window.closeAllMods(); } catch {} document.querySelectorAll('.modal-bg').forEach(e => e.remove()); });

// ── 4. Product ─────────────────────────────────────────────────────────────
await go('products'); await clickText(/Add Product/);
await page.fill('#prName', 'Steel Pipe'); await page.fill('#prSale', '1000'); await page.fill('#prStock', '50');
await clickText(/Save/);
check('Product saved', (await text(page)).includes('Steel Pipe'));

// ── 5. Every document type: Quotation, Challan, Sales Tax Invoice, Commercial Bill ─
async function makeDoc(view, type, tax) {
  await go(view);
  await page.evaluate(t => window.openDocForm(t), type); await page.waitForTimeout(500);
  await page.fill('#fCustName', TRICKY);
  const row = page.locator('#itemsBody tr').first().locator('input');
  await row.nth(0).fill('Steel Pipe'); await row.nth(2).fill('2');
  if (type !== 'Challan') await row.nth(3).fill('1000'); // delivery challans have no prices by design
  if (tax !== undefined && await page.locator('#fTaxRate').count()) await page.selectOption('#fTaxRate', String(tax));
  await page.waitForTimeout(300);
  const formText = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
  await page.getByRole('button', { name: new RegExp(`Save`) }).last().click(); await page.waitForTimeout(600);
  const saved = await page.evaluate(k => (window.DB || window.STATE)[k].length, { Quotation: 'quotations', Challan: 'challans', SalesTaxInvoice: 'salestaxinvoices', CommercialBill: 'commercialbills' }[type]);
  check(`${type} saved`, saved >= 1, `count=${saved}`);
  return formText;
}
await makeDoc('quotations', 'Quotation');
await makeDoc('challans', 'Challan');
const stiForm = await makeDoc('salestax', 'SalesTaxInvoice', 18);
check('Sales tax invoice total = 2 x 1,000 + 18% = 2,360', /2,?360/.test(stiForm), (stiForm.match(/TOTAL[^A-Za-z]*[\d,.]+/i) || [''])[0]);
await makeDoc('commercial', 'CommercialBill');

// Purchase order
await go('purchases');
await page.evaluate(() => window.openPO()); await page.waitForTimeout(500);
await page.fill('#fSuppName', 'Steel Supplier'); 
const prow = page.locator('#itemsBody tr').first().locator('input');
await prow.nth(0).fill('Steel Pipe'); await prow.nth(2).fill('5'); await prow.nth(3).fill('800');
await page.getByRole('button', { name: /Save/ }).last().click(); await page.waitForTimeout(600);
check('Purchase order saved', await page.evaluate(() => (window.DB || window.STATE).purchases.length >= 1));

// ── 6. Edit / Print / WhatsApp buttons on a document with tricky characters ─
await go('quotations');
const editOk = await page.getByRole('button', { name: /Edit/ }).first().click().then(async () => { await page.waitForTimeout(400); return (await page.inputValue('#fCustName').catch(() => '')) === TRICKY; }).catch(() => false);
check('Quotation Edit button works for a name with quote, & and backslash', editOk);
await page.evaluate(() => { try { window.closeAllMods && window.closeAllMods(); } catch {} document.querySelectorAll('.modal-bg').forEach(e => e.remove()); });
await go('quotations');
const waUrls = [];
await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; });
await page.locator('button:has-text("💬")').first().click().catch(() => {}); await page.waitForTimeout(400);
const opened = await page.evaluate(() => window.__opened);
const waText = opened[0] ? decodeURIComponent(opened[0]) : '';
check('WhatsApp share opens with the document details', /QUOTATION/i.test(waText) && /Sons/.test(waText), waText.slice(0, 120));
check('WhatsApp share link points to this site (not the old Netlify address)', waText.includes(new URL(SITE).origin) && !/netlify/i.test(waText), waText.slice(-80));
await page.evaluate(() => { window.__printed = ''; window.print = () => { window.__printed = document.getElementById('printPortal')?.innerText || ''; }; });
await page.evaluate(() => document.querySelectorAll('.modal-bg').forEach(e => e.remove())); // close the "copy message" fallback the app shows when a pop-up is blocked
const prErr = await page.locator('button:has-text("🖨️")').first().click({ timeout: 5000 }).then(() => '', e => String(e.message).split('\n')[0]); await page.waitForTimeout(500);
const printHTML = await page.evaluate(() => window.__printed);
check('Print document builds with customer and item', /Sons/.test(printHTML) && /Steel Pipe/.test(printHTML), prErr || printHTML.slice(0, 80));
await page.evaluate(() => { const p = document.getElementById('printPortal'); if (p) p.innerHTML = ''; });

// ── 7. Convert a quotation to an invoice ───────────────────────────────────
await go('quotations');
const cvtBtn = await page.locator('button:has-text("→")').count();
let cvtVal = '(no convert button)';
if (cvtBtn) { await page.locator('button:has-text("→")').first().click(); await page.waitForTimeout(600); cvtVal = await page.inputValue('#fCustName').catch(e => '(form not found)'); }
check('Convert quotation to next document keeps the customer', cvtVal === TRICKY, `buttons=${cvtBtn} value=${cvtVal}`);
await page.evaluate(() => { try { window.closeAllMods && window.closeAllMods(); } catch {} document.querySelectorAll('.modal-bg').forEach(e => e.remove()); });
await go('quotations');
const qBtns = await page.locator('button:has-text("→")').allTextContents();
check('Quotation has compact convert buttons: Challan, Sales Tax, Comm. Bill', ['Challan','Sales Tax','Comm. Bill'].every(n => qBtns.some(b => b.includes(n))), qBtns.slice(0,3).join(' | '));
await page.locator('button:has-text("→ Sales Tax")').first().click(); await page.waitForTimeout(600);
const stiTitle = await text(page);
check('Quotation to Sales Tax Invoice opens a Sales Tax form with the customer', /Sales Tax/i.test(stiTitle) && (await page.inputValue('#fCustName').catch(() => '')) === TRICKY);
await page.evaluate(() => { document.querySelectorAll('.modal-bg').forEach(e => e.remove()); });
await go('challans');
const cBtns = await page.locator('button:has-text("→")').allTextContents();
check('Challan has Sales Tax and Comm. Bill buttons and no Invoice button', cBtns.length > 0 && cBtns.some(b => b.includes('Sales Tax')) && cBtns.some(b => b.includes('Comm. Bill')) && !cBtns.some(b => /→\s*Invoice/.test(b)), cBtns.join(' | ') || '(no challans listed)');
const btnSize = await page.evaluate(() => { const b = document.querySelector('table tbody tr button.bc'); const r = b.getBoundingClientRect(); return { h: Math.round(r.height), fs: parseFloat(getComputedStyle(b).fontSize) }; });
check('Convert buttons are compact (small text, low height)', btnSize.fs <= 11 && btnSize.h <= 26, JSON.stringify(btnSize));


// ── 8. Payment, expense, bank account ──────────────────────────────────────
await go('payments'); await clickText(/Record Payment/);
await page.fill('#pmtParty', TRICKY); await page.fill('#pmtAmt', '500');
await page.getByRole('button', { name: /Save/ }).last().click(); await page.waitForTimeout(400);
check('Payment recorded', await page.evaluate(() => (window.DB || window.STATE).payments.some(p => +p.amount === 500)));
await go('expenses'); await page.evaluate(() => window.openExpenseForm()); await page.waitForTimeout(400);
await page.fill('#expAmt', '750'); await page.fill('#expDesc', 'Fuel');
await page.evaluate(() => window.saveExpense()); await page.waitForTimeout(400);
check('Expense recorded', await page.evaluate(() => (window.DB || window.STATE).expenses.some(e => +e.amount === 750)));
await go('bank'); await page.evaluate(() => window.openBankForm()); await page.waitForTimeout(400);
await page.fill('#bnkName', 'Main Account'); await page.fill('#bnkBal', '10000');
await page.evaluate(() => window.saveBankAccount()); await page.waitForTimeout(400);
check('Bank account saved', await page.evaluate(() => (window.DB || window.STATE).bankaccounts.some(b => b.name === 'Main Account')));

// ── 9. Every page opens without errors, shows data ─────────────────────────
const before = page.jsErrors.length;
const bad = [];
for (const v of ['dashboard', 'quotations', 'challans', 'salestax', 'commercial', 'purchases', 'parties', 'products', 'payments', 'expenses', 'ledger', 'bank', 'reports', 'audit']) {
  const n = page.jsErrors.length; await go(v);
  const t = await text(page);
  if (page.jsErrors.length !== n || /undefined|NaN|\[object/.test(t)) bad.push(v);
}
check('Every menu page opens without errors, "undefined" or "NaN"', bad.length === 0, bad.join(', '));
await go('reports');
const repT = await text(page);
check('Reports page has the Monthly Sales Tax Report with a PDF/Print button', /Monthly Sales Tax Report/.test(repT) && /Download PDF/.test(repT));
check('Sales tax report lists this month\'s sales tax invoice with GST total', /TOTAL \(\d+ invoice/.test(repT), (repT.match(/TOTAL \(\d+ invoice[^\n]*/) || ['none'])[0]);
const stPrint = await page.evaluate(() => { let called = false; const o = window.print; window.print = () => { called = true; window.__stHtml = document.getElementById('printPortal').innerText; }; printSTReport(); window.print = o; return { called, html: window.__stHtml || '' }; });
check('PDF/Print of the sales tax report builds with month title, invoice and total', stPrint.called && /SALES TAX REPORT/.test(stPrint.html) && /TOTAL/.test(stPrint.html), stPrint.html.slice(0, 120));
await go('ledger');
check('Customer ledger lists the customer', /Sons/.test(await text(page)));
await page.screenshot({ path: path.join(OUT, '03-ledger.png') });

// ── 10. Backup contains everything and restores ────────────────────────────
const backup = await page.evaluate(() => {
  let captured = null; const orig = Blob; window.Blob = function (parts, o) { captured = parts.join(''); return new orig(parts, o); };
  window.exportBackup(); window.Blob = orig; return captured;
});
let parsed = null; try { parsed = JSON.parse(backup); } catch {}
const keys = parsed ? Object.keys(parsed.data) : [];
const need = ['quotations', 'challans', 'invoices', 'salestaxinvoices', 'commercialbills', 'purchases', 'customers', 'suppliers', 'products', 'payments', 'expenses', 'bankaccounts'];
check('Backup file contains every data type', need.every(k => keys.includes(k)), need.filter(k => !keys.includes(k)).join(', ') || 'all present');
check('Backup actually holds the saved sales tax invoice, commercial bill, expense and bank account',
  parsed && parsed.data.salestaxinvoices.length >= 1 && parsed.data.commercialbills.length >= 1 && parsed.data.expenses.length >= 1 && parsed.data.bankaccounts.length >= 1);
const restored = await page.evaluate(async (b) => {
  const db = window.DB || window.STATE; const counts = {}; Object.keys(db).forEach(k => counts[k] = Array.isArray(db[k]) ? db[k].length : 0);
  Object.keys(db).forEach(k => { if (Array.isArray(db[k])) db[k].length = 0; });
  const f = new File([b], 'b.json', { type: 'application/json' });
  window.importBackup({ files: [f] }); await new Promise(r => setTimeout(r, 700));
  const after = {}; Object.keys(counts).forEach(k => after[k] = (window.DB || window.STATE)[k].length);
  return { counts, after };
}, backup);
check('Restoring the backup brings every record back', ['quotations', 'challans', 'salestaxinvoices', 'commercialbills', 'purchases', 'customers', 'products', 'payments', 'expenses', 'bankaccounts'].every(k => restored.after[k] === restored.counts[k] && restored.counts[k] >= 1), JSON.stringify(restored.after));

// ── 11. Data survives a reload ─────────────────────────────────────────────
await page.reload(); await page.waitForTimeout(1500); await go('parties');
check('Data is kept after reload', /Sons/.test(await text(page)));

check('No JavaScript errors during the whole run', page.jsErrors.length === 0, page.jsErrors.join(' | '));
await browser.close();
const passed = results.filter(r => r.ok).length;
console.log(`ALICO: ${passed}/${results.length} passed`);
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ': ' + r.detail}`);
fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ passed, total: results.length, results }, null, 2));
if (passed !== results.length) process.exit(1);
