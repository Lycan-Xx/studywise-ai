# Past question papers: how they work and what is still wrong

## Behaviour now

| Course contains | What the paper does |
|---|---|
| Handouts and a paper | The paper adds **no modules**. It sets the exam's question types and section layout, and its topic weights decide how many exam questions each module gets. Topics no module covers are listed in course settings. |
| A paper only | Unchanged: AI-written notes per topic become the modules, and the paper sets the format. |

How it works: `PastPaper.readPaperPattern` reads the structure. `topicWeights.ts` asks the AI once which module covers which topic and saves the result on `courses.exam_pattern.mapping`. It is redone when the module list changes (rebuild, source added or removed). `examGeneration.ts` uses it to split the exam. Needs migration `20261221140000_past_paper_without_modules.sql`.

## Known issues

1. **Topic matching is approximate.** One AI call decides which module covers a topic, from the module title and its first 400 characters. A module that covers a topic deep in its text can be missed.
2. **Weights are approximate.** Each paper's topics are normalised to shares before papers are merged, so one paper can't drown out the others, but the shares are still the model's guess from that paper's wording, not a reliable distribution.
3. **Uncovered topics are only reported.** Nothing is generated for them. Exams simply have no questions on them.
4. **Floor of 10%.** A module no paper topic maps to still gets 10% of the average weight, so it is not dropped. This is a guess at what students want.
5. **Several papers merge approximately.** Topics are combined by similar names (word-stem matching), so "Naming complexes" and "Nomenclature" can still stay separate. Section layout comes from the newest paper only, so a continuation page can define it.
6. **Weights go stale until the next exam or rebuild** when handouts are added or removed. The mapping is recomputed at the next exam, and the "uncovered" list is hidden until then.
7. **Adding handouts to a paper-only course** keeps the AI-written notes modules. They are not removed, and the paper's topics map onto them as well as onto the new handouts.
8. **Removing the last handout** is refused while only a paper remains, so a course can't end up with no study material.
9. **Module tests** only use the paper's question types and phrasing. Topic weighting applies to the final exam only.
10. **Answer keys, marking schemes and marks** are not used. Marks per question are read but do not change grading.
11. **Past questions are not matched to handouts.** You can't see which handout answers a given past question.

## Problems that were already in the paper-only flow

- If reading the paper or writing the notes fails, the whole paper becomes one "Full Content" module and no exam pattern is saved.
- Test answers and "view source" quote the AI-written notes, not lecturer material.
- Exams over about 30 questions used to be one AI call and likely failed on the output limit. They are now batched.
