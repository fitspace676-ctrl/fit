import { chromium } from '@playwright/test';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ka-GE' });
const p = await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,200)));
const calls=[]; p.on('response', r=>{ const u=r.url(); if (u.includes(':4393') && (r.request().method()!=='GET' || r.status()>=400) && r.request().method()!=='OPTIONS') calls.push(r.status()+' '+r.request().method()+' '+u.replace('http://localhost:4393','').slice(0,80)); });
const body = async () => (await p.locator('body').innerText()).replace(/\n+/g,' ~ ');
const shot = async (n) => { await p.waitForTimeout(2500); await p.screenshot({path:`/tmp/coach/${n}.png`, fullPage:true}); console.log('['+n+']', p.url().replace('http://localhost:8393',''), '|', (await body()).slice(0,420)); };
await p.goto('http://localhost:8393/', {waitUntil:'networkidle', timeout:180000}); await p.waitForTimeout(2500);
await p.locator('input[type="email"]').fill('coach@downtown.demo'); await p.locator('input[type="password"]').fill('Test1234!'); await p.getByText('ავტორიზაცია', { exact: true }).last().click(); await p.waitForTimeout(6000);
await shot('10-today');
// open the first agenda row
const row = p.locator('[role="button"], [role="link"]').filter({ hasText: /\d{1,2}:\d{2}/ }).first();
console.log('agenda rows:', await p.locator('[role="button"], [role="link"]').filter({ hasText: /\d{1,2}:\d{2}/ }).count());
await row.click().catch(e=>console.log('row click failed')); await shot('11-class');
console.log('buttons:', (await p.locator('[role="button"]').allInnerTexts()).map(t=>t.trim().replace(/\n+/g,' ')).filter(Boolean).slice(0,24).join(' | '));
console.log('calls', calls, 'errors', errs.slice(0,3));
await b.close();
