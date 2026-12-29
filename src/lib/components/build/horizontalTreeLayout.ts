/** Pure layout helpers for HorizontalTree.svelte, on top of moveTreeBuilder. */
import { captionLines, nameSuffix } from '#lib/openingNames.js';
import type { TreeNode } from './MoveTreeLine.svelte';

export const nodeId = (n: TreeNode): string => n.pathSans.join(' ');

/** Cumulative counts strictly below a node. A transposition is not a leaf. */
export interface Stats {
	leaves: number;
	struggling: number;
	transpositions: number;
	/** Your own moves below the node, and how many of them have a mature card. */
	cards: number;
	mature: number;
}

/** A box: one move, or an opponent move with your only reply to it. */
export interface Placed {
	node: TreeNode;
	reply: TreeNode | null;
	/** Id of `node`, which stands for the whole box. */
	id: string;
	/** Column, from 1. */
	depth: number;
	row: number;
	parent: Placed | null;
	open: boolean;
}

export function preorder(roots: TreeNode[]): TreeNode[] {
	return roots.flatMap((n) => [n, ...preorder(n.children)]);
}

export function computeStats(
	roots: TreeNode[],
	struggles: (n: TreeNode) => boolean,
	isOwn: (n: TreeNode) => boolean,
	matures: (n: TreeNode) => boolean
): Record<string, Stats> {
	const out: Record<string, Stats> = {};
	function walk(n: TreeNode): Stats {
		const s: Stats = { leaves: 0, struggling: 0, transpositions: 0, cards: 0, mature: 0 };
		for (const c of n.children) {
			const sub = walk(c);
			const end = c.children.length === 0 && !c.isTransposition;
			s.leaves += sub.leaves + (end ? 1 : 0);
			s.struggling += sub.struggling + (struggles(c) ? 1 : 0);
			s.transpositions += sub.transpositions + (c.isTransposition ? 1 : 0);
			s.cards += sub.cards + (isOwn(c) ? 1 : 0);
			s.mature += sub.mature + (isOwn(c) && matures(c) ? 1 : 0);
		}
		out[nodeId(n)] = s;
		return s;
	}
	roots.forEach(walk);
	return out;
}

/** Number of variations a move carries: its leaves, or itself if it ends one. */
export function weight(n: TreeNode, stats: Record<string, Stats>): number {
	if (n.children.length > 0) return stats[nodeId(n)].leaves;
	return n.isTransposition ? 0 : 1;
}

/** Heaviest branch first, in place. Ties keep the order of creation. */
export function sortByWeight(nodes: TreeNode[], stats: Record<string, Stats>): void {
	nodes.sort((a, b) => weight(b, stats) - weight(a, stats));
	for (const n of nodes) sortByWeight(n.children, stats);
}

/**
 * The reply sharing the box of an opponent move. Several replies (inherited
 * duplicates) are never merged, so that they stay visible.
 */
export function mergedReply(n: TreeNode, isOwn: (n: TreeNode) => boolean): TreeNode | null {
	return !isOwn(n) && n.children.length === 1 ? n.children[0] : null;
}

/**
 * One row per visible variation; a parent sits on the row of its first child.
 * `isOpen` receives the depth in half-moves of the last move of the box.
 */
export function layoutTree(
	roots: TreeNode[],
	isOwn: (n: TreeNode) => boolean,
	isOpen: (id: string, ply: number) => boolean
) {
	const placed: Placed[] = [];
	let row = 0;
	let depthMax = 0;
	function walk(node: TreeNode, depth: number, ply: number, parent: Placed | null): void {
		const id = nodeId(node);
		const reply = mergedReply(node, isOwn);
		const last = reply ?? node;
		const lastPly = reply ? ply + 1 : ply;
		const open = last.children.length > 0 && isOpen(id, lastPly);
		const p: Placed = { node, reply, id, depth, row, parent, open };
		placed.push(p);
		depthMax = Math.max(depthMax, depth);
		if (open) for (const c of last.children) walk(c, depth + 1, lastPly + 1, p);
		else row++;
	}
	for (const r of roots) walk(r, 1, 1, null);
	return { placed, rows: row, depthMax };
}

export interface Caption {
	text: string;
	full: string;
}

/**
 * Captions of the boxes whose opening name differs from the box before. A
 * position without a name inherits it from its branch. `names` is keyed by
 * fenKey. With `centered`, the first box always shows its full name.
 */
export function openingCaptions(
	roots: TreeNode[],
	placed: Placed[],
	names: Record<string, string>,
	startName: string | null,
	centered: boolean
): Record<string, Caption> {
	const inherited: Record<string, string | null> = {};
	function walk(nodes: TreeNode[], above: string | null): void {
		for (const n of nodes) {
			const name = names[n.toFenKey] ?? above;
			inherited[nodeId(n)] = name;
			walk(n.children, name);
		}
	}
	walk(roots, startName);

	const out: Record<string, Caption> = {};
	for (const p of placed) {
		const full = inherited[nodeId(p.reply ?? p.node)];
		if (!full) continue;
		const above = p.parent
			? inherited[nodeId(p.parent.reply ?? p.parent.node)]
			: centered
				? null
				: startName;
		if (full !== above) out[p.id] = { text: nameSuffix(full, above), full };
	}
	return out;
}

/**
 * Top of each row, plus the total height. A row with a caption is `extra`
 * taller, and `line` more when one of its captions takes two lines.
 */
export function rowTops(
	placed: Placed[],
	rows: number,
	captions: Record<string, Caption>,
	height: number,
	extra: number,
	line: number
): number[] {
	const added: Record<number, number> = {};
	for (const p of placed) {
		const caption = captions[p.id];
		if (!caption) continue;
		const need = extra + (captionLines(caption.text).length - 1) * line;
		added[p.row] = Math.max(added[p.row] ?? 0, need);
	}
	const tops = [0];
	for (let row = 0; row < rows; row++) {
		tops.push(tops[row] + height + (added[row] ?? 0));
	}
	return tops;
}
