// Stats page server load.
//
// Fetches everything needed by the FSRS statistics widgets:
//   - Deck composition (New / Young+Learning / Mature)
//   - Workload forecast (due cards for the next 14 days, colour-split by maturity)
//   - True retention (observed success rate vs. the configured target, from review_log)
//   - Daily review/maturity aggregates for the retention and matured-cards charts
//   - Per-opening breakdown (recent lapses, from review_log, by opening name)
//   - Daily snapshots of total and struggling cards (card_snapshot)
//
// "Mature" follows the Anki convention: Review state and scheduledDays >= 21
// (see isMature in $lib/stats-aggregation).

import type { PageServerLoad } from './$types';
import { db } from '#lib/db/index.js';
import { userMove, userRepertoireMove, reviewLog } from '#lib/db/schema.js';
import { eq, and, inArray } from 'drizzle-orm';
import { scopeCards } from '#lib/server/due-counts.js';
import { lookupEcoBatch } from '#lib/eco.js';
import { fenKey } from '#lib/fen.js';
import { loadFsrsConfig } from '#lib/server/fsrs-config.js';
import { State, Rating } from '#lib/fsrs.js';
import { resolveTimeZone, makeDayFormatter } from '#lib/local-days.js';
import {
	END_CARDS_PER_OPENING,
	OPENING_LAPSE_WINDOW_DAYS,
	type EndCardLapse,
	buildDailyStats,
	countRecentLapsesByCard,
	countsForRetention,
	findEndCardIds,
	isMature,
	isStrugglingCard,
	sanPathsFromStart,
	topEndCardLapses,
	type CardSnapshotPoint,
	type DailyStat
} from '#lib/stats-aggregation.js';
import { countCards, loadCardSnapshots, upsertCardSnapshot } from '#lib/server/card-snapshots.js';

const FORECAST_DAYS = 14;
const OPENING_STATS_LIMIT = 8;

export interface DeckComposition {
	new_: number;
	youngLearning: number;
	mature: number;
	total: number;
}

export interface ForecastDay {
	dayOffset: number; // 0 = today
	mature: number;
	youngLearning: number;
}

export interface RetentionBucket {
	totalReviews: number;
	successCount: number;
	observedRetention: number | null; // null if totalReviews === 0
}

export interface RetentionStats {
	young: RetentionBucket;
	mature: RetentionBucket;
	targetRetention: number;
	since: number | null; // unix seconds of the earliest review_log row counted, or null
}

export interface OpeningStat {
	name: string | null; // null = positions with no recognised ECO name ("Unclassified")
	code: string | null;
	totalCards: number;
	recentLapses: number; // lapses in the last OPENING_LAPSE_WINDOW_DAYS days (review_log)
	recentEndCardLapses: number; // part of recentLapses on cards with no continuation in the repertoire
	strugglingCards: number; // cards with the red dot today (same rule as Struggling Cards)
	endCards: EndCardLapse[]; // most-failed end cards, capped at END_CARDS_PER_OPENING
	endCardsMore: number; // end cards with recent lapses beyond the cap
	lapseRate: number; // recentLapses / totalCards
}

export interface OpeningWindow {
	days: number;
	historySince: number | null; // unix seconds of the earliest review_log row, or null if none
}

export const load: PageServerLoad = async ({ parent, locals, cookies }) => {
	const { repertoires, activeRepertoireId } = await parent();

	// Calendar days are the viewer's local days (tz cookie), like the dashboard streak.
	const timeZone = resolveTimeZone(cookies.get('tz'));
	const today = makeDayFormatter(timeZone)(new Date());

	const empty = {
		repertoires,
		deckComposition: { new_: 0, youngLearning: 0, mature: 0, total: 0 } as DeckComposition,
		forecast: [] as ForecastDay[],
		retention: {
			young: { totalReviews: 0, successCount: 0, observedRetention: null },
			mature: { totalReviews: 0, successCount: 0, observedRetention: null },
			targetRetention: 0.9,
			since: null
		} as RetentionStats,
		openingStats: [] as OpeningStat[],
		openingWindow: { days: OPENING_LAPSE_WINDOW_DAYS, historySince: null } as OpeningWindow,
		dailyStats: [] as DailyStat[],
		cardSnapshots: [] as CardSnapshotPoint[],
		today
	};

	if (!activeRepertoireId || repertoires.length === 0 || !locals.user) {
		return empty;
	}

	const activeRep = repertoires.find((r) => r.id === activeRepertoireId);
	if (!activeRep) {
		return empty;
	}

	const userId = locals.user.id;

	// ── Scope: same in-scope filtering as the dashboard ──────────────────
	const moves = await db
		.select()
		.from(userMove)
		.where(and(eq(userMove.repertoireId, activeRepertoireId), eq(userMove.userId, userId)));

	const allCards = await db
		.select()
		.from(userRepertoireMove)
		.where(
			and(
				eq(userRepertoireMove.userId, userId),
				eq(userRepertoireMove.repertoireId, activeRepertoireId)
			)
		);

	const scopedCards = scopeCards(activeRep, moves, allCards);

	if (scopedCards.length === 0) {
		return { ...empty, repertoires };
	}

	const now = new Date();

	// ── Card snapshots (total and struggling cards over time) ─────────────
	// Today's row is refreshed from the cards just loaded, so the charts always
	// end on the current numbers; earlier days come from the stored rows.
	await upsertCardSnapshot(userId, activeRepertoireId, today, countCards(scopedCards));
	const cardSnapshots = await loadCardSnapshots(userId, activeRepertoireId);

	// ── Deck Composition (New / Young+Learning / Mature) ──────────────────
	// Mature = graduated (state Review) AND interval >= 21 days (Anki's definition).
	let newCount = 0;
	let matureCount = 0;
	for (const c of scopedCards) {
		const state = c.state ?? State.New;
		if (state === State.New) {
			newCount++;
		} else if (isMature(state, c.scheduledDays)) {
			matureCount++;
		}
	}
	const deckComposition: DeckComposition = {
		new_: newCount,
		mature: matureCount,
		youngLearning: scopedCards.length - newCount - matureCount,
		total: scopedCards.length
	};

	// ── Workload Forecast (next 14 days, split by current maturity) ───────
	// This mirrors Anki's forecast: it plots each card's currently scheduled
	// due date, it does not simulate what grade the user will give at that
	// future review. A card's maturity bucket here reflects its state today,
	// not a projection of what it will be when it comes due.
	const forecastBuckets: ForecastDay[] = Array.from({ length: FORECAST_DAYS }, (_, i) => ({
		dayOffset: i,
		mature: 0,
		youngLearning: 0
	}));
	const todayStart = new Date(now);
	todayStart.setUTCHours(0, 0, 0, 0);
	for (const c of scopedCards) {
		if (!c.due) continue;
		const mature = isMature(c.state ?? State.New, c.scheduledDays);
		const dueDay = new Date(c.due);
		dueDay.setUTCHours(0, 0, 0, 0);
		let dayOffset = Math.round((dueDay.getTime() - todayStart.getTime()) / 86_400_000);
		if (dayOffset < 0) dayOffset = 0; // overdue cards count against today
		if (dayOffset >= FORECAST_DAYS) continue;
		if (mature) forecastBuckets[dayOffset].mature++;
		else forecastBuckets[dayOffset].youngLearning++;
	}

	// ── True Retention + chart aggregates (from review_log — only exists from
	//    the deployment date of the fsrs-review-log branch onward, nothing
	//    retroactive) ────────────────────────────────────────────────────
	// Same definition as Anki: only scheduled reviews (source DRILL) of cards
	// that were in the Review state count. First views and learning/relearning
	// steps are excluded, and so are game-review failures (REVIEW_DEVIATION),
	// which are not scheduled reviews. Young/Mature is decided by the card's
	// interval AT THE TIME OF THAT REVIEW (state_before/scheduled_days_before),
	// not its state today.
	const fsrsConfig = await loadFsrsConfig(userId);
	const cardIds = scopedCards.map((c) => c.id);
	const logRows = await db
		.select({
			cardId: reviewLog.cardId,
			rating: reviewLog.rating,
			reviewedAt: reviewLog.reviewedAt,
			source: reviewLog.source,
			stateBefore: reviewLog.stateBefore,
			scheduledDaysBefore: reviewLog.scheduledDaysBefore,
			stateAfter: reviewLog.stateAfter,
			scheduledDaysAfter: reviewLog.scheduledDaysAfter
		})
		.from(reviewLog)
		.where(and(eq(reviewLog.userId, userId), inArray(reviewLog.cardId, cardIds)));

	const young: RetentionBucket = { totalReviews: 0, successCount: 0, observedRetention: null };
	const mature: RetentionBucket = { totalReviews: 0, successCount: 0, observedRetention: null };
	let earliestReview: Date | null = null;
	for (const row of logRows) {
		if (!countsForRetention(row)) continue;
		const bucket = isMature(row.stateBefore, row.scheduledDaysBefore) ? mature : young;
		bucket.totalReviews++;
		if (row.rating !== Rating.Again) bucket.successCount++;
		if (!earliestReview || row.reviewedAt < earliestReview) earliestReview = row.reviewedAt;
	}
	young.observedRetention = young.totalReviews > 0 ? young.successCount / young.totalReviews : null;
	mature.observedRetention =
		mature.totalReviews > 0 ? mature.successCount / mature.totalReviews : null;

	const retention: RetentionStats = {
		young,
		mature,
		targetRetention: fsrsConfig.requestRetention ?? 0.9,
		since: earliestReview ? Math.floor(earliestReview.getTime() / 1000) : null
	};

	// One entry per local day over the whole life of the log; the client picks
	// the period (1 month / 1 year / deck life) and buckets it.
	const dailyStats = buildDailyStats(logRows, timeZone);

	// ── Per-Opening Stats (recent lapses by recognised opening) ───────────
	// Lapses come from review_log over a fixed window, not from the lifetime
	// card.lapses counter: that one never decreases, so an opening fixed long
	// ago would keep topping the list. review_log has no rows before the
	// fsrs-review-log deployment, so the window can be shorter than asked;
	// historySince tells the page when that is the case.
	const windowStart = new Date(now.getTime() - OPENING_LAPSE_WINDOW_DAYS * 86_400_000);
	const recentLapsesByCard = countRecentLapsesByCard(logRows, windowStart);
	const endCardIds = findEndCardIds(scopedCards, moves);
	const pathByFen = sanPathsFromStart(moves);
	let historySince: Date | null = null;
	for (const row of logRows) {
		if (!historySince || row.reviewedAt < historySince) historySince = row.reviewedAt;
	}
	const ecoByFen = await lookupEcoBatch(
		db,
		moves,
		scopedCards.map((c) => c.fromFen)
	);
	const byOpening = new Map<
		string,
		{
			name: string | null;
			code: string | null;
			cards: number;
			lapses: number;
			endCardLapses: number;
			endCards: EndCardLapse[];
			struggling: number;
		}
	>();
	for (const c of scopedCards) {
		const match = ecoByFen.get(c.fromFen) ?? null;
		const key = match ? `${match.code} ${match.name}` : 'unclassified';
		let entry = byOpening.get(key);
		if (!entry) {
			entry = {
				name: match?.name ?? null,
				code: match?.code ?? null,
				cards: 0,
				lapses: 0,
				endCardLapses: 0,
				endCards: [],
				struggling: 0
			};
			byOpening.set(key, entry);
		}
		const lapses = recentLapsesByCard.get(c.id) ?? 0;
		entry.cards++;
		entry.lapses += lapses;
		if (endCardIds.has(c.id)) {
			entry.endCardLapses += lapses;
			if (lapses > 0) {
				const path = pathByFen.get(fenKey(c.fromFen));
				entry.endCards.push({
					cardId: c.id,
					san: c.san,
					line: path ? [...path, c.san].join(',') : null,
					lapses
				});
			}
		}
		if (isStrugglingCard(c)) entry.struggling++;
	}
	const openingStats: OpeningStat[] = Array.from(byOpening.values())
		.filter((e) => e.lapses > 0) // only openings with recent trouble are interesting here
		.map((e) => {
			const { shown, more } = topEndCardLapses(e.endCards, END_CARDS_PER_OPENING);
			return {
				name: e.name,
				code: e.code,
				totalCards: e.cards,
				recentLapses: e.lapses,
				recentEndCardLapses: e.endCardLapses,
				strugglingCards: e.struggling,
				endCards: shown,
				endCardsMore: more,
				lapseRate: e.lapses / e.cards
			};
		})
		.sort((a, b) => b.recentLapses - a.recentLapses || b.strugglingCards - a.strugglingCards)
		.slice(0, OPENING_STATS_LIMIT);
	const openingWindow: OpeningWindow = {
		days: OPENING_LAPSE_WINDOW_DAYS,
		historySince: historySince ? Math.floor(historySince.getTime() / 1000) : null
	};

	return {
		repertoires,
		deckComposition,
		forecast: forecastBuckets,
		retention,
		openingStats,
		openingWindow,
		dailyStats,
		cardSnapshots,
		today
	};
};
