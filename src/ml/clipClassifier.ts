import type { CategoryScore } from '../shared/types';
import { heuristicClassifier, type Classifier } from './classifier';
import { duplicateScore, type DuplicateMatch } from './duplicates';
import { FACE_MAX_SCORE, showsClearFace } from './people';
import { isEmptyImage, poorQualityScore, qualityReason, type Quality } from './quality';
import { ageScore, screenShapeScore } from './signals';
import { videoScores } from './videos';
import { zeroShot, type TextBank, type ZeroShotResult } from './zeroShot';

/** What the image model measured for one photo. */
export interface Analysis {
  vec: Float32Array;
  /** Sharpness, brightness and contrast of the thumbnail; null for older analyses. */
  quality: Quality | null;
}

/** Below this total clutter probability a photo is not suggested by the AI alone. */
const MIN_CLUTTER = 0.3;
/** Poor-quality score at which a photo the AI sees as a memory is still offered as "not sure". */
const POOR_ENOUGH_ALONE = 0.9;
/** How sure the model must be that a photo with a clear face is blurry. */
const FACE_BLUR_AT = 0.4;
/** Confidence for images with essentially nothing to see (blank, very dark, washed out). */
const EMPTY_SCORE = 0.9;

/**
 * Zero-shot results only depend on the embedding and the text bank, so they are cached across
 * re-renders (the bank is rebuilt only when the model reloads).
 */
const cache = new WeakMap<TextBank, WeakMap<Float32Array, ZeroShotResult[]>>();

function cachedZeroShot(embedding: Float32Array, bank: TextBank): ZeroShotResult[] {
  let perBank = cache.get(bank);
  if (!perBank) {
    perBank = new WeakMap();
    cache.set(bank, perBank);
  }
  let result = perBank.get(embedding);
  if (!result) {
    result = zeroShot(embedding, bank);
    perBank.set(embedding, result);
  }
  return result;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Photos with a clear face are usually kept: never High, so never ticked in advance. They only
 * count as blurry when the model sees the blur too, not just the sharpness measurement.
 */
function holdBackFaces(scores: CategoryScore[], analysis: Analysis, bank: TextBank) {
  if (scores.length === 0 || !showsClearFace(analysis.vec, analysis.quality, bank)) return scores;
  const blurry = cachedZeroShot(analysis.vec, bank).find((r) => r.categoryId === 'blurry');
  const seenBlurry = (blurry?.prob ?? 0) >= FACE_BLUR_AT;
  const kept = scores.filter((s) => s.categoryId !== 'blurry' || seenBlurry);
  return kept.map((s): CategoryScore => ({
    ...s,
    score: Math.min(s.score, FACE_MAX_SCORE),
    reasons: [...s.reasons, 'Shows a face'],
    face: true,
  }));
}

/**
 * CLIP-based classifier.
 * - Confidence = total probability that the photo is clutter of any kind (versus the everyday
 *   "keep" labels); the category is the best-matching clutter category, explained by its closest
 *   description. A phone-screen shape, poor measured quality and age nudge confidence up.
 * - Measured quality keeps the "blurry" category honest: a photo the model calls blurry but that
 *   measures sharp is toned down; one the model calls a memory but that measures very poor is
 *   still offered, at Medium (never preselected).
 * - Photos that clearly show a face are held back (see people.ts), except near-duplicates.
 * - Near-duplicates (all but the sharpest of a burst) are suggested from `duplicates`.
 * Photos without an analysis yet use `fallback`.
 */
export function createClipClassifier(
  bank: TextBank,
  analyses: ReadonlyMap<string, Analysis>,
  fallback: Classifier = heuristicClassifier,
  duplicates: ReadonlyMap<string, DuplicateMatch> = new Map(),
): Classifier {
  return {
    score(item, now) {
      const analysis = analyses.get(item.id);
      if (item.kind === 'video') {
        if (!analysis) return videoScores(item, null);
        const cover = { results: cachedZeroShot(analysis.vec, bank), quality: analysis.quality };
        return holdBackFaces(videoScores(item, cover), analysis, bank);
      }
      if (!analysis) return fallback.score(item, now);

      let out: CategoryScore[] = [];
      const results = cachedZeroShot(analysis.vec, bank);
      const best = results[0];
      const clutter = results.reduce((sum, r) => sum + r.prob, 0);
      const age = ageScore(item.takenAt, now);
      const poor = analysis.quality ? poorQualityScore(analysis.quality) : 0;
      const poorReason = analysis.quality ? qualityReason(analysis.quality) : null;
      const empty = analysis.quality ? isEmptyImage(analysis.quality) : false;
      const dated = (reasons: string[]) => {
        if (item.takenAt && age > 0.3) reasons.push(`From ${item.takenAt.slice(0, 4)}`);
        return reasons.map(capitalize);
      };

      if (best && clutter >= MIN_CLUTTER) {
        const shape = screenShapeScore(item.aspect);
        let score = clutter + 0.15 * shape * (1 - clutter);
        if (best.categoryId === 'blurry' && poor < 0.2) score *= 0.7; // the model guessed; it's sharp
        score += 0.3 * poor * (1 - score);
        score = Math.min(1, score + 0.05 * age);
        // Clearly poor measured quality wins: an empty or very blurry image belongs with the
        // blurry ones whatever the model guessed it shows.
        const poorWins = poor >= POOR_ENOUGH_ALONE && poorReason !== null;
        const reasons = poorWins
          ? [poorReason, `Looks like ${best.bestPrompt}`]
          : [`Looks like ${best.bestPrompt}`];
        if (!poorWins && poorReason && poor >= 0.5) reasons.push(poorReason);
        if (shape === 1) reasons.push('Phone-screen shape');
        const categoryId = poorWins ? 'blurry' : best.categoryId;
        out.push({
          categoryId,
          score: empty ? Math.max(score, EMPTY_SCORE) : score,
          reasons: dated(reasons),
        });
      } else if (poor >= POOR_ENOUGH_ALONE && poorReason) {
        // Empty images are clutter whatever the model thinks (High); a blurry photo that still
        // shows something the model sees as a memory is only offered as "not sure" (Medium).
        out.push({
          categoryId: 'blurry',
          score: empty ? EMPTY_SCORE : 0.62,
          reasons: dated([poorReason]),
        });
      }

      out = holdBackFaces(out, analysis, bank);

      // Empty images belong with the empty ones, never in a burst (a blank "kept" photo is useless).
      const dup = empty ? undefined : duplicates.get(item.id);
      if (dup) {
        const apart = dup.minutesApart === null ? 'the same day' : `${dup.minutesApart} min apart`;
        out.push({
          categoryId: 'duplicates',
          score: duplicateScore(dup.similarity),
          reasons: dated([`Very similar to a photo taken ${apart}`, 'Keeping the sharpest']),
          relatedId: dup.keepId,
        });
      }
      return out;
    },
  };
}
