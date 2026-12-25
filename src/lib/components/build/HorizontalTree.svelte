<script lang="ts">
	// Left-to-right view of the repertoire. Collapsed branches show cumulative
	// counts; a transposition is a pointer to the branch that holds the position.
	import { tick, untrack } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { fenKey } from '#lib/fen.js';
	import { isStrugglingCard } from '#lib/stats-aggregation.js';
	import type { TreeNode } from './MoveTreeLine.svelte';
	import type { RepertoireMove } from './buildState.svelte';
	import { buildMoveTree, buildNodeIndex } from './moveTreeBuilder';
	import { computeStats, layoutTree, nodeId, preorder, type Placed } from './horizontalTreeLayout';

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
		cardStates: Card[];
		onNavigateToLine: (sans: string[]) => void;
		onPreviewFen: (fen: string | null) => void;
	}
	let { moves, currentFen, startFen, cardStates, onNavigateToLine, onPreviewFen }: Props = $props();

	const DEFAULT_DEPTH = 6;
	const COL = 112;
	const ROW = 40;
	const NODE_W = 88;

	const overrides = new SvelteMap<string, boolean>();
	let centerId = $state<string | null>(null);
	let cursorId = $state<string | null>(null);
	let box: HTMLDivElement | undefined = $state();

	const roots = $derived(buildMoveTree(moves, startFen));
	const all = $derived(preorder(roots));
	const byFen = $derived(buildNodeIndex(roots));
	const struggleKeys = $derived(
		new Set(cardStates.filter(isStrugglingCard).map((c) => `${fenKey(c.fromFen)}|${c.san}`))
	);
	const struggles = (n: TreeNode) => struggleKeys.has(`${fenKey(n.fromFen)}|${n.san}`);
	const stats = $derived(computeStats(roots, struggles));
	const center = $derived(all.find((n) => nodeId(n) === centerId));
	const shown = $derived(center ? [center] : roots);
	const view = $derived(
		layoutTree(shown, (id, depth) => overrides.get(id) ?? depth < DEFAULT_DEPTH)
	);
	const links = $derived(
		view.placed
			.filter((p) => p.parent)
			.map((p) => {
				const x = (p.depth - 1) * COL;
				const y = p.row * ROW + 16;
				const py = p.parent!.row * ROW + 16;
				const mid = x - (COL - NODE_W) / 2;
				return `M${x - (COL - NODE_W)} ${py}H${mid}V${y}H${x}`;
			})
			.join('')
	);

	function label(n: TreeNode): string {
		const move = Math.ceil(n.ply / 2);
		return `${move}${n.ply % 2 === 1 ? '.' : '…'} ${n.san}`;
	}

	/** Open every ancestor of a node, then scroll to it. The root never moves here. */
	function reveal(n: TreeNode): void {
		const id = nodeId(n);
		for (const a of all) {
			if (id.startsWith(`${nodeId(a)} `)) overrides.set(nodeId(a), true);
		}
		cursorId = id;
		tick().then(() =>
			box?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		);
	}

	// Follow the board. The cursor is kept when it already shows this position, so
	// that stepping onto a transposition does not jump back to its other branch.
	$effect(() => {
		const key = fenKey(currentFen);
		untrack(() => {
			const cursor = all.find((n) => nodeId(n) === cursorId);
			const target = cursor?.toFenKey === key ? cursor : byFen.get(key);
			if (target) reveal(target);
			else cursorId = null;
		});
	});

	/**
	 * Back to the whole repertoire, with the cursor in the middle of the view.
	 * The position comes from the layout, not from measuring the DOM.
	 */
	async function showFullTree(): Promise<void> {
		centerId = null;
		const cursor = all.find((n) => nodeId(n) === cursorId);
		if (!cursor) return;
		reveal(cursor);
		await tick();
		const p = view.placed.find((q) => q.id === cursorId);
		if (!p || !box) return;
		box.scrollTo({
			left: (p.depth - 1) * COL + NODE_W / 2 - box.clientWidth / 2,
			top: p.row * ROW + 16 - box.clientHeight / 2
		});
	}

	function select(n: TreeNode): void {
		onPreviewFen(null);
		reveal(n);
		onNavigateToLine(n.pathSans);
	}

	function follow(n: TreeNode): void {
		const target = byFen.get(n.toFenKey);
		if (target) {
			// An explicit jump may leave the centred branch.
			if (center && !preorder([center]).includes(target)) centerId = null;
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

	const total = $derived((center ? preorder([center]) : all).filter(struggles).length);
	const collapsed = (p: Placed) => p.node.children.length > 0 && !p.open;
</script>

<div class="htree">
	<div class="bar">
		<button onclick={nextStruggle} disabled={total === 0}>Next trouble spot ({total})</button>
		<button onclick={() => (centerId = cursorId)} disabled={!cursorId}>Center here</button>
		{#if center}
			<button onclick={showFullTree}>Full tree</button>
			<span>{center.pathSans.join(' ')}</span>
		{/if}
	</div>

	<div class="scroll" bind:this={box}>
		{#if view.placed.length === 0}
			<p class="empty">No moves yet. Play a move on the board to start building.</p>
		{:else}
			<div class="canvas" style="width:{view.depthMax * COL + 220}px;height:{view.rows * ROW}px">
				<svg width="100%" height="100%" aria-hidden="true"><path d={links} /></svg>
				{#each view.placed as p (p.id)}
					{@const s = stats[p.id]}
					<div class="item" style="left:{(p.depth - 1) * COL}px;top:{p.row * ROW}px">
						<button
							class="node"
							class:is-current={p.id === cursorId}
							class:is-struggling={struggles(p.node)}
							style="width:{NODE_W}px"
							onclick={() => select(p.node)}
							onmouseenter={() => onPreviewFen(p.node.toFen)}
							onmouseleave={() => onPreviewFen(null)}
						>
							{label(p.node)}{struggles(p.node) ? ' ●' : ''}
						</button>
						{#if p.node.isTransposition}
							<button class="link" onclick={() => follow(p.node)}>↪ transposes</button>
						{:else if p.node.children.length > 0}
							<button
								class="link"
								aria-expanded={p.open}
								aria-label="{p.open ? 'Collapse' : 'Expand'} {label(p.node)}"
								onclick={() => overrides.set(p.id, !p.open)}
							>
								{p.open ? '−' : `▸ ${s.leaves} ${s.leaves === 1 ? 'leaf' : 'leaves'}`}
							</button>
						{/if}
						{#if collapsed(p) && (s.struggling > 0 || s.transpositions > 0)}
							<span class="counts">
								{#if s.struggling > 0}<b>{s.struggling} ●</b>{/if}
								{#if s.transpositions > 0}{s.transpositions} ↪{/if}
							</span>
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
		padding: var(--space-3);
	}
	.canvas {
		position: relative;
	}
	svg {
		position: absolute;
		inset: 0;
	}
	path {
		fill: none;
		stroke: var(--color-border);
		stroke-width: 1.5;
	}
	.item {
		position: absolute;
		display: flex;
		align-items: center;
		gap: 4px;
		height: 32px;
		white-space: nowrap;
	}
	.node {
		height: 30px;
		text-align: left;
	}
	.node.is-struggling {
		border-color: var(--color-danger);
		color: var(--color-danger);
	}
	.node.is-current {
		outline: 2px solid var(--color-accent);
	}
	.link {
		position: relative;
		border: none;
		padding: 0 4px;
		color: var(--color-text-muted);
	}
	.counts b {
		color: var(--color-danger);
	}
	.empty {
		color: var(--color-text-muted);
	}
</style>
