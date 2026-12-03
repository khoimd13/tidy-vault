/**
 * Does a photo clearly show someone's face? (pure maths on the image embedding)
 *
 * People usually want to keep those, so such photos are never ticked in advance and come last in
 * their group (near-duplicates excepted: another copy stays). No separate face detector: the photo
 * is compared with descriptions of people and of everything else, using the vector already stored.
 */
import { isEmptyImage, type Quality } from './quality';
import { dot, LOGIT_SCALE, normalize, type TextBank } from './zeroShot';

export const PEOPLE_PROMPTS: readonly string[] = [
  "a close-up photo of a person's face",
  'a portrait photo of a person',
  'a selfie',
  'a group photo of people',
  'a photo of a child',
  'a family photo',
];

export const NO_PEOPLE_PROMPTS: readonly string[] = [
  'a photo of an object',
  'a landscape photo',
  'a photo of food',
  'a photo of a pet',
  'a photo of a building',
  'a photo of a room',
  'a screenshot of text',
  'a photo of a paper document',
  'a photo of the floor',
  'a photo of a plain wall',
  'a cartoon or comic',
  'a product photo on a plain white background',
];

/**
 * Measured with the real model: clear (drawn) portraits 0.63–0.84, a heavily blurred one 0.53,
 * 50 real images without people at most 0.18.
 */
export const FACE_AT = 0.55;
/** Highest score of a photo with a clear face: below High, even after learning nudges it up. */
export const FACE_MAX_SCORE = 0.75;

const cache = new WeakMap<TextBank, WeakMap<Float32Array, number>>();

/** Probability (0..1) that the photo is of people; 0 when the bank has no people descriptions. */
export function peopleProbability(vec: Float32Array, bank: TextBank): number {
  const people = bank.people;
  if (!people) return 0;
  let perBank = cache.get(bank);
  if (!perBank) {
    perBank = new WeakMap();
    cache.set(bank, perBank);
  }
  const hit = perBank.get(vec);
  if (hit !== undefined) return hit;
  const unit = normalize(vec);
  const yes = people.yes.map((v) => LOGIT_SCALE * dot(unit, v));
  const no = people.no.map((v) => LOGIT_SCALE * dot(unit, v));
  const max = Math.max(...yes, ...no);
  const sum = (logits: number[]) => logits.reduce((s, x) => s + Math.exp(x - max), 0);
  const prob = sum(yes) / (sum(yes) + sum(no));
  perBank.set(vec, prob);
  return prob;
}

/**
 * A face you can actually see. Only the model decides this (a badly blurred face already falls
 * below FACE_AT), plus the empty/very dark check: measured sharpness is unreliable here, because a
 * perfectly good selfie in dim light has little fine detail in a small thumbnail.
 */
export function showsClearFace(
  vec: Float32Array,
  quality: Quality | null,
  bank: TextBank,
): boolean {
  if (quality && isEmptyImage(quality)) return false;
  return peopleProbability(vec, bank) >= FACE_AT;
}
