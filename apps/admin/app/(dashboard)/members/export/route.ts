// @fit/admin — members roster Excel download.
//
// The roster's "Export" button points here rather than at the API: the staff
// session is an httpOnly cookie the browser will not forward as a Bearer token.
// This route re-checks the capability, calls `GET /members/export` with the token
// attached and the roster's own filters, and pipes the workbook straight back.

import { NextResponse } from 'next/server';
import { Permission, listMembersQuerySchema } from '@fit/types';
import { fetchMembersExport } from '@/lib/api';
import { getActiveLocationId } from '@/lib/active-location-server';
import { consoleCanAll } from '@/lib/console-permissions';
import { getConsolePermissions } from '@/lib/permissions-server';

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// Reads the live session cookie + proxies a live response, so never cache.
export const dynamic = 'force-dynamic';

/**
 * `GET /members/export?kind=&search=&planId=&sort=&dir=&view=&frozen=&ids=` — the
 * roster as an `.xlsx`. The branch is resolved the way the roster page resolves
 * it (explicit `?locationId=` → the switcher's cookie → every branch), so the file
 * covers the same people the table was showing.
 */
export async function GET(req: Request): Promise<Response> {
  // A file of every member's phone, address and personal ID is a bulk export,
  // not a screen: it needs the export capability as well as member read. The API
  // re-checks behind its own guards.
  if (
    !consoleCanAll(await getConsolePermissions(), [Permission.MemberRead, Permission.ReportExport])
  ) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const raw = Object.fromEntries(new URL(req.url).searchParams);
  const parsed = listMembersQuerySchema.safeParse(raw);
  const query = parsed.success ? parsed.data : listMembersQuerySchema.parse({});
  const locationId = await getActiveLocationId(raw);
  const ids = typeof raw.ids === 'string' && raw.ids.trim() !== '' ? raw.ids : undefined;

  const upstream = await fetchMembersExport({
    search: query.search,
    kind: query.kind,
    planId: query.planId,
    sort: query.sort,
    dir: query.dir,
    view: query.view,
    frozen: query.frozen || undefined,
    locationId,
    ids,
  });
  if (!upstream.ok || !upstream.body) {
    return NextResponse.json(
      { error: `Export failed (${upstream.status})` },
      { status: upstream.status === 0 ? 502 : upstream.status },
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': XLSX_CONTENT_TYPE,
      'Content-Disposition': `attachment; filename="members-${today}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  });
}
