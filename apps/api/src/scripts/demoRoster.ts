import { matchRosterSchema, type MatchRoster } from '@krikbuzz/shared';

export const DEMO_TEAM_A_NAME = 'Mumbai Mariners';
export const DEMO_TEAM_B_NAME = 'Bengaluru Bolts';

/** Fictional 11-a-side squads for the always-live `demo` match (6 bowlers each). */
export const DEMO_ROSTER: MatchRoster = matchRosterSchema.parse({
  teamA: {
    name: DEMO_TEAM_A_NAME,
    shortName: 'MUM',
    players: [
      { name: 'Aarav Kulkarni', role: 'batter', isBowler: false, isCaptain: true },
      { name: 'Rohan Deshmukh', role: 'wicket_keeper', isBowler: false, isWicketKeeper: true },
      { name: 'Kabir Malhotra', role: 'batter', isBowler: false },
      { name: 'Nikhil Sawant', role: 'batter', isBowler: false },
      { name: 'Tanmay Joshi', role: 'batter', isBowler: false },
      { name: 'Devansh Patwardhan', role: 'all_rounder', isBowler: true },
      { name: 'Samarth Nair', role: 'all_rounder', isBowler: true },
      { name: 'Vikramaditya Rao', role: 'bowler', isBowler: true },
      { name: 'Pranav Gokhale', role: 'bowler', isBowler: true },
      { name: 'Harshvardhan Kulkarni', role: 'bowler', isBowler: true },
      { name: 'Ishaan Verma', role: 'bowler', isBowler: true },
    ],
  },
  teamB: {
    name: DEMO_TEAM_B_NAME,
    shortName: 'BLR',
    players: [
      { name: 'Karthik Shetty', role: 'batter', isBowler: false, isCaptain: true },
      { name: 'Siddharth Menon', role: 'wicket_keeper', isBowler: false, isWicketKeeper: true },
      { name: 'Arjun Hegde', role: 'batter', isBowler: false },
      { name: 'Vivaan Rao', role: 'batter', isBowler: false },
      { name: 'Aditya Gowda', role: 'batter', isBowler: false },
      { name: 'Raghav Subramanian', role: 'all_rounder', isBowler: true },
      { name: 'Mihir Iyer', role: 'all_rounder', isBowler: true },
      { name: 'Darshan Bhat', role: 'bowler', isBowler: true },
      { name: 'Yashwanth Murthy', role: 'bowler', isBowler: true },
      { name: 'Tejas Reddy', role: 'bowler', isBowler: true },
      { name: 'Kunal Kamath', role: 'bowler', isBowler: true },
    ],
  },
});
