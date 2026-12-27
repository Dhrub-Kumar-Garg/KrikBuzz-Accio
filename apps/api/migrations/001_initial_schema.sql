CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('live', 'innings_break', 'completed')),
  total_overs INTEGER NOT NULL CHECK (total_overs > 0),
  cycle INTEGER NOT NULL DEFAULT 1 CHECK (cycle > 0),
  current_innings SMALLINT NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  current_over INTEGER NOT NULL DEFAULT 1 CHECK (current_over > 0),
  latest_seq INTEGER NOT NULL DEFAULT 0 CHECK (latest_seq >= 0),
  target INTEGER CHECK (target IS NULL OR target > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq > 0),
  cycle INTEGER NOT NULL CHECK (cycle > 0),
  innings SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  over INTEGER NOT NULL CHECK (over > 0),
  ball_in_over SMALLINT NOT NULL CHECK (ball_in_over BETWEEN 0 AND 6),
  legal_ball BOOLEAN NOT NULL,
  batter TEXT NOT NULL,
  bowler TEXT NOT NULL,
  runs_off_bat SMALLINT NOT NULL CHECK (runs_off_bat BETWEEN 0 AND 6),
  extras SMALLINT NOT NULL DEFAULT 0 CHECK (extras >= 0),
  extra_type TEXT NOT NULL CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye')),
  total_runs SMALLINT NOT NULL CHECK (total_runs >= 0),
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT CHECK (
    wicket_type IS NULL OR wicket_type IN ('bowled', 'caught', 'lbw', 'run_out', 'stumped')
  ),
  dismissed_batter TEXT,
  commentary TEXT,
  scoreboard_runs INTEGER NOT NULL CHECK (scoreboard_runs >= 0),
  scoreboard_wickets SMALLINT NOT NULL CHECK (scoreboard_wickets BETWEEN 0 AND 10),
  scoreboard_legal_balls INTEGER NOT NULL CHECK (scoreboard_legal_balls >= 0),
  scoreboard_overs TEXT NOT NULL,
  scoreboard_run_rate NUMERIC(6, 2) NOT NULL CHECK (scoreboard_run_rate >= 0),
  scoreboard_target INTEGER CHECK (scoreboard_target IS NULL OR scoreboard_target > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_innings_over
  ON balls (match_id, cycle, innings, over);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cycle INTEGER NOT NULL CHECK (cycle > 0),
  innings SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  over INTEGER NOT NULL CHECK (over > 0),
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored')),
  points SMALLINT CHECK (points IS NULL OR points IN (0, 3, 10)),
  actual_bucket TEXT CHECK (actual_bucket IS NULL OR actual_bucket IN ('0-5', '6-10', '11+')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, match_id, cycle, innings, over)
);

CREATE INDEX IF NOT EXISTS idx_predictions_scoring_lookup
  ON predictions (match_id, cycle, innings, over, status);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created
  ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INTEGER NOT NULL CHECK (cycle > 0),
  innings SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  summary TEXT NOT NULL,
  highlight_1 TEXT NOT NULL,
  highlight_2 TEXT NOT NULL,
  highlight_3 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_id, cycle, innings)
);
