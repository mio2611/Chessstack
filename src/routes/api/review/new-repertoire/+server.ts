// POST /api/review/new-repertoire
//
// Create a repertoire from the game review page, seeded with the game line that
// leads to the opponent's surprise move (that move included). Without the
// preceding moves the surprise would be disconnected from the starting position.
//
// The client sends SAN moves only; positions are replayed here from the starting
// position, so the saved line is connected by construction. The repertoire, its
// moves and the drill cards are written in one transaction.

import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { Chess } from 'chess.js';
import { db } from '#lib/db/index.js';
import { repertoire, userMove, userRepertoireMove } from '#lib/db/schema.js';
import { fenKey } from '#lib/fen.js';

const MAX_PLIES = 200;

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) throw error(401, 'Not authenticated');
	const userId = locals.user.id;

	let body;
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}
	const { name, color, sans } = body;

	if (typeof name !== 'string' || name.trim() === '') throw error(400, 'name is required');
	if (color !== 'WHITE' && color !== 'BLACK') {
		throw error(400, 'color must be "WHITE" or "BLACK"');
	}
	if (!Array.isArray(sans) || sans.length === 0 || sans.length > MAX_PLIES) {
		throw error(400, 'sans must be a non-empty array of moves');
	}

	// Replay the whole line before writing anything.
	const line: { fromFen: string; toFen: string; san: string; isUserTurn: boolean }[] = [];
	const chess = new Chess();
	const seenOpponent = new Set<string>();
	const seenUser = new Map<string, string>(); // fromFen → san

	for (const san of sans) {
		const fromFen = fenKey(chess.fen());
		const isUserTurn = chess.turn() === (color === 'WHITE' ? 'w' : 'b');
		let played: string;
		try {
			played = chess.move(san).san;
		} catch {
			throw error(400, 'Illegal move in line');
		}

		// A line can revisit a position (repetition): store each move once, and
		// never two different user moves from the same position.
		if (isUserTurn) {
			const previous = seenUser.get(fromFen);
			if (previous === played) continue;
			if (previous !== undefined) throw error(400, 'Two different moves from one position');
			seenUser.set(fromFen, played);
		} else {
			if (seenOpponent.has(`${fromFen}|${played}`)) continue;
			seenOpponent.add(`${fromFen}|${played}`);
		}
		line.push({ fromFen, toFen: fenKey(chess.fen()), san: played, isUserTurn });
	}

	const created = await db.transaction(async (tx) => {
		const now = new Date();
		const [rep] = await tx
			.insert(repertoire)
			.values({ userId, name: name.trim(), color, parentRepertoireId: null, createdAt: now })
			.returning();

		await tx.insert(userMove).values(
			line.map((m) => ({
				userId,
				repertoireId: rep.id,
				fromFen: m.fromFen,
				toFen: m.toFen,
				san: m.san,
				source: 'PERSONAL' as const,
				notes: null,
				createdAt: now
			}))
		);

		const userMoves = line.filter((m) => m.isUserTurn);
		if (userMoves.length > 0) {
			await tx.insert(userRepertoireMove).values(
				userMoves.map((m) => ({
					userId,
					repertoireId: rep.id,
					fromFen: m.fromFen,
					san: m.san,
					due: now,
					state: 0, // New
					reps: 0,
					lapses: 0,
					stability: null,
					difficulty: null,
					elapsedDays: null,
					scheduledDays: null,
					lastReview: null,
					learningSteps: 0
				}))
			);
		}

		return rep;
	});

	return json(created, { status: 201 });
};
