import { chromium } from '@playwright/test';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ka-GE' });
const p = await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,200)));
let calls=[]; p.on('response', r=>{ const u=r.url(); if (u.includes(':4393') && (r.request().method()!=='GET' || r.status()>=400) && r.request().method()!=='OPTIONS') calls.push(r.status()+' '+r.request().method()+' '+u.replace('http://localhost:4393','').slice(0,70)); });
const body = async () => (await p.locator('body').innerText()).replace(/\n+/g,' ~ ');
const btns = async () => (await p.locator('[role="button"]').allInnerTexts()).map(t=>t.trim().replace(/\n+/g,' ')).filter(Boolean);
const step = async (n, extra='') => { await p.waitForTimeout(2500); await p.screenshot({path:`/tmp/coach/${n}.png`, fullPage:true}); console.log('['+n+']', p.url().replace('http://localhost:8393','').slice(0,70), '| calls:', calls.join(' ; '), extra); calls=[]; };
const go = async (path) => { await p.goto('http://localhost:8393'+path, {waitUntil:'networkidle', timeout:120000}).catch(()=>{}); await p.waitForTimeout(2000); };
await go('/'); await p.locator('input[type="email"]').fill('coach@downtown.demo'); await p.locator('input[type="password"]').fill('Test1234!'); await p.getByText('ავტორიზაცია', { exact: true }).last().click(); await p.waitForTimeout(6000); calls=[];
// 1 attendance
await go('/coach/schedule/class/cmxn9dy4900ht5jc6mt3b6e2j');
await p.getByRole('button', { name: 'მონიშნე, რომ Nino Kapanadze მოვიდა' }).click(); await step('20-attended');
await p.getByRole('button', { name: 'მონიშნე, რომ Luka Gelashvili არ მოვიდა' }).click(); await step('21-noshow', '| '+(await body()).slice(-260));
// 2 open a slot
await go('/coach/schedule/new-slot'); await step('22-newslot', '| '+(await body()).slice(0,400)+' || btns: '+(await btns()).join(' | ').slice(0,300)+' || inputs: '+(await p.locator('input,select,textarea').evaluateAll(els=>els.map(e=>e.tagName+':'+e.type+':'+(e.placeholder||e.getAttribute('aria-label')||'')+'='+e.value)).then(a=>a.join(' , '))));
console.log('errors', errs.slice(0,3));
await b.close();
