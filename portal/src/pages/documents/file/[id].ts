import type { APIRoute } from 'astro';
import { readDocumentBytes } from '@tca/school';

export const prerender = false;

/**
 * An uploaded document's file, for anyone the shared rule lets see it (canSee): families, staff
 * and admins. /g/documents/file?id= (families only) stays for older links.
 */
export const GET: APIRoute = async ({ params, url, locals }) => {
	const family = locals.family;
	if (!family) return new Response('Sign in required.', { status: 401 });
	const roles = (locals.roles ?? family.roles) as string[];
	const file = await readDocumentBytes({ id: family.id, roles }, String(params.id ?? ''));
	if (!file) return new Response('That document is not available to you.', { status: 404 });
	// ?inline=1 lets a PDF show in the page's preview; everything else downloads.
	const inline = url.searchParams.get('inline') === '1' && file.contentType === 'application/pdf';
	return new Response(Buffer.from(file.data), {
		headers: {
			'content-type': file.contentType || 'application/octet-stream',
			'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${file.name.replace(/["\r\n]/g, '')}"`,
			'x-content-type-options': 'nosniff',
			'cache-control': 'private, no-store',
		},
	});
};
