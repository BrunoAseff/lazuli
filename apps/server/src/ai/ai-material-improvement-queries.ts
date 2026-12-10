import {
  aiMaterialImprovementDraftSchema,
  flashcardContentSchema,
  quizOptionInputSchema,
  quizQuestionContentSchema,
  type ApplyAiMaterialImprovementInput,
  type CreateAiMaterialImprovementInput,
} from "@lazuli/shared";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";

import type { Database } from "../database/client.ts";
import {
  aiGeneration,
  flashcard,
  flashcardCollection,
  quizCollection,
  quizOption,
  quizQuestion,
} from "../database/schema/index.ts";
import { summarizeRichContent } from "../documents/rich-content-summary.ts";
import { listReferences } from "../references/reference-queries.ts";
import { createPersistedQuizOptions } from "./ai-persistence.ts";

const targetType = (kind: CreateAiMaterialImprovementInput["kind"]) =>
  kind === "flashcard" ? "flashcard" : "quizQuestion";

export const prepareAiMaterialImprovement = async (
  db: Database,
  userId: string,
  input: CreateAiMaterialImprovementInput,
) => {
  if (input.kind === "flashcard") {
    const [card] = await db
      .select({
        answer: flashcard.answer,
        answerText: flashcard.answerText,
        question: flashcard.question,
        questionText: flashcard.questionText,
        updatedAt: flashcard.updatedAt,
      })
      .from(flashcard)
      .innerJoin(flashcardCollection, eq(flashcardCollection.id, flashcard.collectionId))
      .where(
        and(
          eq(flashcard.id, input.materialId),
          eq(flashcard.collectionId, input.collectionId),
          eq(flashcardCollection.userId, userId),
        ),
      )
      .limit(1);
    if (!card) return { kind: "not-found" as const };
    const references = await listReferences(db, userId, {
      page: 1,
      pageSize: 20,
      targetId: input.materialId,
      targetType: targetType(input.kind),
    });
    return { kind: "ok" as const, material: card, references: references.items };
  }

  const [question] = await db
    .select({
      content: quizQuestion.content,
      contentText: quizQuestion.contentText,
      updatedAt: quizQuestion.updatedAt,
    })
    .from(quizQuestion)
    .innerJoin(quizCollection, eq(quizCollection.id, quizQuestion.collectionId))
    .where(
      and(
        eq(quizQuestion.id, input.materialId),
        eq(quizQuestion.collectionId, input.collectionId),
        eq(quizCollection.userId, userId),
      ),
    )
    .limit(1);
  if (!question) return { kind: "not-found" as const };
  const [options, references] = await Promise.all([
    db
      .select({ id: quizOption.id, isCorrect: quizOption.isCorrect, text: quizOption.text })
      .from(quizOption)
      .where(eq(quizOption.questionId, input.materialId))
      .orderBy(quizOption.position, quizOption.id),
    listReferences(db, userId, {
      page: 1,
      pageSize: 20,
      targetId: input.materialId,
      targetType: targetType(input.kind),
    }),
  ]);
  return {
    kind: "ok" as const,
    material: { ...question, options },
    references: references.items,
  };
};

export const applyAiMaterialImprovement = async (
  db: Database,
  userId: string,
  operationId: string,
  input: ApplyAiMaterialImprovementInput,
) =>
  db.transaction(async (tx) => {
    const [requested] = await tx
      .select()
      .from(aiGeneration)
      .where(and(eq(aiGeneration.id, operationId), eq(aiGeneration.userId, userId)))
      .limit(1);
    if (!requested) return { kind: "not-found" as const };
    const rootId = requested.regenerationOfId ?? requested.id;
    const chain = await tx
      .select()
      .from(aiGeneration)
      .where(
        and(
          eq(aiGeneration.userId, userId),
          or(eq(aiGeneration.id, rootId), eq(aiGeneration.regenerationOfId, rootId)),
        ),
      )
      .for("update");
    const operation = chain.find(({ id }) => id === operationId);
    if (!operation || operation.type !== "material_improvement" || operation.status !== "succeeded")
      return { kind: "not-found" as const };
    if (chain.some(({ approvedItems }) => approvedItems > 0))
      return { kind: "already-approved" as const };
    if (operation.expiresAt && operation.expiresAt <= new Date())
      return { kind: "expired" as const };
    const draft = aiMaterialImprovementDraftSchema.parse({
      ...(operation.result as object),
      approved: false,
      consumedCredits: operation.consumedCredits,
    });
    if (draft.kind !== input.kind) return { kind: "invalid" as const };

    // The material as it is now, still the person's and unchanged since the improvement was asked
    // for: applying over a newer edit (another tab, a later save) would silently discard it. Its
    // content is compared, not updatedAt, which a practice review also moves.
    const ownedCollections =
      draft.kind === "flashcard"
        ? tx
            .select({ id: flashcardCollection.id })
            .from(flashcardCollection)
            .where(eq(flashcardCollection.userId, userId))
        : tx
            .select({ id: quizCollection.id })
            .from(quizCollection)
            .where(eq(quizCollection.userId, userId));
    const same = (
      schema: { safeParse: (value: unknown) => { data?: unknown } },
      a: unknown,
      b: unknown,
    ) => {
      const left = schema.safeParse(a).data;
      return left !== undefined && isDeepStrictEqual(left, schema.safeParse(b).data);
    };
    if (draft.kind === "flashcard") {
      const [current] = await tx
        .select({ answer: flashcard.answer, question: flashcard.question })
        .from(flashcard)
        .where(
          and(
            eq(flashcard.id, draft.materialId),
            eq(flashcard.collectionId, draft.collectionId),
            inArray(flashcard.collectionId, ownedCollections),
          ),
        )
        .for("update");
      if (!current) return { kind: "not-found" as const };
      if (
        !same(flashcardContentSchema, current.question, draft.current.question) ||
        !same(flashcardContentSchema, current.answer, draft.current.answer)
      )
        return { kind: "changed" as const };
    } else {
      const [current] = await tx
        .select({ content: quizQuestion.content })
        .from(quizQuestion)
        .where(
          and(
            eq(quizQuestion.id, draft.materialId),
            eq(quizQuestion.collectionId, draft.collectionId),
            inArray(quizQuestion.collectionId, ownedCollections),
          ),
        )
        .for("update");
      if (!current) return { kind: "not-found" as const };
      const options = await tx
        .select({ id: quizOption.id, isCorrect: quizOption.isCorrect, text: quizOption.text })
        .from(quizOption)
        .where(eq(quizOption.questionId, draft.materialId))
        .orderBy(asc(quizOption.position), asc(quizOption.id));
      if (
        !same(quizQuestionContentSchema, current.content, draft.current.content) ||
        !same(quizOptionInputSchema.array(), options, draft.current.options)
      )
        return { kind: "changed" as const };
    }

    const updatedAt = new Date();
    if (input.kind === "flashcard" && draft.kind === "flashcard") {
      const question = summarizeRichContent(input.question);
      const answer = summarizeRichContent(input.answer);
      if (question.assetIds.length || answer.assetIds.length)
        return { kind: "invalid-assets" as const };
      const [updated] = await tx
        .update(flashcard)
        .set({
          question: input.question,
          answer: input.answer,
          questionText: question.text,
          answerText: answer.text,
          updatedAt,
        })
        .where(
          and(eq(flashcard.id, draft.materialId), eq(flashcard.collectionId, draft.collectionId)),
        )
        .returning({ id: flashcard.id });
      if (!updated) return { kind: "not-found" as const };
    } else if (input.kind === "quizQuestion" && draft.kind === "quizQuestion") {
      const content = summarizeRichContent(input.content);
      if (content.assetIds.length) return { kind: "invalid-assets" as const };
      const [updated] = await tx
        .update(quizQuestion)
        .set({ content: input.content, contentText: content.text, updatedAt })
        .where(
          and(
            eq(quizQuestion.id, draft.materialId),
            eq(quizQuestion.collectionId, draft.collectionId),
          ),
        )
        .returning({ id: quizQuestion.id });
      if (!updated) return { kind: "not-found" as const };
      await tx.delete(quizOption).where(eq(quizOption.questionId, draft.materialId));
      await tx
        .insert(quizOption)
        .values(createPersistedQuizOptions(draft.materialId, input.options, updatedAt));
    } else return { kind: "invalid" as const };

    await tx
      .update(aiGeneration)
      .set({ approvedItems: 1 })
      .where(eq(aiGeneration.id, operation.id));
    return {
      kind: "ok" as const,
      materialId: draft.materialId,
      updatedAt: updatedAt.toISOString(),
    };
  });
