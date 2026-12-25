/** Pure layout helpers for HorizontalTree.svelte, on top of moveTreeBuilder. */
import type { TreeNode } from './MoveTreeLine.svelte';

export const nodeId = (n: TreeNode): string => n.pathSans.join(' ');

/** Cumulative counts strictly below a node. A transposition is not a leaf. */
export interface Stats {
	leaves: number;
	struggling: number;
	transpositions: number;
}

export interface Placed {
	node: TreeNode;
	id: string;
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

/** One row per visible variation; a parent sits on the row of its first child. */
export function layoutTree(roots: TreeNode[], isOpen: (id: string, depth: number) => boolean) {
	const placed: Placed[] = [];
	let row = 0;
	let depthMax = 0;
	function walk(node: TreeNode, depth: number, parent: Placed | null): void {
		const id = nodeId(node);
		const open = node.children.length > 0 && isOpen(id, depth);
		const p: Placed = { node, id, depth, row, parent, open };
		placed.push(p);
		depthMax = Math.max(depthMax, depth);
		if (open) for (const c of node.children) walk(c, depth + 1, p);
		else row++;
	}
	for (const r of roots) walk(r, 1, null);
	return { placed, rows: row, depthMax };
}
