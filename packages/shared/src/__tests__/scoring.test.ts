import { describe, expect, it } from 'vitest';
import {
  classifyOverBucket,
  computeOvers,
  computeRunRate,
  computeScoreboard,
  isLegalExtra,
  scorePrediction,
} from '../scoring.js';

describe('pure cricket scoring', () => {
  it('formats overs from legal balls only', () => {
    expect(computeOvers(0)).toBe('0.0');
    expect(computeOvers(5)).toBe('0.5');
    expect(computeOvers(6)).toBe('1.0');
    expect(computeOvers(14)).toBe('2.2');
  });

  it('computes run rate safely with zero legal balls and rounds to 2 decimals', () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(2, 0)).toBe(0);
    expect(computeRunRate(10, 6)).toBe(10);
    expect(computeRunRate(10, 7)).toBe(8.57);
  });

  it('classifies over run buckets and scores exact/adjacent/miss', () => {
    expect(classifyOverBucket(0)).toBe('0-5');
    expect(classifyOverBucket(5)).toBe('0-5');
    expect(classifyOverBucket(6)).toBe('6-10');
    expect(classifyOverBucket(10)).toBe('6-10');
    expect(classifyOverBucket(11)).toBe('11+');

    expect(scorePrediction('0-5', '0-5')).toBe(10);
    expect(scorePrediction('0-5', '6-10')).toBe(3);
    expect(scorePrediction('6-10', '11+')).toBe(3);
    expect(scorePrediction('0-5', '11+')).toBe(0);
    expect(scorePrediction('11+', '0-5')).toBe(0);
  });

  it('excludes wides and no-balls from legal ball count in scoreboard calculation', () => {
    expect(isLegalExtra('wide')).toBe(false);
    expect(isLegalExtra('noball')).toBe(false);
    expect(isLegalExtra('bye')).toBe(true);
    expect(isLegalExtra('legbye')).toBe(true);
    expect(isLegalExtra('none')).toBe(true);

    const board = computeScoreboard(
      [
        { innings: 1, runsOffBat: 4, extras: 0, extraType: 'none', isWicket: false },
        { innings: 1, runsOffBat: 0, extras: 1, extraType: 'wide', isWicket: false },
        { innings: 1, runsOffBat: 1, extras: 1, extraType: 'noball', isWicket: false },
        { innings: 1, runsOffBat: 0, extras: 2, extraType: 'legbye', isWicket: false },
        { innings: 1, runsOffBat: 0, extras: 0, extraType: 'none', isWicket: true },
        { innings: 2, runsOffBat: 6, extras: 0, extraType: 'none', isWicket: false },
      ],
      1,
    );

    expect(board).toEqual({
      innings: 1,
      runs: 9,
      wickets: 1,
      legalBalls: 3,
      overs: '0.3',
      runRate: 18,
      target: null,
    });
  });
});
