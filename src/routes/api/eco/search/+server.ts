// GET /api/eco/search?q=vienna+gambit
//
// Opening-name autocomplete for the dashboard Gap Finder position filter.
// Every word of the query must appear (case-insensitive) in the ECO name.
// Shorter names come first, so a parent opening ("Vienna Game") is listed
// before its variations.
//
// Response: { results: { code: string; name: string; fen: string }[] }

import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '#lib/db/index.js';
import { ecoOpening } from '#lib/db/schema.js';
import { and, ilike, sql } from 'drizzle-orm';

const MAX_QUERY_LENGTH = 60;
const MAX_WORDS = 5;
const MAX_RESULTS = 20;

// Escape LIKE wildcards so user input is matched literally.
function escapeLike(word: string): string {
	return word.replace(/[\\%_]/g, '\\$&');
}

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) throw error(401, 'Not authenticated');

	const q = (url.searchParams.get('q') ?? '').slice(0, MAX_QUERY_LENGTH);
	const words = q.replace(/[:,;]/g, ' ').split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
	if (words.length === 0 || q.trim().length < 2) return json({ results: [] });

	const results = await db
		.select({ code: ecoOpening.code, name: ecoOpening.name, fen: ecoOpening.fen })
		.from(ecoOpening)
		.where(and(...words.map((w) => ilike(ecoOpening.name, `%${escapeLike(w)}%`))))
		.orderBy(sql`length(${ecoOpening.name})`, ecoOpening.name)
		.limit(MAX_RESULTS);

	return json({ results });
};
