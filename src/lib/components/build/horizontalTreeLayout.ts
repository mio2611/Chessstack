/** Pure layout helpers for HorizontalTree.svelte, on top of moveTreeBuilder. */
import type { TreeNode } from './MoveTreeLine.svelte';

export const nodeId = (n: TreeNode): string => n.pathSans.join(' ');

/** Cumulative counts strictly below a node. A transposition is not a leaf. */
export interface Stats {
	leaves: number;
	struggling: number;
	transpositions: number;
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
	struggles: (n: TreeNode) => boolean
): Record<string, Stats> {
	const out: Record<string, Stats> = {};
	function walk(n: TreeNode): Stats {
		const s: Stats = { leaves: 0, struggling: 0, transpositions: 0 };
		for (const c of n.children) {
			const sub = walk(c);
			const end = c.children.length === 0 && !c.isTransposition;
			s.leaves += sub.leaves + (end ? 1 : 0);
			s.struggling += sub.struggling + (struggles(c) ? 1 : 0);
			s.transpositions += sub.transpositions + (c.isTransposition ? 1 : 0);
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
