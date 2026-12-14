import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import type { Level, Track } from "@/lib/catalog";
import { generateQuestions } from "@/lib/groq";
import { choicesAreDistinct, isUsableQuizPrompt, normalizePrompt } from "@/lib/promptFences";
import { Question, type StoredLevel } from "@/models/Question";
import { canUseAi, TOKENS_PER_QUESTION_ESTIMATE } from "@/models/TokenUsage";
import { APLUS_SEED_QUESTIONS } from "@/lib/aplusQuestions";

const APLUS_TRACK = "A+ cert exam";

// Seed the authored A+ practice bank into Mongo on first use (idempotent:
// matched by track+subject+prompt). A+ is a single exam level, so seeded
// questions are stored as Mid and served regardless of the level picked.
async function ensureAplusSeeded(subject: string) {
  const seeds = APLUS_SEED_QUESTIONS.filter((q) => q.subject === subject);
  if (seeds.length === 0) return;
  const existing = await Question.find({
    track: APLUS_TRACK,
    subject,
    prompt: { $in: seeds.map((q) => q.prompt) },
  })
    .select("prompt")
    .lean();
  const have = new Set(existing.map((q) => q.prompt));
  const missing = seeds.filter((q) => !have.has(q.prompt));
  if (missing.length === 0) return;
  await Question.insertMany(
    missing.map((q) => ({
      prompt: q.prompt,
      choices: [...q.choices],
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      level: "Mid",
      track: APLUS_TRACK,
      subject: q.subject,
      metadata: { model: "devdrill-aplus-seed", generatedAt: new Date(), tokenEstimate: 0 },
    })),
    { ordered: false },
  ).catch(() => undefined);
}

function expandLevels(level: Level): StoredLevel[] {
  if (level === "All") return ["Junior", "Mid", "Senior"];
  return [level];
}

function shuffle<T>(items: T[]) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

type QuestionLean = {
  _id: mongoose.Types.ObjectId;
  prompt: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
  level: StoredLevel;
  track: string;
  subject: string;
};

export async function getQuestionsForQuiz(opts: {
  level: Level;
  track: Track;
  subject: string;
  count: number;
  excludeIds?: string[];
}) {
  await connectDB();
  const levels = expandLevels(opts.level);
  const usedIds = new Set(opts.excludeIds ?? []);
  const need = opts.count;
  const selected: QuestionLean[] = [];

  const isAplus = opts.track === APLUS_TRACK;
  if (isAplus) await ensureAplusSeeded(opts.subject);

  async function loadBank() {
    return shuffle(
      (
        await Question.find({
          track: opts.track,
          subject: opts.subject,
          // A+ seeded bank is one exam level; serve it at any picked level.
          ...(isAplus ? {} : { level: { $in: levels } }),
          ...(usedIds.size
            ? {
                _id: {
                  $nin: [...usedIds].map((id) => new mongoose.Types.ObjectId(id)),
                },
              }
            : {}),
        }).lean()
      ).filter((q) => isUsableQuizPrompt(q.prompt ?? "") && choicesAreDistinct(q.choices ?? [])),
    ) as QuestionLean[];
  }

  async function saveOrReuse(
    q: {
      prompt: string;
      choices: string[];
      correctIndex: number;
      explanation: string;
    },
    lvl: StoredLevel,
    tokenEstimate: number,
  ): Promise<QuestionLean | null> {
    const prompt = normalizePrompt(q.prompt);
    if (!isUsableQuizPrompt(prompt)) return null;
    const existing = await Question.findOne({
      track: opts.track,
      subject: opts.subject,
      level: lvl,
      prompt,
    }).lean();

    if (existing) {
      const id = existing._id.toString();
      if (usedIds.has(id)) return null;
      usedIds.add(id);
      return existing as QuestionLean;
    }

    const docs = await Question.insertMany([
      {
        ...q,
        prompt,
        level: lvl,
        track: opts.track,
        subject: opts.subject,
        metadata: {
          model: process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b",
          generatedAt: new Date(),
          tokenEstimate,
        },
      },
    ]);
    const created = docs[0].toObject() as QuestionLean;
    usedIds.add(created._id.toString());
    return created;
  }

  async function generateFresh(count: number): Promise<QuestionLean[]> {
    if (count <= 0) return [];
    if (!(await canUseAi(count * TOKENS_PER_QUESTION_ESTIMATE))) return [];

    const lvl = levels.includes("Mid") ? "Mid" : levels[0];
    const batch = await generateQuestions({
      level: lvl,
      track: opts.track,
      subject: opts.subject,
      count,
    });
    if (!batch) return [];

    const tokenEstimate = Math.round(
      batch.tokensUsed / Math.max(1, batch.questions.length),
    );
    const created: QuestionLean[] = [];

    for (const q of batch.questions) {
      if (created.length >= count) break;
      const doc = await saveOrReuse(
        { ...q, prompt: normalizePrompt(q.prompt) },
        lvl,
        tokenEstimate,
      );
      if (doc) created.push(doc);
    }

    return created.slice(0, count);
  }

  if (isAplus) {
    // Authored objective-aligned bank first; Groq only tops up when a
    // long/unlimited run exhausts the seeded questions for the subject.
    const bank = await loadBank();
    selected.push(...bank.slice(0, need));
    if (selected.length < need && (await canUseAi((need - selected.length) * TOKENS_PER_QUESTION_ESTIMATE))) {
      selected.push(...(await generateFresh(need - selected.length)));
    }
  } else {
    if (await canUseAi(need * TOKENS_PER_QUESTION_ESTIMATE)) {
      selected.push(...(await generateFresh(need)));
    }

    if (selected.length < need) {
      const bank = await loadBank();
      selected.push(...bank.slice(0, need - selected.length));
    }
  }

  if (selected.length === 0) {
    return {
      ok: false as const,
      error:
        "No questions available for this topic yet, and daily AI tokens are exhausted. Try again after tokens reset, or pick another subject.",
    };
  }

  const picked = shuffle(selected).slice(0, Math.min(need, selected.length));
  return {
    ok: true as const,
    // A+: shuffle answer positions at serve time so the correct choice
    // is not predictable from the stored order.
    questions: isAplus
      ? picked.map((q) => {
          const order = shuffle(q.choices.map((_, i) => i));
          return {
            ...q,
            choices: order.map((i) => q.choices[i]),
            correctIndex: order.indexOf(q.correctIndex),
          };
        })
      : picked,
  };
}
