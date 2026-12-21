import { buildSearchIndex } from '@/lib/docs';

export const dynamic = 'force-static';
/** The text of every section of every page, fetched once when someone starts to type in the documentation search. */
export async function GET() { return Response.json(await buildSearchIndex(), { headers: { 'cache-control': 'public, max-age=300' } }); }
