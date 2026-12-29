<script lang="ts">
	// Left-to-right view of the repertoire. Collapsed branches show cumulative
	// counts; a transposition is a pointer to the branch that holds the position.
	import { tick, untrack } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { fenKey, STARTING_FEN } from '#lib/fen.js';
	import { buildInScopeFens, getEffectiveStartFens } from '#lib/repertoire.js';
	import { captionLines, ECO_BATCH_SIZE } from '#lib/openingNames.js';
	import { isMature, isStrugglingCard } from '#lib/stats-aggregation.js';
	import type { TreeNode } from './MoveTreeLine.svelte';
	import type { RepertoireMove } from './buildState.svelte';
	import { buildMoveTree, buildNodeIndex } from './moveTreeBuilder';
	import {
		computeStats,
		layoutTree,
		mergedReply,
		nodeId,
		openingCaptions,
		preorder,
		rowTops,
		sortByWeight,
		type Stats,
		weight
	} from './horizontalTreeLayout';

	interface Card {
		fromFen: string;
		san: string;
		state: number | null;
		scheduledDays: number | null;
		lapses: number | null;
	}
	interface Props {
		moves: RepertoireMove[];
		currentFen: string;
		startFen: string | null;
		repertoireColor: 'WHITE' | 'BLACK';
		cardStates: Card[];
		/** The page was opened on a line: show the branch around it. */
		focusOnLoad: boolean;
		onNavigateToLine: (sans: string[]) => void;
		onPreviewFen: (fen: string | null) => void;
	}
	let {
		moves,
		currentFen,
		startFen,
		repertoireColor,
		cardStates,
		focusOnLoad,
		onNavigateToLine,
		onPreviewFen
	}: Props = $props();

	const DEFAULT_DEPTH = 6;
	const COL = 244;
	const ROW = 50;
	const HEAD = 24;
	const CAPTION = 20;
	const CAPTION_LINE = 14;
	const NODE_W = 220;

	// Same own/opponent distinction as the graph view.
	const isOwn = (n: TreeNode) => (n.ply % 2 === 1) === (repertoireColor === 'WHITE');

	const overrides = new SvelteMap<string, boolean>();
	let centerId = $state<string | null>(null);
	let cursorId = $state<string | null>(null);
	let box: HTMLDivElement | undefined = $state();

	const tree = $derived.by(() => {
		const roots = buildMoveTree(moves, startFen);
		// Indexed before sorting: the index must point at the node that owns a
		// position, not at a transposition that now comes first.
		return { roots, byFen: buildNodeIndex(roots) };
	});
	const struggleKeys = $derived(
		new Set(cardStates.filter(isStrugglingCard).map((c) => `${fenKey(c.fromFen)}|${c.san}`))
	);
	const struggles = (n: TreeNode) => struggleKeys.has(`${fenKey(n.fromFen)}|${n.san}`);
	const matureKeys = $derived(
		new Set(
			cardStates
				.filter((c) => isMature(c.state, c.scheduledDays))
				.map((c) => `${fenKey(c.fromFen)}|${c.san}`)
		)
	);
	// Same scope as /drill: a card outside it is never offered for review, so it
	// is neither counted nor shown as mature.
	const inScope = $derived(
		buildInScopeFens(getEffectiveStartFens(startFen, moves, repertoireColor), moves)
	);
	const hasCard = (n: TreeNode) => isOwn(n) && inScope.has(fenKey(n.fromFen));
	const matures = (n: TreeNode) => hasCard(n) && matureKeys.has(`${fenKey(n.fromFen)}|${n.san}`);
	const stats = $derived(computeStats(tree.roots, struggles, hasCard, matures));
	const roots = $derived.by(() => {
		sortByWeight(tree.roots, stats);
		return [...tree.roots];
	});
	const all = $derived(preorder(roots));
	const center = $derived(all.find((n) => nodeId(n) === centerId));
	const shown = $derived(center ? [center] : roots);
	const view = $derived(
		layoutTree(shown, isOwn, (id, ply) => overrides.get(id) ?? ply < DEFAULT_DEPTH)
	);
	// Opening names by position. They arrive after the first render.
	let names = $state.raw<Record<string, string>>({});
	const requested = new SvelteSet<string>();

	async function loadNames(keys: string[]): Promise<void> {
		for (let i = 0; i < keys.length; i += ECO_BATCH_SIZE) {
			const fens = keys.slice(i, i + ECO_BATCH_SIZE);
			try {
				const res = await fetch(resolve('/api/eco/batch'), {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ fens })
				});
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const found: Record<string, string> = await res.json();
				const first = Object.keys(names).length === 0;
				names = { ...names, ...found };
				// Taller rows move the cursor: bring it back into view.
				if (first) showCursor();
			} catch {
				// Names are optional. Retried on the next change of the repertoire.
				for (const key of fens) requested.delete(key);
			}
		}
	}

	$effect(() => {
		const keys = [startFen ?? STARTING_FEN, ...moves.map((m) => m.toFen)].map(fenKey);
		untrack(() => {
			const missing = [...new Set(keys)].filter((key) => !requested.has(key));
			for (const key of missing) requested.add(key);
			if (missing.length > 0) loadNames(missing);
		});
	});

	const captions = $derived(
		// The whole tree, so that a centred view still inherits from above.
		openingCaptions(
			roots,
			view.placed,
			names,
			names[fenKey(startFen ?? STARTING_FEN)] ?? null,
			!!center
		)
	);
	const tops = $derived(rowTops(view.placed, view.rows, captions, ROW, CAPTION, CAPTION_LINE));

	async function showCursor(): Promise<void> {
		if (focusOnLoad) return centerCursor();
		await tick();
		box?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	// Reply id → the opponent move whose box holds it.
	const boxOf = $derived.by(() => {
		const out: Record<string, TreeNode> = {};
		for (const n of all) {
			const reply = mergedReply(n, isOwn);
			if (reply) out[nodeId(reply)] = n;
		}
		return out;
	});
	const head = (n: TreeNode) => boxOf[nodeId(n)] ?? n;
	const links = $derived(
		view.placed
			.filter((p) => p.parent)
			.map((p) => {
				const x = (p.depth - 1) * COL;
				const y = tops[p.row] + 22;
				const py = tops[p.parent!.row] + 22;
				const mid = x - (COL - NODE_W) / 2;
				return `M${x - (COL - NODE_W)} ${py}H${mid}V${y}H${x}`;
			})
			.join('')
	);

	// Move numbers of each visible column: two half-moves, except a first column
	// that holds your own move.
	const columns = $derived.by(() => {
		const first = view.placed[0]?.node;
		if (!first) return [];
		const firstLen = isOwn(first) ? 1 : 2;
		return Array.from({ length: view.depthMax }, (_, i) => {
			const from = first.ply + (i === 0 ? 0 : firstLen + 2 * (i - 1));
			const len = i === 0 ? firstLen : 2;
			return Array.from({ length: len }, (_, k) => moveNumber(from + k)).join(' ');
		});
	});
	// Each move's share of the variations among its siblings. An only move would
	// always fill its bar, so it gets none.
	const shares = $derived.by(() => {
		const out: Record<string, number> = {};
		const groups = [
			shown,
			...view.placed.filter((p) => p.open).map((p) => (p.reply ?? p.node).children)
		];
		for (const group of groups) {
			const sum = group.reduce((t, n) => t + weight(n, stats), 0);
			for (const n of group) out[nodeId(n)] = sum && group.length > 1 ? weight(n, stats) / sum : 0;
		}
		return out;
	});

	function moveNumber(ply: number): string {
		return `${Math.ceil(ply / 2)}${ply % 2 === 1 ? '.' : '…'}`;
	}

	const label = (n: TreeNode) => `${moveNumber(n.ply)} ${n.san}`;

	/** Moves leading to a node, numbered as in a PGN. */
	function line(n: TreeNode): string {
		const first = n.ply - n.pathSans.length + 1;
		return n.pathSans
			.map((san, i) => {
				const ply = first + i;
				if (ply % 2 === 1) return `${Math.ceil(ply / 2)}.${san}`;
				return i === 0 ? `${ply / 2}…${san}` : san;
			})
			.join(' ');
	}

	const isWithin = (n: TreeNode, top: TreeNode) =>
		n === top || nodeId(n).startsWith(`${nodeId(top)} `);

	/**
	 * Root of the local view of a node: the box of the first branching at or above
	 * its parent. null (the full tree) when that reaches the first column.
	 */
	function focusId(n: TreeNode): string | null {
		const above = all.filter((a) => a !== n && isWithin(n, a));
		const fork = above.findLastIndex((a) => a.children.length > 1);
		if (fork < 0) return null;
		const top = head(above[fork]);
		return top === above[0] ? null : nodeId(top);
	}

	/**
	 * Open every ancestor of a node, then scroll to it. A centred view that does
	 * not hold the node moves to the branch around it.
	 */
	function reveal(n: TreeNode): void {
		const id = nodeId(n);
		if (center && !isWithin(n, center)) centerId = focusId(n);
		for (const a of all) {
			// The box that holds the node is already in view: leave it as it is.
			if (id.startsWith(`${nodeId(a)} `) && head(a) !== head(n)) {
				overrides.set(nodeId(head(a)), true);
			}
		}
		cursorId = id;
		tick().then(() =>
			box?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		);
	}

	/** Put the cursor in the middle of the view, from the layout and not the DOM. */
	async function centerCursor(): Promise<void> {
		await tick();
		const p = view.placed.find(
			(q) => q.id === cursorId || (q.reply && nodeId(q.reply) === cursorId)
		);
		if (!p || !box) return;
		box.scrollTo({
			left: (p.depth - 1) * COL + NODE_W / 2 - box.clientWidth / 2,
			top: tops[p.row] + 16 - box.clientHeight / 2
		});
	}

	let focusPending = untrack(() => focusOnLoad);
	let followedKey = '';

	// Follow the board. The cursor is kept when it already shows this position, so
	// that stepping onto a transposition does not jump back to its other branch.
	// The tree is tracked too: a new move is only in it once it has been saved.
	$effect(() => {
		const key = fenKey(currentFen);
		const { byFen } = tree;
		untrack(() => {
			const moved = key !== followedKey;
			followedKey = key;
			const cursor = all.find((n) => nodeId(n) === cursorId);
			// Same position in a rebuilt tree: leave the view where the user put it.
			if (!moved && cursor?.toFenKey === key) return;
			const target = cursor?.toFenKey === key ? cursor : byFen.get(key);
			if (!target) {
				cursorId = null;
				// Back to the start of the repertoire, which no node stands for.
				if (key === fenKey(startFen ?? STARTING_FEN) || key === fenKey(STARTING_FEN)) {
					centerId = null;
				}
			} else if (focusPending) {
				focusPending = false;
				centerId = focusId(target);
				reveal(target);
				centerCursor();
			} else {
				reveal(target);
			}
		});
	});

	/** Back to the whole repertoire, with the cursor in the middle of the view. */
	function showFullTree(): void {
		centerId = null;
		const cursor = all.find((n) => nodeId(n) === cursorId);
		if (!cursor) return;
		reveal(cursor);
		centerCursor();
	}

	function select(n: TreeNode): void {
		onPreviewFen(null);
		reveal(n);
		onNavigateToLine(n.pathSans);
	}

	function follow(n: TreeNode): void {
		const target = tree.byFen.get(n.toFenKey);
		if (target) {
			select(target);
		} else {
			// Transposes back to the root position of the tree.
			centerId = null;
			box?.scrollTo({ left: 0, top: 0 });
		}
	}

	function nextStruggle(): void {
		const scope = center ? preorder([center]) : all;
		const from = scope.findIndex((n) => nodeId(n) === cursorId);
		const next = [...scope.slice(from + 1), ...scope.slice(0, from + 1)].find(struggles);
		if (next) select(next);
	}

	function centerHere(): void {
		const cursor = all.find((n) => nodeId(n) === cursorId);
		if (cursor) centerId = nodeId(head(cursor));
	}

	const total = $derived((center ? preorder([center]) : all).filter(struggles).length);
</script>

{#snippet move(n: TreeNode, s: Stats | null, share: number)}
	<button
		class="node"
		class:is-current={nodeId(n) === cursorId}
		class:is-struggling={struggles(n)}
		class:is-own={isOwn(n)}
		class:is-mature={matures(n)}
		onclick={() => select(n)}
		onmouseenter={() => onPreviewFen(n.toFen)}
		onmouseleave={() => onPreviewFen(null)}
	>
		<span
			>{label(n)}
			{#if struggles(n)}<b>●</b>{/if}</span
		>
		{#if s && (s.leaves > 1 || s.struggling > 0 || s.cards > 1 || s.transpositions > 0)}
			<small
				title={s.transpositions > 0
					? 'Leaves, trouble spots, mature cards, transpositions below this move. Cards past a transposition are counted in its other branch.'
					: 'Leaves, trouble spots, mature cards below this move'}
			>
				{#if s.leaves > 1}
					{s.leaves}
					<svg class="leaf" viewBox="0 0 16 16" role="img" aria-label="leaves">
						<path
							d="M15 1C7 1 3 4.5 3 9.5c0 1.3.3 2.4.9 3.2L1.5 15l.8.8 2.5-2.4c.9.7 2 1.1 3.2 1.1C13 14.5 15 9 15 1ZM5.2 12C6 9 8 6.800 11 5.200 8.600 7.200 7 9.400 6.200 12.400Z"
						/>
					</svg>
				{/if}
				{#if s.struggling > 0}<b>{s.leaves > 1 ? '· ' : ''}{s.struggling} ●</b>{/if}
				{#if s.cards > 1}
					{s.leaves > 1 || s.struggling > 0 ? '· ' : ''}{s.mature}/{s.cards} ✓
				{/if}
				{#if s.transpositions > 0}
					{s.leaves > 1 || s.struggling > 0 || s.cards > 1 ? '· ' : ''}{s.transpositions} ↪
				{/if}
			</small>
		{:else if !isOwn(n) && n.children.length === 0 && !n.isTransposition}
			<small>no reply</small>
		{/if}
		<i style="width:{share * 100}%" aria-hidden="true"></i>
	</button>
{/snippet}

<div class="htree">
	<div class="bar">
		<button onclick={nextStruggle} disabled={total === 0}>Next trouble spot ({total})</button>
		<button onclick={centerHere} disabled={!cursorId}>Center here</button>
		{#if center}
			<button onclick={showFullTree}>Full tree</button>
			<span>{line(mergedReply(center, isOwn) ?? center)}</span>
		{/if}
	</div>

	<div class="scroll" bind:this={box}>
		{#if view.placed.length === 0}
			<p class="empty">No moves yet. Play a move on the board to start building.</p>
		{:else}
			<div class="head" style="width:{view.depthMax * COL + 100}px;height:{HEAD}px">
				{#each columns as text, i (i)}
					<span style="width:{COL}px">{text}</span>
				{/each}
			</div>
			<div class="canvas" style="width:{view.depthMax * COL + 100}px;height:{tops[view.rows]}px">
				<svg width="100%" height="100%" aria-hidden="true"><path d={links} /></svg>
				{#each view.placed as p (p.id)}
					{@const s = stats[p.id]}
					{@const last = p.reply ?? p.node}
					<div class="item" style="left:{(p.depth - 1) * COL}px;top:{tops[p.row]}px">
						<div class="box" style="width:{NODE_W}px">
							{@render move(p.node, last.children.length > 0 ? s : null, shares[p.id] ?? 0)}
							{#if p.reply}
								{@render move(p.reply, null, 0)}
							{/if}
							{#if captions[p.id]}
								<span class="opening" title={captions[p.id].full}>
									{#each captionLines(captions[p.id].text) as text, i (i)}
										<span>{text}</span>
									{/each}
								</span>
							{/if}
						</div>
						{#if last.isTransposition}
							<button class="link" onclick={() => follow(last)}>↪ transposes</button>
						{:else if last.children.length > 0}
							<button
								class="link"
								aria-expanded={p.open}
								aria-label="{p.open ? 'Collapse' : 'Expand'} {label(last)}"
								onclick={() => overrides.set(p.id, !p.open)}
							>
								{p.open ? '−' : '▸'}
							</button>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>

<style>
	.htree {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		height: 100%;
		min-height: 0;
		font-size: 12px;
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		color: var(--color-text-muted);
	}
	button {
		font: inherit;
		cursor: pointer;
		color: var(--color-text-primary);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: 2px 8px;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.scroll {
		flex: 1;
		overflow: auto;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: 0 var(--space-3) var(--space-3);
	}
	.head {
		position: sticky;
		top: 0;
		z-index: 1;
		display: flex;
		align-items: center;
		margin-bottom: var(--space-2);
		background: var(--color-surface);
		color: var(--color-text-muted);
	}
	.head span {
		flex: none;
	}
	.canvas {
		position: relative;
	}
	.canvas > svg {
		position: absolute;
		inset: 0;
	}
	.canvas > svg path {
		fill: none;
		stroke: var(--color-border);
		stroke-width: 1.5;
	}
	.item {
		position: absolute;
		display: flex;
		align-items: center;
		gap: 4px;
		height: 44px;
		white-space: nowrap;
	}
	.box {
		position: relative;
		display: flex;
		gap: 2px;
		height: 44px;
	}
	.opening {
		position: absolute;
		top: 45px;
		left: 0;
		width: 100%;
		font-size: 11px;
		line-height: 14px;
		color: var(--color-text-secondary);
	}
	.opening span {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.node {
		position: relative;
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		height: 44px;
		overflow: hidden;
		text-align: left;
		/* Keeps the sticky column headers from covering the node. */
		scroll-margin-top: 32px;
	}
	.node small {
		color: var(--color-text-muted);
	}
	.leaf {
		width: 12px;
		height: 12px;
		vertical-align: -2px;
		fill: currentColor;
	}
	/* Your reply takes what it needs, the counts keep the rest of the box. */
	.node + .node {
		flex: none;
		min-width: 64px;
	}
	.node i {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 3px;
		background: var(--color-accent);
	}
	.node.is-own i {
		background: #fff;
	}
	.node.is-struggling {
		border-color: var(--color-danger);
		color: var(--color-danger);
	}
	/* Own moves are filled, as in the graph; struggle keeps a red border. */
	.node.is-own {
		background: var(--color-accent);
		color: #fff;
	}
	/* Mature card. Darkened so that the white text stays readable. */
	.node.is-own.is-mature {
		background: color-mix(in srgb, var(--color-success) 65%, #000);
	}
	.node.is-own small {
		color: #fff;
	}
	.node.is-own b {
		background: var(--color-surface);
		border-radius: 3px;
		padding: 0 3px;
	}
	.node.is-own.is-struggling {
		border: 2px solid var(--color-danger);
		color: #fff;
	}
	/* Same ring as the graph view: an accent ring is lost on a filled move. */
	.node.is-current {
		box-shadow: 0 0 0 3px var(--color-current);
	}
	.link {
		position: relative;
		border: none;
		padding: 0 4px;
		color: var(--color-text-muted);
	}
	small b {
		color: var(--color-danger);
	}
	span b {
		color: var(--color-danger);
	}
	.empty {
		color: var(--color-text-muted);
	}
</style>
