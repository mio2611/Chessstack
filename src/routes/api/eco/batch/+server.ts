// POST /api/eco/batch
//
// Exact ECO names for many positions at once, with no fallback to ancestors:
// the tree view inherits names along its own branches.
//
// Request body: { fens: string[] }  (at most MAX_FENS)
// Response:     { [fenKey]: string }  (named positions only)

import { json, error } from '@sveltejs/kit';
import { inArray } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/db/index.js';
import { ecoOpening } from '#lib/db/schema.js';
import { ECO_BATCH_SIZE as MAX_FENS } from '#lib/openingNames.js';
import { fenKey, sanitizeFen } from '#lib/fen.js';

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Not authenticated');

	const body: unknown = await request.json().catch(() => null);
	const fens = (body as { fens?: unknown } | null)?.fens;
	if (!Array.isArray(fens) || fens.length > MAX_FENS) {
		throw error(400, `Request body must be { fens: string[] } with at most ${MAX_FENS} items`);
	}

	const keys = fens.flatMap((f) => {
		const fen = sanitizeFen(f);
		return fen ? [fenKey(fen)] : [];
	});
	if (keys.length === 0) return json({});

	const rows = await db
		.select({ fen: ecoOpening.fen, name: ecoOpening.name })
		.from(ecoOpening)
		.where(inArray(ecoOpening.fen, keys));

	return json(Object.fromEntries(rows.map((r) => [r.fen, r.name])));
};
