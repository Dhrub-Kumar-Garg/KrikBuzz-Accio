-- Align initial schema with Krikbuzz Live database specification.
-- Runs once inside a transaction tracked by schema_migrations.

-- users: enforce lowercase email and default role 'fan'
UPDATE users
SET email = lower(email)
WHERE email <> lower(email);

ALTER TABLE users
  ALTER COLUMN role SET DEFAULT 'fan';

ALTER TABLE users
  ADD CONSTRAINT users_email_lowercase_check CHECK (email = lower(email));

-- matches: rename cycle/latest_seq and add roster_json
ALTER TABLE matches RENAME COLUMN cycle TO current_cycle;
ALTER TABLE matches RENAME COLUMN latest_seq TO last_seq;
ALTER TABLE matches
  ADD COLUMN roster_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- balls: align column names, add team/non-striker/commentary_source/server_ts, make extra_type nullable
ALTER TABLE balls RENAME COLUMN ball_in_over TO ball;
ALTER TABLE balls RENAME COLUMN legal_ball TO is_legal;
ALTER TABLE balls RENAME COLUMN runs_off_bat TO runs_bat;
ALTER TABLE balls RENAME COLUMN dismissed_batter TO player_out;

ALTER TABLE balls
  ADD COLUMN batting_team TEXT NOT NULL DEFAULT '',
  ADD COLUMN bowling_team TEXT NOT NULL DEFAULT '',
  ADD COLUMN non_striker TEXT NOT NULL DEFAULT '',
  ADD COLUMN commentary_source TEXT,
  ADD COLUMN server_ts TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE balls
  ALTER COLUMN batting_team DROP DEFAULT,
  ALTER COLUMN bowling_team DROP DEFAULT,
  ALTER COLUMN non_striker DROP DEFAULT;

ALTER TABLE balls DROP CONSTRAINT IF EXISTS balls_extra_type_check;
ALTER TABLE balls ALTER COLUMN extra_type DROP NOT NULL;

UPDATE balls
SET extra_type = NULL
WHERE extra_type = 'none';

ALTER TABLE balls
  ADD CONSTRAINT balls_extra_type_check
    CHECK (extra_type IS NULL OR extra_type IN ('wide', 'noball', 'bye', 'legbye'));

ALTER TABLE balls
  ADD CONSTRAINT balls_commentary_source_check
    CHECK (commentary_source IS NULL OR commentary_source IN ('ai', 'template'));

-- predictions: status 'open' | 'scored' | 'void' and scored_at timestamp
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS predictions_status_check;

UPDATE predictions
SET status = 'open'
WHERE status = 'pending';

ALTER TABLE predictions
  ALTER COLUMN status SET DEFAULT 'open';

ALTER TABLE predictions
  ADD CONSTRAINT predictions_status_check
    CHECK (status IN ('open', 'scored', 'void'));

ALTER TABLE predictions
  ADD COLUMN scored_at TIMESTAMPTZ;

-- innings_summaries: highlights jsonb array and source
ALTER TABLE innings_summaries
  ADD COLUMN highlights JSONB;

UPDATE innings_summaries
SET highlights = jsonb_build_array(highlight_1, highlight_2, highlight_3)
WHERE highlights IS NULL;

ALTER TABLE innings_summaries
  ALTER COLUMN highlights SET NOT NULL;

ALTER TABLE innings_summaries
  DROP COLUMN highlight_1,
  DROP COLUMN highlight_2,
  DROP COLUMN highlight_3;

ALTER TABLE innings_summaries
  ADD COLUMN source TEXT NOT NULL DEFAULT 'ai'
    CHECK (source IN ('ai', 'template'));

-- push_subscriptions: bonus web push notifications
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  keys JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON push_subscriptions (user_id);
