-- 0039_maia_elo.sql
-- Add maia_elo to user_settings: the Elo the Maia tab of Build (client-side
-- Maia 3 move prediction) predicts moves for. A global setting like
-- players_rating_bracket: one value per user, shared by every repertoire.
--
-- 1500 is the starting value used in maia3-js's own examples. The accepted
-- range is enforced by PATCH /api/settings, not by a CHECK constraint, same as
-- the other numeric settings.

ALTER TABLE user_settings ADD COLUMN maia_elo INTEGER NOT NULL DEFAULT 1500;
