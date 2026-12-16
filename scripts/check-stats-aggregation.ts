// Manual check of the /stats aggregation helpers (no test framework in this project).
//
//   npx tsx scripts/check-stats-aggregation.ts
//
// Exits non-zero on the first failed assertion.

import assert from 'node:assert/strict';
import {
	alignZero,
	buildChartData,
	buildDailyStats,
	buildSnapshotSeries,
	countRecentLapsesByCard,
	findEndCardIds,
	sanPathsFromStart,
	topEndCardLapses,
	isLapseRow,
	isMature,
	isStrugglingCard,
	netSeries,
	rate,
	type ReviewLogRow
} from '../src/lib/stats-aggregation';
import { fenKey } from '../src/lib/fen';

let checks = 0;
function check(name: string, actual: unknown, expected: unknown) {
	assert.deepEqual(actual, expected, name);
	checks++;
	console.log(`ok  ${name}`);
}

// ts-fsrs states: New 0, Learning 1, Review 2, Relearning 3. Ratings: Again 1, Good 3, Easy 4.
const row = (over: Partial<ReviewLogRow>): ReviewLogRow => ({
	reviewedAt: new Date('2026-10-10T10:00:00Z'),
	rating: 3,
	source: 'DRILL',
	stateBefore: 2,
	scheduledDaysBefore: 5,
	stateAfter: 2,
	scheduledDaysAfter: 10,
	...over
});

// 1. Maturity threshold is >= 21 days, Review state only.
check('20 days is young', isMature(2, 20), false);
check('21 days is mature', isMature(2, 21), true);
check('Relearning with a long interval is not mature', isMature(3, 40), false);
check('null interval is young', isMature(2, null), false);

// 2. Retention: Review-state DRILL reviews only, split at 21 days.
const retentionRows = [
	row({ scheduledDaysBefore: 20, rating: 3 }), // young success
	row({ scheduledDaysBefore: 20, rating: 1, stateAfter: 3, scheduledDaysAfter: 0 }), // young fail
	row({ scheduledDaysBefore: 21, rating: 4, scheduledDaysAfter: 40 }), // mature success
	row({ stateBefore: 0, scheduledDaysBefore: null, stateAfter: 1, scheduledDaysAfter: 0 }), // new card: ignored
	row({ stateBefore: 1, scheduledDaysBefore: 0 }), // learning step: ignored
	row({ stateBefore: 3, scheduledDaysBefore: 0 }), // relearning step: ignored
	row({ source: 'REVIEW_DEVIATION', scheduledDaysBefore: 5, rating: 1 }) // not a scheduled review: ignored
];
const [d1] = buildDailyStats(retentionRows, 'UTC');
check('young reviews', [d1.youngReviews, d1.youngSuccess], [2, 1]);
check('mature reviews', [d1.matureReviews, d1.matureSuccess], [1, 1]);

// 3. Net matured: counts every source, in both directions.
const maturedRows = [
	row({ scheduledDaysBefore: 15, scheduledDaysAfter: 30 }), // young -> mature
	row({ stateBefore: 3, scheduledDaysBefore: 0, scheduledDaysAfter: 25 }), // relearning -> mature
	row({ scheduledDaysBefore: 30, rating: 1, stateAfter: 3, scheduledDaysAfter: 0 }), // mature -> lost
	row({
		source: 'REVIEW_DEVIATION',
		scheduledDaysBefore: 60,
		rating: 1,
		stateAfter: 3,
		scheduledDaysAfter: 0
	}), // lost via game review
	row({ scheduledDaysBefore: 30, scheduledDaysAfter: 60 }), // stays mature: no change
	row({ scheduledDaysBefore: 5, scheduledDaysAfter: 10 }) // stays young: no change
];
const [d2] = buildDailyStats(maturedRows, 'UTC');
check('matured and lost', [d2.matured, d2.lost], [2, 2]);

// 4. Local day: 22:30Z on the 12th is 00:30 on the 13th in Paris (CEST).
const lateRow = row({ reviewedAt: new Date('2026-10-12T22:30:00Z') });
check('Paris day', buildDailyStats([lateRow], 'Europe/Paris')[0].day, '2026-10-13');
check('UTC day', buildDailyStats([lateRow], 'UTC')[0].day, '2026-10-12');

// 5. Daily chart: 30 days ending today, clipped to the first logged day.
const daily = buildDailyStats(
	[
		row({ reviewedAt: new Date('2026-10-05T10:00:00Z'), scheduledDaysBefore: 3 }),
		row({ reviewedAt: new Date('2026-10-12T10:00:00Z'), scheduledDaysBefore: 30 })
	],
	'UTC'
);
const month = buildChartData(daily, '1m', '2026-10-13')!;
check('1m is daily', month.granularity, 'day');
check(
	'1m clipped to first log day',
	[month.firstDay, month.buckets.length, month.rangeDays],
	['2026-10-05', 9, 9]
);
check('empty days are present', month.buckets[1].youngReviews, 0);

// 6. Weekly chart: buckets start on Monday (2026-10-05 is a Monday).
const year = buildChartData(daily, '1y', '2026-10-13')!;
check('1y is weekly', year.granularity, 'week');
check(
	'weekly keys are Mondays',
	year.buckets.map((b) => b.start),
	['2026-10-05', '2026-10-12']
);
check(
	'week 1 holds the young review, week 2 the mature one',
	year.buckets.map((b) => [b.youngReviews, b.matureReviews]),
	[
		[1, 0],
		[0, 1]
	]
);

// 7. A full 30 day window with older data: starts exactly 29 days before today.
const old = buildDailyStats([row({ reviewedAt: new Date('2025-01-01T10:00:00Z') })], 'UTC');
const fullMonth = buildChartData(old, '1m', '2026-10-13')!;
check('1m window length', [fullMonth.firstDay, fullMonth.buckets.length], ['2026-09-14', 30]);
check(
	'all starts at the first log day',
	buildChartData(old, 'all', '2026-10-13')!.firstDay,
	'2025-01-01'
);
check('no log gives null', buildChartData([], '1m', '2026-10-13'), null);

// 8. Rates and series.
check('rate of nothing is null', rate(0, 0), null);
check('rate', rate(3, 4), 0.75);
check(
	'net and cumulative',
	netSeries([
		{
			start: 'a',
			youngReviews: 0,
			youngSuccess: 0,
			matureReviews: 0,
			matureSuccess: 0,
			matured: 3,
			lost: 1
		},
		{
			start: 'b',
			youngReviews: 0,
			youngSuccess: 0,
			matureReviews: 0,
			matureSuccess: 0,
			matured: 0,
			lost: 2
		}
	]),
	{ net: [2, -2], cumulative: [2, 0] }
);

// 9. Zero alignment: both axes put zero at the same relative height.
const { a, b } = alignZero([-2, 6], [0, 46]);
const zeroFrac = (r: [number, number]) => -r[0] / (r[1] - r[0]);
assert.ok(Math.abs(zeroFrac(a) - zeroFrac(b)) < 1e-9, 'zero aligned');
assert.ok(a[0] <= -2 && a[1] >= 6 && b[0] <= 0 && b[1] >= 46, 'ranges still cover the data');
checks++;
console.log('ok  zero alignment');
check('no negatives keeps zero at the bottom', alignZero([0, 6], [0, 46]), {
	a: [0, 10],
	b: [0, 50]
});

// 10. Struggling cards (red dot on the Build graph): 3+ lapses and not mature.
// Maturity is isMature everywhere (Anki's convention: 21 days or more), shared
// by the graph, the dot and the /stats charts.
const card = (state: number | null, lapses: number | null, scheduledDays: number | null) => ({
	state,
	lapses,
	scheduledDays
});
check('2 lapses is not struggling', isStrugglingCard(card(2, 2, 3)), false);
check('3 lapses young card is struggling', isStrugglingCard(card(2, 3, 5)), true);
check('3 lapses relearning card is struggling', isStrugglingCard(card(3, 3, 1)), true);
check('3 lapses at 20 days still has the dot', isStrugglingCard(card(2, 3, 20)), true);
check('3 lapses at exactly 21 days is mature, no dot', isStrugglingCard(card(2, 3, 21)), false);
check('3 lapses beyond 21 days is mature, no dot', isStrugglingCard(card(2, 3, 22)), false);
check('null lapses is not struggling', isStrugglingCard(card(null, null, null)), false);

// 11. Snapshot series: levels carried forward, weeks show their last value.
const snaps = [
	{ day: '2026-10-05', total: 100, struggling: 4 },
	{ day: '2026-10-07', total: 110, struggling: 6 },
	{ day: '2026-10-15', total: 120, struggling: 5 }
];
const daySeries = buildSnapshotSeries(snaps, '1m', '2026-10-16');
check('no snapshot gives no series', buildSnapshotSeries([], '1m', '2026-10-16'), null);
check('1 month starts at the first snapshot', daySeries?.firstDay, '2026-10-05');
check('1 month is daily up to today', daySeries?.buckets.length, 12);
check('missing day carries the previous value', daySeries?.buckets[1], {
	start: '2026-10-06',
	total: 100,
	struggling: 4
});
check('last day carries the latest snapshot', daySeries?.buckets.at(-1), {
	start: '2026-10-16',
	total: 120,
	struggling: 5
});
const weekSeries = buildSnapshotSeries(snaps, 'all', '2026-10-16');
check('weeks start on Monday and show their last value', weekSeries?.buckets, [
	{ start: '2026-10-05', total: 110, struggling: 6 },
	{ start: '2026-10-12', total: 120, struggling: 5 }
]);
check(
	'a window starting after the first snapshot keeps the value carried in',
	buildSnapshotSeries(snaps, '1m', '2026-11-20')?.buckets[0],
	{ start: '2026-10-22', total: 120, struggling: 5 }
);

// 8. Trouble by Opening: recent lapses come from the log, end cards from the move graph.
check('Again on a Review card is a lapse', isLapseRow(row({ rating: 1 })), true);
check(
	'game-review failure is a lapse too',
	isLapseRow(row({ rating: 1, source: 'REVIEW_DEVIATION' })),
	true
);
check(
	'Again in a learning step is not a lapse',
	isLapseRow(row({ rating: 1, stateBefore: 1 })),
	false
);
check('Good on a Review card is not a lapse', isLapseRow(row({ rating: 3 })), false);
check('other sources are not lapses', isLapseRow(row({ rating: 1, source: 'ANTI_GAFFE' })), false);

const since = new Date('2026-09-14T00:00:00Z');
const lapseLog = [
	{ ...row({ rating: 1, reviewedAt: new Date('2026-12-01T10:00:00Z') }), cardId: 1 },
	{ ...row({ rating: 1, reviewedAt: new Date('2026-11-01T10:00:00Z') }), cardId: 1 },
	{ ...row({ rating: 1, reviewedAt: new Date('2026-09-13T23:59:59Z') }), cardId: 1 }, // before the window
	{ ...row({ rating: 3, reviewedAt: new Date('2026-12-02T10:00:00Z') }), cardId: 2 }, // success
	{ ...row({ rating: 1, source: 'REVIEW_DEVIATION' }), cardId: 2 }
];
check(
	'recent lapses are counted per card inside the window',
	[...countRecentLapsesByCard(lapseLog, since)],
	[
		[1, 2],
		[2, 1]
	]
);

// 1. e4 e5 2. Nf3 (card 10 at the start, card 11 after 1...e5), nothing after 2. Nf3.
const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
const afterE5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2';
const afterNf3 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
const moveList = [
	{ fromFen: startFen, toFen: afterE4, san: 'e4' },
	{ fromFen: afterE4, toFen: afterE5, san: 'e5' },
	{ fromFen: afterE5, toFen: afterNf3, san: 'Nf3' }
];
const cardList = [
	{ id: 10, fromFen: startFen, san: 'e4' },
	{ id: 11, fromFen: afterE5, san: 'Nf3' },
	{ id: 12, fromFen: afterE5, san: 'Nc3' } // no such move in the tree: unknown, not an end card
];
check(
	'only the card with no continuation is an end card',
	[...findEndCardIds(cardList, moveList)],
	[11]
);
check(
	'a continuation that differs only by move counters still counts',
	[
		...findEndCardIds(
			[{ id: 10, fromFen: startFen, san: 'e4' }],
			[
				{ fromFen: startFen, toFen: afterE4, san: 'e4' },
				{ fromFen: afterE4.replace(' 0 1', ' 5 9'), toFen: afterE5, san: 'e5' }
			]
		)
	],
	[]
);

// 9. End cards list: SAN paths for the Build deep link, and the per-opening cap.
const paths = sanPathsFromStart(moveList);
check('path to the start is empty', paths.get(fenKey(startFen)), []);
check('path to a position follows the moves', paths.get(fenKey(afterE5)), ['e4', 'e5']);
check(
	'a position outside the tree has no path',
	paths.get(fenKey('8/8/8/8/8/8/8/K6k w - -')),
	undefined
);
const cut = topEndCardLapses(
	[
		{ cardId: 1, san: 'a', line: 'e4,a', lapses: 2 },
		{ cardId: 2, san: 'b', line: 'e4,b', lapses: 9 },
		{ cardId: 3, san: 'c', line: null, lapses: 2 },
		{ cardId: 4, san: 'd', line: 'e4,d', lapses: 5 }
	],
	3
);
check(
	'most-failed first, ties stable',
	cut.shown.map((c) => c.cardId),
	[2, 4, 1]
);
check('cards beyond the cap are counted', cut.more, 1);

console.log(`\n${checks} checks passed`);
