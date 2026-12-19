import { chromium } from '@playwright/test';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ka-GE' });
const p = await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,200)));
const bad=[]; p.on('response', r=>{ if (r.url().includes(':4393') && r.status()>=400) bad.push(r.status()+' '+r.request().method()+' '+r.url().replace('http://localhost:4393','').slice(0,70)); });
const email = process.argv[2] || 'coach@downtown.demo';
await p.goto('http://localhost:8393/', {waitUntil:'networkidle', timeout:180000}); await p.waitForTimeout(3000);
console.log('start url:', p.url());
await p.screenshot({path:'/tmp/coach/0-start.png'});
await p.locator('input[type="email"]').fill(email); await p.locator('input[type="password"]').fill('Test1234!');
await p.getByText('ავტორიზაცია', { exact: true }).last().click();
await p.waitForTimeout(6000);
console.log('after login:', p.url());
const shot = async (name) => { await p.waitForTimeout(2500); await p.screenshot({path:`/tmp/coach/${name}.png`, fullPage:true}); console.log(name, p.url().replace('http://localhost:8393',''), '|', (await p.locator('body').innerText()).replace(/\n+/g,' ~ ').slice(0,330)); };
await shot('1-after-login');
for (const [name, path] of (process.argv[3]||'').split(',').filter(Boolean).map(x=>x.split('='))) { await p.goto('http://localhost:8393'+path, {waitUntil:'networkidle', timeout:120000}).catch(()=>{}); await shot(name); }
console.log('errors', errs.slice(0,3), 'bad', bad.slice(0,6));
await b.close();
