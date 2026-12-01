/**
 * School document text helpers, shared by the server and the review page's scripts
 * (so no Node imports). The Markdown is a small, safe subset: everything is escaped
 * first, then headings, paragraphs, lists, quotes, bold, italic and links are added
 * back. No raw HTML survives, and links keep only http(s), mailto, tel and #anchors.
 */

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const safeHref = (href: string) => {
	const value = href.trim();
	return /^(https?:\/\/|mailto:|tel:|#)/i.test(value) ? value : '';
};

/** Inline marks on already-escaped text. */
function inline(text: string): string {
	// Links are set aside while bold and italic are applied, so marks never land inside an href.
	const links: string[] = [];
	const marked = text
		.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, href: string) => {
			const url = safeHref(href.replace(/&amp;/g, '&'));
			links.push(url ? `<a href="${escapeHtml(url)}"${/^https?:/i.test(url) ? ' target="_blank" rel="noopener"' : ''}>` : '');
			return `\u0000${links.length - 1}\u0001${label}\u0000/\u0001`;
		})
		.replace(/\*\*(?=\S)([^*]+?)\*\*/g, '<strong>$1</strong>')
		.replace(/(^|[^*\w])\*(?=\S)([^*]+?)\*(?!\w)/g, '$1<em>$2</em>')
		.replace(/(^|[^_\w])_(?=\S)([^_]+?)_(?!\w)/g, '$1<em>$2</em>');
	let open = '';
	return marked.replace(/\u0000(\d+|\/)\u0001/g, (match, key: string) => {
		if (key !== '/') { open = links[Number(key)] ?? ''; return open; }
		const close = open ? '</a>' : '';
		open = '';
		return close;
	});
}

/**
 * Markdown to safe HTML. `headingStart` sets the level a single # maps to (section titles
 * are h2, so a section's own # headings start at h3).
 */
export function renderMarkdown(markdown: string, headingStart = 3): string {
	const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
	const out: string[] = [];
	let paragraph: string[] = [];
	let list: { tag: 'ul' | 'ol'; items: string[] } | null = null;
	let quote: string[] = [];
	const flushParagraph = () => { if (paragraph.length) out.push(`<p>${inline(escapeHtml(paragraph.join(' ')))}</p>`); paragraph = []; };
	const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('')}</${list.tag}>`); list = null; };
	const flushQuote = () => { if (quote.length) out.push(`<blockquote><p>${inline(escapeHtml(quote.join(' ')))}</p></blockquote>`); quote = []; };
	const flush = () => { flushParagraph(); flushList(); flushQuote(); };
	for (const raw of lines) {
		const line = raw.trimEnd();
		if (!line.trim()) { flush(); continue; }
		const heading = /^(#{1,4})\s+(.+)$/.exec(line);
		if (heading) {
			flush();
			const level = Math.min(6, headingStart + heading[1].length - 1);
			out.push(`<h${level}>${inline(escapeHtml(heading[2].replace(/\s+#+$/, '')))}</h${level}>`);
			continue;
		}
		const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
		const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		if (bullet || numbered) {
			flushParagraph(); flushQuote();
			const tag = bullet ? 'ul' : 'ol';
			if (list && list.tag !== tag) flushList();
			list ??= { tag, items: [] };
			list.items.push((bullet ?? numbered)![1]);
			continue;
		}
		const quoted = /^>\s?(.*)$/.exec(line);
		if (quoted) { flushParagraph(); flushList(); quote.push(quoted[1]); continue; }
		// A line indented under a list item continues it.
		if (list && /^\s+\S/.test(raw)) { list.items[list.items.length - 1] += ` ${line.trim()}`; continue; }
		flushList(); flushQuote();
		paragraph.push(line.trim());
	}
	flush();
	return out.join('\n');
}

/** Plain text for previews and search. */
export function markdownToPlain(markdown: string): string {
	return String(markdown ?? '')
		.replace(/^#{1,6}\s+/gm, '').replace(/^\s*[-*+]\s+/gm, '• ').replace(/^>\s?/gm, '')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|__/g, '').replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, '$1$2')
		.replace(/\n{3,}/g, '\n\n').trim();
}

/** A URL-safe slug; sections are matched across versions by it. */
export function slugify(title: string): string {
	return String(title ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';
}

export type DiffPart = { kind: 'same' | 'add' | 'remove'; text: string };

/**
 * Word-level diff of two texts (longest common subsequence). Long texts fall back to
 * comparing whole lines, so the editor stays fast.
 */
export function diffText(before: string, after: string): DiffPart[] {
	const words = (value: string) => value.replace(/\r\n?/g, '\n').match(/\s+|[^\s]+/g) ?? [];
	let a = words(before), b = words(after);
	if (a.length * b.length > 2_000_000) {
		a = before.replace(/\r\n?/g, '\n').split(/(?<=\n)/);
		b = after.replace(/\r\n?/g, '\n').split(/(?<=\n)/);
	}
	// Trim the shared start and end, then LCS the middle.
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
	let endA = a.length, endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
	const midA = a.slice(start, endA), midB = b.slice(start, endB);
	const n = midA.length, m = midB.length;
	const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) {
		table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
	}
	const parts: DiffPart[] = [];
	const push = (kind: DiffPart['kind'], text: string) => {
		const last = parts[parts.length - 1];
		if (last && last.kind === kind) last.text += text; else parts.push({ kind, text });
	};
	if (start) push('same', a.slice(0, start).join(''));
	let i = 0, j = 0;
	while (i < n && j < m) {
		if (midA[i] === midB[j]) { push('same', midA[i]); i += 1; j += 1; }
		else if (table[i + 1][j] >= table[i][j + 1]) { push('remove', midA[i]); i += 1; }
		else { push('add', midB[j]); j += 1; }
	}
	while (i < n) push('remove', midA[i++]);
	while (j < m) push('add', midB[j++]);
	if (endA < a.length) push('same', a.slice(endA).join(''));
	return parts;
}

/** The diff as safe HTML: <ins> for added words, <del> for removed. */
export function diffHtml(before: string, after: string): string {
	return diffText(before, after).map((part) => {
		const text = escapeHtml(part.text);
		return part.kind === 'add' ? `<ins>${text}</ins>` : part.kind === 'remove' ? `<del>${text}</del>` : text;
	}).join('');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
/** Collapse runs of whitespace to one space; quotes are matched on this form. */
export const normalizeSpace = (value: string) => String(value ?? '').replace(/\s+/g, ' ');

/** A section's text as the reader sees it (rendered, tags dropped), whitespace collapsed. */
export function docPlainText(markdown: string): string {
	return normalizeSpace(renderMarkdown(markdown).replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (match, name: string) => ENTITIES[name])).trim();
}

/** Every start index of `quote` in `text` (both whitespace-collapsed). */
export function quoteIndexes(text: string, quote: string): number[] {
	const needle = normalizeSpace(quote).trim();
	const hay = normalizeSpace(text);
	if (!needle) return [];
	const found: number[] = [];
	for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) found.push(at);
	return found;
}

/**
 * Where a comment's quote sits in its section: the stored occurrence when it still
 * exists, else the only match. -1 means unanchored (edited away, or ambiguous).
 */
export function findQuote(text: string, quote: string, occurrence: number | null | undefined): number {
	const found = quoteIndexes(text, quote);
	if (occurrence != null && occurrence >= 0 && occurrence < found.length) return found[occurrence];
	return found.length === 1 ? found[0] : -1;
}
