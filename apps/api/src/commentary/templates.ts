import type { CommentaryBallFact } from './validator.js';

type TemplateBuilder = (ball: CommentaryBallFact) => string;

const DOT_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.bowler} keeps it tight and ${b.batter} defends calmly for a dot ball.`,
  (b) => `Solid defense from ${b.batter} off ${b.bowler}, no run.`,
  (b) => `${b.bowler} hits a crisp line and ${b.batter} blocks it away.`,
];

const SINGLE_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.batter} nudges ${b.bowler} into space and rotates strike for 1.`,
  (b) => `Calm single from ${b.batter} off ${b.bowler}.`,
  (b) => `${b.batter} pushes ${b.bowler} into the gap for a quick single.`,
];

const TWO_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.batter} works ${b.bowler} into the outfield for 2 runs.`,
  (b) => `Good running as ${b.batter} collects a couple off ${b.bowler}.`,
  (b) => `${b.batter} drives ${b.bowler} wide of the ring for 2.`,
];

const THREE_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.batter} places ${b.bowler} deep into the gap and runs 3.`,
  (b) => `Hard running between the wickets as ${b.batter} takes 3 off ${b.bowler}.`,
];

const FOUR_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.batter} cracks ${b.bowler} to the fence for a crisp 4.`,
  (b) => `Clean timing from ${b.batter} off ${b.bowler} for a boundary.`,
  (b) => `${b.batter} finds the gap off ${b.bowler} and picks up 4 runs.`,
];

const SIX_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.batter} launches ${b.bowler} high over the ropes for 6.`,
  (b) => `Clean strike from ${b.batter} off ${b.bowler} for a maximum.`,
  (b) => `${b.batter} gets right underneath ${b.bowler} and sends it for 6.`,
];

const WIDE_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.bowler} strays outside the line and concedes a wide.`,
  (b) => `Wide ball from ${b.bowler} while bowling to ${b.batter}.`,
];

const NOBALL_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `${b.bowler} oversteps and sends down a no-ball to ${b.batter}.`,
  (b) => `No-ball called against ${b.bowler} on that delivery to ${b.batter}.`,
];

const BYE_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `Passed ${b.batter} off ${b.bowler} for ${String(b.extras)} bye.`,
  (b) => `Missed by ${b.batter}, batters sneak ${String(b.extras)} bye off ${b.bowler}.`,
];

const LEGBYE_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `Off the pad of ${b.batter} from ${b.bowler} for ${String(b.extras)} leg-bye.`,
  (b) => `${b.bowler} hits the pad of ${b.batter} and yields ${String(b.extras)} leg-bye.`,
];

const WICKET_TEMPLATES: readonly TemplateBuilder[] = [
  (b) => `Wicket! ${b.playerOut ?? b.batter} is dismissed off ${b.bowler}.`,
  (b) => `Big moment as ${b.bowler} sees ${b.playerOut ?? b.batter} depart.`,
  (b) => `Out! ${b.playerOut ?? b.batter} walks back after that ball from ${b.bowler}.`,
];

function pickTemplate(templates: readonly TemplateBuilder[], seed: number): TemplateBuilder {
  const index = Math.abs(seed) % templates.length;
  return templates[index] ?? templates[0] ?? ((b) => `${b.bowler} delivers to ${b.batter}.`);
}

/**
 * Generates a grounded, varied fallback commentary line strictly from this ball's facts.
 * Every template complies with `validateCommentaryLine`.
 */
export function buildTemplateCommentary(ball: CommentaryBallFact): string {
  if (ball.wicketType !== null) {
    return pickTemplate(WICKET_TEMPLATES, ball.seq)(ball);
  }
  if (ball.extraType === 'wide') {
    return pickTemplate(WIDE_TEMPLATES, ball.seq)(ball);
  }
  if (ball.extraType === 'noball') {
    return pickTemplate(NOBALL_TEMPLATES, ball.seq)(ball);
  }
  if (ball.extraType === 'bye') {
    return pickTemplate(BYE_TEMPLATES, ball.seq)(ball);
  }
  if (ball.extraType === 'legbye') {
    return pickTemplate(LEGBYE_TEMPLATES, ball.seq)(ball);
  }
  if (ball.runsBat === 6) {
    return pickTemplate(SIX_TEMPLATES, ball.seq)(ball);
  }
  if (ball.runsBat === 4) {
    return pickTemplate(FOUR_TEMPLATES, ball.seq)(ball);
  }
  if (ball.runsBat === 3) {
    return pickTemplate(THREE_TEMPLATES, ball.seq)(ball);
  }
  if (ball.runsBat === 2) {
    return pickTemplate(TWO_TEMPLATES, ball.seq)(ball);
  }
  if (ball.runsBat === 1) {
    return pickTemplate(SINGLE_TEMPLATES, ball.seq)(ball);
  }
  return pickTemplate(DOT_TEMPLATES, ball.seq)(ball);
}
