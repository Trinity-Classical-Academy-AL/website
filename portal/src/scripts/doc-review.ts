import { diffHtml, renderMarkdown } from '@tca/school/doc-text';

/**
 * The document review workspace (/staff/documents/<slug>):
 * - highlights each comment's quoted passage (the stored occurrence of the quote in its
 *   section's text, matched with whitespace collapsed exactly as the server does);
 * - lines the comment cards up beside their passages on wide screens (the phone copy
 *   shows the rail as a side sheet instead);
 * - clicking a highlight activates its card and vice versa; ↑/↓ step through open ones;
 * - selecting text in a section shows a Comment button that opens the composer with
 *   the quote and its occurrence filled in;
 * - the in-place section editor previews Markdown and diffs against the published text.
 * The layout renders the page twice (desktop and phone shells), so everything is scoped
 * to its own [data-sd-root].
 */

type Point = { node: Text; offset: number };
type TextMap = { text: string; points: Point[] };

/** The section body's text with whitespace collapsed, and where each character lives. */
function textMap(body: HTMLElement): TextMap {
	const points: Point[] = [];
	let text = '';
	const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		const value = node.data;
		for (let i = 0; i < value.length; i += 1) {
			if (/\s/.test(value[i])) {
				if (!text.length || text.endsWith(' ')) continue;
				text += ' ';
			} else text += value[i];
			points.push({ node, offset: i });
		}
	}
	return { text, points };
}

const collapse = (value: string) => value.replace(/\s+/g, ' ').trim();
function indexes(text: string, quote: string): number[] {
	const found: number[] = [];
	if (!quote) return found;
	for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) found.push(at);
	return found;
}
/** Same rule as the server's findQuote: the stored occurrence, else the only match. */
function locate(text: string, quote: string, occurrence: number | null): number {
	const found = indexes(text, collapse(quote));
	if (occurrence !== null && occurrence >= 0 && occurrence < found.length) return found[occurrence];
	return found.length === 1 ? found[0] : -1;
}

/** Wrap text [start, end) of the map in <mark>s (one per text node), last node first. */
function wrap(map: TextMap, start: number, end: number, threadId: string): HTMLElement[] {
	const byNode = new Map<Text, { from: number; to: number }>();
	for (let i = start; i < end; i += 1) {
		const point = map.points[i];
		if (!point) break;
		const span = byNode.get(point.node);
		if (span) span.to = point.offset + 1; else byNode.set(point.node, { from: point.offset, to: point.offset + 1 });
	}
	const marks: HTMLElement[] = [];
	for (const [node, span] of [...byNode.entries()].reverse()) {
		const middle = node.splitText(span.from);
		middle.splitText(span.to - span.from);
		const mark = document.createElement('mark');
		mark.className = 'sd-hl';
		mark.dataset.sdMark = threadId;
		middle.replaceWith(mark);
		mark.append(middle);
		marks.unshift(mark);
	}
	return marks;
}

function bind(root: HTMLElement) {
	if (root.dataset.sdBound) return;
	root.dataset.sdBound = 'true';
	const phone = Boolean(root.closest('.shell-m'));
	const rail = root.querySelector<HTMLElement>('[data-sd-rail]');
	const cardsBox = root.querySelector<HTMLElement>('[data-sd-cards]');
	const cards = [...root.querySelectorAll<HTMLElement>('[data-sd-thread]')];
	const composer = root.querySelector<HTMLElement>('[data-sd-composer]');
	const float = root.querySelector<HTMLButtonElement>('[data-sd-float]');
	const sectionOf = (id: string) => root.querySelector<HTMLElement>(`[data-sd-section="${CSS.escape(id)}"].sd-sec`);
	const marks = new Map<string, HTMLElement[]>();
	let composerAt = 0;

	// 1. Highlights. A quote that can't be found marks its section heading instead.
	for (const card of cards) {
		const section = sectionOf(card.dataset.sdSection ?? '');
		const body = section?.querySelector<HTMLElement>('[data-sd-body]');
		const quote = card.dataset.sdQuote ?? '';
		const occurrence = card.dataset.sdOcc ? Number(card.dataset.sdOcc) : null;
		let found: HTMLElement[] = [];
		if (body && quote) {
			const map = textMap(body);
			const at = locate(map.text, quote, occurrence);
			if (at >= 0) found = wrap(map, at, at + collapse(quote).length, card.dataset.sdThread!);
		}
		if (found.length) {
			if (card.dataset.sdStatus === 'resolved') found.forEach((mark) => mark.classList.add('done'));
			marks.set(card.dataset.sdThread!, found);
		} else {
			card.classList.add('loose');
			section?.querySelector('[data-sd-head]')?.classList.add('sd-flag');
		}
	}

	// 2. Cards beside their passages (wide screens). Each card goes as close to its anchor as the one above allows.
	const anchorTop = (card: HTMLElement) => {
		const target = marks.get(card.dataset.sdThread ?? '')?.[0] ?? sectionOf(card.dataset.sdSection ?? '')?.querySelector<HTMLElement>('[data-sd-head]');
		return target && cardsBox ? target.getBoundingClientRect().top - cardsBox.getBoundingClientRect().top : 0;
	};
	function layout() {
		if (phone || !cardsBox || getComputedStyle(rail!).position === 'fixed') { cardsBox?.classList.remove('aligned'); return; }
		cardsBox.classList.add('aligned');
		const items = cards.map((card) => ({ card, top: anchorTop(card) }));
		if (composer && !composer.hidden) items.push({ card: composer, top: composerAt });
		const active = items.find((item) => item.card.classList.contains('on'));
		items.sort((a, b) => a.top - b.top);
		let floor = 0;
		for (const item of items) {
			item.card.style.top = `${Math.max(item.top, floor)}px`;
			floor = Math.max(item.top, floor) + item.card.offsetHeight + 10;
		}
		// Keep the active card exactly beside its passage: shift the cards above it up when there's room.
		if (active) {
			const at = items.indexOf(active);
			let ceiling = active.top;
			active.card.style.top = `${ceiling}px`;
			for (let i = at - 1; i >= 0; i -= 1) {
				const top = Math.min(parseFloat(items[i].card.style.top), ceiling - items[i].card.offsetHeight - 10);
				items[i].card.style.top = `${Math.max(0, top)}px`;
				ceiling = Math.max(0, top);
			}
			floor = active.top + active.card.offsetHeight + 10;
			for (let i = at + 1; i < items.length; i += 1) {
				const top = Math.max(items[i].top, floor);
				items[i].card.style.top = `${top}px`;
				floor = top + items[i].card.offsetHeight + 10;
			}
		}
		cardsBox.style.minHeight = `${floor}px`;
	}

	// 3. Activate: card <-> passage.
	const openRail = () => rail?.classList.add('open');
	function activate(id: string, scroll: 'card' | 'text' | 'none') {
		for (const card of cards) card.classList.toggle('on', card.dataset.sdThread === id);
		for (const [thread, list] of marks) list.forEach((mark) => mark.classList.toggle('on', thread === id));
		layout();
		const card = cards.find((item) => item.dataset.sdThread === id);
		if (!card) return;
		if (phone) openRail();
		if (scroll === 'text') {
			const target = marks.get(id)?.[0] ?? sectionOf(card.dataset.sdSection ?? '')?.querySelector('[data-sd-head]');
			target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
		} else if (scroll === 'card') card.scrollIntoView({ behavior: 'smooth', block: phone ? 'start' : 'nearest' });
		stepLabel();
	}
	root.addEventListener('click', (event) => {
		const target = event.target as HTMLElement;
		const mark = target.closest<HTMLElement>('[data-sd-mark]');
		if (mark) { activate(mark.dataset.sdMark!, 'card'); return; }
		const goto = target.closest<HTMLElement>('[data-sd-goto]');
		if (goto) { activate(goto.closest<HTMLElement>('[data-sd-thread]')!.dataset.sdThread!, 'text'); return; }
		const card = target.closest<HTMLElement>('[data-sd-thread]');
		if (card && !card.classList.contains('on') && !target.closest('form,button,textarea,a')) activate(card.dataset.sdThread!, 'text');
		const jump = target.closest<HTMLAnchorElement>('[data-sd-jump]');
		const anchor = jump && root.querySelector<HTMLElement>(`[data-sd-anchor="${CSS.escape(jump.dataset.sdJump ?? '')}"]`);
		if (jump && anchor) { event.preventDefault(); anchor.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
	});

	// Previous / next open comment.
	const open = () => cards.filter((card) => card.dataset.sdStatus === 'open');
	const stepN = root.querySelector('[data-sd-step-n]');
	function stepLabel() {
		if (!stepN) return;
		const list = open(), at = list.findIndex((card) => card.classList.contains('on'));
		stepN.textContent = at >= 0 ? `${at + 1} of ${list.length}` : '';
	}
	for (const button of root.querySelectorAll<HTMLButtonElement>('[data-sd-step]')) button.addEventListener('click', () => {
		const list = open();
		if (!list.length) return;
		const at = list.findIndex((card) => card.classList.contains('on'));
		const next = list[(at + Number(button.dataset.sdStep) + list.length) % list.length] ?? list[0];
		activate(next.dataset.sdThread!, 'text');
	});
	stepLabel();

	// Phone: the rail is a side sheet.
	root.querySelector('[data-sd-rail-open]')?.addEventListener('click', openRail);
	root.querySelector('[data-sd-rail-close]')?.addEventListener('click', () => rail?.classList.remove('open'));

	// 4. Select to comment.
	const readOnly = root.hasAttribute('data-sd-readonly') || !composer;
	let pending: { section: string; quote: string; occurrence: number; top: number } | null = null;
	function selectionInfo() {
		const selection = document.getSelection();
		if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
		const range = selection.getRangeAt(0);
		const start = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest<HTMLElement>('[data-sd-body]');
		const end = (range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement)?.closest<HTMLElement>('[data-sd-body]');
		if (!start || start !== end || !root.contains(start)) return null;
		const map = textMap(start);
		// Character i is selected when both its start and end sit inside the range.
		let from = -1, to = -1;
		for (let i = 0; i < map.points.length; i += 1) {
			const { node, offset } = map.points[i];
			if (range.comparePoint(node, offset) === 0 && range.comparePoint(node, offset + 1) === 0) { if (from < 0) from = i; to = i + 1; }
		}
		if (from < 0) return null;
		while (map.text[from] === ' ' && from < to) from += 1;
		while (map.text[to - 1] === ' ' && to > from) to -= 1;
		const quote = map.text.slice(from, to);
		if (quote.length < 2) return null;
		const occurrence = indexes(map.text, quote).filter((index) => index < from).length;
		const rect = range.getBoundingClientRect();
		const box = root.getBoundingClientRect();
		return { section: start.closest<HTMLElement>('.sd-sec')!.dataset.sdSection!, quote, occurrence, rect, box };
	}
	function showFloat() {
		if (readOnly || !float) return;
		const info = selectionInfo();
		if (!info) { float.hidden = true; pending = null; return; }
		pending = { section: info.section, quote: info.quote, occurrence: info.occurrence, top: info.rect.top - (cardsBox?.getBoundingClientRect().top ?? 0) };
		float.hidden = false;
		float.style.top = `${info.rect.bottom - info.box.top + 6}px`;
		float.style.left = `${Math.min(info.rect.right - info.box.left, info.box.width - 110)}px`;
	}
	document.addEventListener('selectionchange', () => { if (float && !float.hidden && !selectionInfo()) float.hidden = true; });
	root.addEventListener('mouseup', () => setTimeout(showFloat, 0));
	root.addEventListener('keyup', (event) => { if (event.shiftKey) showFloat(); });
	root.addEventListener('touchend', () => setTimeout(showFloat, 300));
	float?.addEventListener('mousedown', (event) => event.preventDefault());
	float?.addEventListener('click', () => {
		if (!pending || !composer) return;
		const set = (key: string, value: string) => { const node = composer.querySelector<HTMLElement>(`[data-sd-f="${key}"]`); if (node instanceof HTMLInputElement) node.value = value; else if (node) node.textContent = value; };
		set('section', pending.section); set('quote', pending.quote); set('occurrence', String(pending.occurrence)); set('preview', pending.quote);
		composerAt = pending.top;
		composer.hidden = false;
		float.hidden = true;
		for (const card of cards) card.classList.remove('on');
		if (phone) openRail();
		layout();
		composer.querySelector('textarea')?.focus({ preventScroll: !phone });
	});
	composer?.querySelector('[data-sd-cancel]')?.addEventListener('click', () => { composer.hidden = true; layout(); });

	// 5. In-place editor: live preview and changes.
	const editor = root.querySelector<HTMLFormElement>('[data-sd-editor]');
	if (editor) {
		const source = editor.querySelector<HTMLTextAreaElement>('[data-sd-src]');
		const before = editor.querySelector<HTMLTextAreaElement>('[data-sd-before]');
		const preview = editor.querySelector<HTMLElement>('[data-sd-pane="preview"]');
		const diff = editor.querySelector<HTMLElement>('[data-sd-diff]');
		let timer = 0;
		source?.addEventListener('input', () => {
			clearTimeout(timer);
			timer = window.setTimeout(() => {
				if (preview) preview.innerHTML = renderMarkdown(source.value) || '<p class="sd-empty">Nothing written yet.</p>';
				if (diff && before) diff.innerHTML = diffHtml(before.value, source.value);
				layout();
			}, 120);
		});
		for (const tab of editor.querySelectorAll<HTMLAnchorElement>('[data-sd-tab]')) tab.addEventListener('click', (event) => {
			event.preventDefault();
			for (const other of editor.querySelectorAll('[data-sd-tab]')) other.classList.toggle('on', other === tab);
			for (const pane of editor.querySelectorAll<HTMLElement>('[data-sd-pane]')) pane.hidden = pane.dataset.sdPane !== tab.dataset.sdTab;
			layout();
		});
	}

	// Reply and comment boxes grow with their text; ⌘/Ctrl+Enter sends.
	for (const box of root.querySelectorAll<HTMLTextAreaElement>('[data-sd-grow]')) {
		const grow = () => { box.style.height = 'auto'; box.style.height = `${box.scrollHeight + 2}px`; };
		box.addEventListener('input', () => { grow(); layout(); });
		box.addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && box.value.trim()) box.form?.requestSubmit(); });
	}

	layout();
	window.addEventListener('resize', layout);
	document.fonts?.ready.then(layout);
	// Arriving from a new comment or a link (?thread=<id> or #t-<id>): open that thread.
	const wanted = root.dataset.sdActive || (location.hash.startsWith('#t-') ? location.hash.slice(3) : '');
	if (wanted && cards.some((card) => card.dataset.sdThread === wanted)) setTimeout(() => activate(wanted, phone ? 'none' : 'text'), 50);
	// Back from saving, or opening the editor: bring that section into view.
	else if (root.dataset.sdFocus) root.querySelector(`[data-sd-anchor="${CSS.escape(root.dataset.sdFocus)}"]`)?.scrollIntoView({ block: 'start' });
}

function bindAll() { document.querySelectorAll<HTMLElement>('[data-sd-root]').forEach(bind); }
bindAll();
document.addEventListener('astro:page-load', bindAll);
