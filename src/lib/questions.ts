import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import type { Level, Track } from "@/lib/catalog";
import { choicesAreDistinct, isUsableQuizPrompt } from "@/lib/promptFences";
import { ensureBankSeeded } from "@/lib/seedBank";
import { Question } from "@/models/Question";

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
  level: Level;
  track: string;
  subject: string;
  format?: string;
  pbq?: { slots: { label: string; options: string[]; correct: string }[] } | null;
};

export async function getQuestionsForQuiz(opts: {
  level: Level;
  track: Track;
  count: number;
  subject?: string;
  excludeIds?: string[];
}) {
  await ensureBankSeeded();
  await connectDB();

  const excludeObjectIds = (opts.excludeIds ?? []).map(
    (id) => new mongoose.Types.ObjectId(id),
  );

  const bank = shuffle(
    (
      await Question.find({
        track: opts.track,
        // The A+ cert bank is a single exam level; serve it at any
        // picked level and narrow by Core 1/Core 2 subject instead.
        ...(opts.track === "A+" ? {} : { level: opts.level }),
        ...(opts.subject ? { subject: opts.subject } : {}),
        source: "bank",
        ...(excludeObjectIds.length
          ? { _id: { $nin: excludeObjectIds } }
          : {}),
      }).lean()
    ).filter(
      (q) =>
        isUsableQuizPrompt(q.prompt ?? "") &&
        (q.format === "pbq" ? !!q.pbq?.slots?.length : choicesAreDistinct(q.choices ?? [])),
    ),
  ) as QuestionLean[];

  if (bank.length === 0) {
    return {
      ok: false as const,
      error:
        "No questions banked for this level and topic yet. Try another level or topic.",
    };
  }

  // Real A+ exams front-load a few PBQs; mirror that for A+ rounds.
  let ordered = bank;
  if (opts.track === "A+") {
    const pbqs = bank.filter((q) => q.format === "pbq");
    const mcqs = bank.filter((q) => q.format !== "pbq");
    const pbqCount = Math.min(pbqs.length, opts.count >= 10 ? 3 : opts.count >= 5 ? 2 : 1);
    ordered = [...pbqs.slice(0, pbqCount), ...mcqs, ...pbqs.slice(pbqCount)];
  }
  return {
    ok: true as const,
    questions: ordered.slice(0, Math.min(opts.count, ordered.length)),
  };
}
