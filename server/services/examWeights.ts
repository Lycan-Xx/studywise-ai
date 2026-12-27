/**
 * Topic weights for exam planning.
 *
 * The model returns weights on very different scales from one paper to the
 * next (shares like 0.4/0.3/0.2 from one, raw marks like 5/3/2 from another).
 * These helpers make them comparable: every paper's topics are normalised to
 * sum to 1 before they are merged, so no single paper can drown out the rest.
 */
export interface WeightedTopic {
  name: string;
  weight?: number;
}

const STOP_WORDS = new Set([
  'and', 'or', 'of', 'the', 'in', 'for', 'to', 'a', 'an', 'with', 'on', 'by', 'from',
]);

/** First five letters of each content word, so "synthesis"/"synthetic" meet */
function stems(name: string): Set<string> {
  const out = new Set<string>();
  for (const word of name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ')) {
    if (!word || STOP_WORDS.has(word)) continue;
    out.add(word.length >= 6 ? word.slice(0, 5) : word);
  }
  return out;
}

/** Approximate sameness: mostly shared words, or one name contained in the other */
function sameTopic(a: string, b: string): boolean {
  const first = stems(a);
  const second = stems(b);
  if (!first.size || !second.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let shared = 0;
  for (const word of first) if (second.has(word)) shared += 1;
  if (shared === 0) return false;
  const union = new Set([...first, ...second]).size;
  if (shared / union >= 0.75) return true;
  const min = Math.min(first.size, second.size);
  const max = Math.max(first.size, second.size);
  return shared >= 2 && shared === min && shared / max >= 0.5;
}

/**
 * Weights become shares of 1. Topics without a usable weight share the
 * average, so one missing number can't dominate. A list with no weights at all
 * gets equal shares (true equality, and it keeps merging consistent).
 */
export function normaliseTopicWeights<T extends WeightedTopic>(topics: T[]): T[] {
  if (!topics.length) return topics;
  const positive = topics
    .map((topic) => topic.weight)
    .filter((weight): weight is number => typeof weight === 'number' && Number.isFinite(weight) && weight > 0);
  if (!positive.length) {
    return topics.map((topic) => ({ ...topic, weight: 1 / topics.length }));
  }
  const total = positive.reduce((sum, weight) => sum + weight, 0);
  const average = total / positive.length;
  return topics.map((topic) => {
    const weight =
      typeof topic.weight === 'number' && Number.isFinite(topic.weight) && topic.weight > 0
        ? topic.weight
        : average;
    return { ...topic, weight: weight / total };
  });
}

/**
 * Merge a new paper's topics into the course's list. Both lists are normalised
 * to shares first, and the result stays a share of the whole: each paper gets
 * one equal vote, so the newest paper cannot drown out the earlier ones.
 */
export function mergeTopicLists<T extends WeightedTopic, U extends WeightedTopic>(
  existing: T[],
  next: U[],
  existingPapers = 1
): WeightedTopic[] {
  const papers = Math.max(1, Math.floor(existingPapers) || 1);
  const merged: WeightedTopic[] = normaliseTopicWeights(existing).map((topic) => ({
    ...topic,
    weight: ((topic.weight ?? 0) * papers) / (papers + 1),
  }));
  for (const topic of normaliseTopicWeights(next)) {
    const share = (topic.weight ?? 0) / (papers + 1);
    const match = merged.find((known) => sameTopic(known.name, topic.name));
    if (match) match.weight = (match.weight ?? 0) + share;
    else merged.push({ ...topic, weight: share });
  }
  return merged;
}
