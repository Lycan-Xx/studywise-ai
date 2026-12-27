/**
 * Student-facing question levels.
 *
 * The database keeps the stable values easy / medium / hard, but the app and
 * the AI prompts describe what each level actually feels like. A student
 * should never have to guess what "medium" means.
 */
export type QuestionDifficulty = "easy" | "medium" | "hard";

export interface DifficultyOption {
  value: QuestionDifficulty;
  label: string;
  description: string;
  /** Instructions given to the AI so the level means the same every time */
  prompt: string;
}

export const DIFFICULTY_OPTIONS: DifficultyOption[] = [
  {
    value: "easy",
    label: "Just the basics",
    description: "Simple questions, one idea at a time. Best when a topic is new or feels confusing.",
    prompt:
      "JUST THE BASICS (the student is building confidence). Every question must test ONE fact or idea at a time using clear, direct wording. Use straightforward recall or recognition (definitions, what something does, matching a term to its meaning). Do not combine concepts, use trick wording, or write subtly wrong distractors: one option should be clearly correct and the others clearly incorrect.",
  },
  {
    value: "medium",
    label: "Exam-style practice",
    description: "Typical exam questions that check you understand the idea and can use it.",
    prompt:
      "EXAM-STYLE PRACTICE (typical exam standard). Most questions should check understanding and simple application. Use one or two straightforward steps, familiar exam-style wording, and plausible but fair distractors. Avoid trick wording and avoid combining several unrelated topics in one question.",
  },
  {
    value: "hard",
    label: "Challenge me",
    description: "Trickier questions that combine ideas and stretch your thinking.",
    prompt:
      "CHALLENGE ME (a fair challenge). Questions may combine two ideas, apply a rule to a new example, or analyse a short scenario. Keep the wording clear and unambiguous. Do not use unfair tricks, obscure facts, or anything not supported by the provided material.",
  },
];

export function difficultyOption(value: QuestionDifficulty | string | null | undefined): DifficultyOption {
  return DIFFICULTY_OPTIONS.find((o) => o.value === value) ?? DIFFICULTY_OPTIONS[0];
}

export function difficultyGuidance(value: QuestionDifficulty): string {
  return difficultyOption(value).prompt;
}
