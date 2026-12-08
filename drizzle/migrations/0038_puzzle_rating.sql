-- 0038_puzzle_rating.sql
-- Add puzzle_rating: one row per user with the global Elo-style rating used to
-- adapt the difficulty of the /puzzles page automatically.
--
-- A dedicated table (rather than columns on user_settings) because user_settings
-- has no UNIQUE constraint on user_id, so two concurrent first attempts could
-- insert two rows. Here user_id is the primary key, which makes the first-use
-- insert safe (ON CONFLICT DO NOTHING).
--
-- rated_attempts drives the K-factor (large steps while the rating converges).
-- A user without a row is treated as 1500 with 0 rated attempts.

CREATE TABLE puzzle_rating (
	user_id INTEGER PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
	rating INTEGER NOT NULL DEFAULT 1500,
	rated_attempts INTEGER NOT NULL DEFAULT 0,
	updated_at TIMESTAMP NOT NULL
);
