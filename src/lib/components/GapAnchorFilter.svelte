<!--
	GapAnchorFilter.svelte
	──────────────────────
	"Below this position" filter of the dashboard Gap Finder.

	One text field with two modes:
	  - moves ("e4 e5 Nc3 Nf6 f4", with or without move numbers): press Enter;
	  - opening name ("vienna gambit"): suggestions from /api/eco/search.

	The active filter lives in the ?from= URL parameter (read by the dashboard
	load function), so it can be bookmarked and the back button works. The
	server resolves it to a position, which makes the filter transposition-safe.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { formatLine } from '#lib/gaps.js';
	import type { GapAnchorInfo } from '#lib/gaps.js';

	interface Props {
		anchor: GapAnchorInfo | null;
	}

	let { anchor }: Props = $props();

	interface Suggestion {
		code: string;
		name: string;
		fen: string;
	}

	let query = $state('');
	let suggestions = $state<Suggestion[]>([]);
	let activeIdx = $state(-1);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let controller: AbortController | undefined;

	// A token like "e4", "Nf3", "exd5", "O-O" or "e8=Q+", optionally preceded by a move number.
	const SAN_TOKEN = /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;

	function looksLikeMoves(text: string): boolean {
		const tokens = text
			.replace(/\d+\.{1,3}/g, ' ')
			.split(/[\s,]+/)
			.filter(Boolean);
		return tokens.length > 0 && tokens.every((t) => SAN_TOKEN.test(t));
	}

	const movesMode = $derived(looksLikeMoves(query));

	async function apply(value: string | null) {
		query = '';
		suggestions = [];
		activeIdx = -1;
		const target = value ? `${resolve('/')}?from=${encodeURIComponent(value)}` : resolve('/');
		await goto(target, { reset: false });
	}

	function onInput() {
		clearTimeout(timer);
		controller?.abort();
		activeIdx = -1;
		if (query.trim().length < 2 || movesMode) {
			suggestions = [];
			return;
		}
		timer = setTimeout(async () => {
			controller = new AbortController();
			try {
				const res = await fetch(`${resolve('/api/eco/search')}?q=${encodeURIComponent(query)}`, {
					signal: controller.signal
				});
				if (!res.ok) return;
				const body: { results: Suggestion[] } = await res.json();
				suggestions = body.results;
			} catch {
				// Aborted or network error: keep the previous suggestions.
			}
		}, 250);
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown' && suggestions.length > 0) {
			e.preventDefault();
			activeIdx = (activeIdx + 1) % suggestions.length;
		} else if (e.key === 'ArrowUp' && suggestions.length > 0) {
			e.preventDefault();
			activeIdx = (activeIdx - 1 + suggestions.length) % suggestions.length;
		} else if (e.key === 'Escape') {
			suggestions = [];
			activeIdx = -1;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (movesMode) {
				void apply(query.trim());
			} else if (suggestions.length > 0) {
				void apply(suggestions[activeIdx >= 0 ? activeIdx : 0].fen);
			}
		}
	}

	const chipLabel = $derived(
		anchor?.status === 'ok'
			? (anchor.name ?? (anchor.line ? formatLine(anchor.line) : 'Custom position'))
			: ''
	);
</script>

<div class="anchor-filter">
	<div class="anchor-row">
		<input
			class="anchor-input"
			type="text"
			placeholder="Below position: opening name or moves (e4 e5 Nc3 Nf6 f4)"
			aria-label="Show only gaps below a position"
			autocomplete="off"
			spellcheck="false"
			bind:value={query}
			oninput={onInput}
			onkeydown={onKeydown}
		/>
		{#if anchor?.status === 'ok'}
			<span class="anchor-chip" title={anchor.line ? formatLine(anchor.line) : anchor.fen}>
				Below: {chipLabel}
				<button
					type="button"
					class="anchor-clear"
					aria-label="Clear position filter"
					onclick={() => apply(null)}>✕</button
				>
			</span>
		{/if}
	</div>

	{#if movesMode}
		<p class="anchor-hint">Press Enter to show the gaps below this line.</p>
	{/if}

	{#if suggestions.length > 0}
		<ul class="anchor-suggestions">
			{#each suggestions as s, i (s.fen)}
				<li>
					<button
						type="button"
						class="anchor-suggestion"
						class:active={i === activeIdx}
						onclick={() => apply(s.fen)}
					>
						<span class="anchor-code">{s.code}</span>
						{s.name}
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if anchor?.status === 'error'}
		<p class="anchor-error">{anchor.message}</p>
	{/if}
</div>

<style>
	.anchor-filter {
		position: relative;
		margin: var(--space-1) 0 var(--space-2);
	}

	.anchor-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.anchor-input {
		flex: 1 1 14rem;
		min-width: 0;
		padding: 4px 8px;
		font-size: 12px;
		background: var(--color-surface-alt);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
	}

	.anchor-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 2px 4px 2px 8px;
		font-size: 12px;
		color: var(--color-text-primary);
		background: var(--color-accent-dim);
		border: 1px solid var(--color-accent);
		border-radius: var(--radius-sm);
	}

	.anchor-clear {
		padding: 0 4px;
		font-size: 12px;
		line-height: 1;
		color: var(--color-text-secondary);
		background: transparent;
		border: none;
		cursor: pointer;
	}

	.anchor-clear:hover {
		color: var(--color-text-primary);
	}

	.anchor-hint {
		margin: 2px 0 0;
		font-size: 11px;
		color: var(--color-text-secondary);
	}

	.anchor-error {
		margin: 4px 0 0;
		font-size: 12px;
		color: var(--color-danger);
	}

	.anchor-suggestions {
		position: absolute;
		z-index: 10;
		left: 0;
		right: 0;
		margin: 2px 0 0;
		padding: 2px;
		max-height: 16rem;
		overflow-y: auto;
		list-style: none;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
	}

	.anchor-suggestion {
		display: block;
		width: 100%;
		padding: 4px 6px;
		font-size: 12px;
		text-align: left;
		color: var(--color-text-primary);
		background: transparent;
		border: none;
		border-radius: var(--radius-sm);
		cursor: pointer;
	}

	.anchor-suggestion:hover,
	.anchor-suggestion.active {
		background: var(--color-surface-alt);
	}

	.anchor-code {
		margin-right: 0.4rem;
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
	}
</style>
