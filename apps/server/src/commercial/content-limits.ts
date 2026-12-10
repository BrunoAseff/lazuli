import {
  USER_DOCUMENT_TEXT_MAX_BYTES,
  USER_FLASHCARDS_MAX,
  USER_QUIZ_QUESTIONS_MAX,
} from "@lazuli/shared";
import { sql } from "drizzle-orm";

import type { QueryExecutor } from "../database/client.ts";

/*
 * Fair-use ceilings on what an account writes as text: document content, flashcards and quiz
 * questions. They sit apart from the plan's file storage (text is not billed) and only exist so a
 * free account cannot fill the database. Each check takes a per-person transaction lock first, so
 * concurrent saves cannot each see room and all go over.
 */

/**
 * The per-person content lock. A transaction that will also lock a document row takes this first:
 * a save takes it before writing its document, so locking a document first and this second could
 * wait on each other.
 */
export const lockContent = (tx: QueryExecutor, userId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`content-limit:${userId}`}))`);

/**
 * Whether a document may grow to `nextBytes`: the person's other documents plus this one stay
 * within the ceiling. The onboarding example project, which is exempt from quotas, is not counted.
 */
export const documentTextFits = async (
  tx: QueryExecutor,
  userId: string,
  documentId: string,
  nextBytes: number,
) => {
  await lockContent(tx, userId);
  const [row] = await tx.execute<{ total: string | number }>(sql`
    select coalesce(sum(d.content_byte_size), 0) as total
    from document d
    join project_item i on i.id = d.id
    join project p on p.id = i.project_id
    where p.user_id = ${userId} and p.quota_exempt = false and d.id <> ${documentId}`);
  return Number(row?.total ?? 0) + nextBytes <= USER_DOCUMENT_TEXT_MAX_BYTES;
};

/**
 * Whether the person's documents may grow by `growthBytes` in all (an approval adding anchors to
 * several documents at once). Exempt projects are not counted, as above.
 */
export const documentGrowthFits = async (
  tx: QueryExecutor,
  userId: string,
  growthBytes: number,
) => {
  if (growthBytes <= 0) return true;
  await lockContent(tx, userId);
  const [row] = await tx.execute<{ total: string | number }>(sql`
    select coalesce(sum(d.content_byte_size), 0) as total
    from document d
    join project_item i on i.id = d.id
    join project p on p.id = i.project_id
    where p.user_id = ${userId} and p.quota_exempt = false`);
  return Number(row?.total ?? 0) + growthBytes <= USER_DOCUMENT_TEXT_MAX_BYTES;
};

/** Whether `adding` more flashcards fit under the person's ceiling. */
export const flashcardsFit = async (tx: QueryExecutor, userId: string, adding: number) => {
  await lockContent(tx, userId);
  const [row] = await tx.execute<{ total: string | number }>(sql`
    select count(*) as total from flashcard f
    join flashcard_collection c on c.id = f.collection_id
    where c.user_id = ${userId}`);
  return Number(row?.total ?? 0) + adding <= USER_FLASHCARDS_MAX;
};

/** Whether `adding` more quiz questions fit under the person's ceiling. */
export const quizQuestionsFit = async (tx: QueryExecutor, userId: string, adding: number) => {
  await lockContent(tx, userId);
  const [row] = await tx.execute<{ total: string | number }>(sql`
    select count(*) as total from quiz_question q
    join quiz_collection c on c.id = q.collection_id
    where c.user_id = ${userId}`);
  return Number(row?.total ?? 0) + adding <= USER_QUIZ_QUESTIONS_MAX;
};

/** The body for a person at a ceiling, sent with 403: the request is fine, the account is full. */
export const contentLimitError = {
  documentText: {
    code: "DOCUMENT_TEXT_LIMIT_REACHED",
    message:
      "Sua conta atingiu o limite de texto em documentos. Exclua documentos que não usa mais.",
  },
  flashcards: {
    code: "FLASHCARD_LIMIT_REACHED",
    message: "Sua conta atingiu o limite de flashcards. Exclua cards que não usa mais.",
  },
  quizQuestions: {
    code: "QUIZ_QUESTION_LIMIT_REACHED",
    message: "Sua conta atingiu o limite de questões. Exclua questões que não usa mais.",
  },
} as const;
