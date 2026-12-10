import { and, count, desc, eq, gte, gt, not, or, sql } from "drizzle-orm";

import {
  AI_FREE_REGENERATIONS,
  calculateAiCreditSettlement,
} from "../ai-credits/ai-credit-config.ts";
import {
  appendAiCreditLedgerEntry,
  lockAiCreditAccount,
  updateAiCreditAccount,
} from "../ai-credits/ai-credit-transactions.ts";
import { reserveCreditBuckets, settleCreditBuckets } from "../ai-credits/ai-credit-buckets.ts";
import { ensureBasicMonthlyCreditsInTransaction } from "../commercial/commercial-credits.ts";
import type { Database } from "../database/client.ts";
import { aiCreditAccount, aiGeneration } from "../database/schema/index.ts";
import {
  AI_MAX_CONCURRENT_GENERATIONS_PER_USER,
  AI_MAX_GENERATIONS_PER_WINDOW,
  AI_INVALID_OUTPUT_WINDOW_MS,
  AI_MAX_INVALID_OUTPUTS_PER_HOUR,
  AI_RATE_LIMIT_WINDOW_MS,
} from "./ai-model-config.ts";
import type { AiErrorCode } from "./ai-errors.ts";
import type { AiTokenUsage } from "./ai-provider.ts";

export type AiGenerationRecord = typeof aiGeneration.$inferSelect;

export type BeginAiGenerationInput = Pick<
  typeof aiGeneration.$inferInsert,
  | "contextFingerprint"
  | "id"
  | "idempotencyKey"
  | "origin"
  | "promptVersion"
  | "provider"
  | "requestedItems"
  | "requestedModel"
  | "sourceIds"
  | "type"
  | "userId"
> & {
  estimatedCredits: number;
  initialResult?: unknown;
  regenerationOfId: string | null;
  /** A follow-up batch of this unapproved collection draft ("Gerar mais"). */
  continuationOfId?: string | null;
};

export type CompleteAiGenerationInput = {
  attempts: number;
  effectiveModel: string;
  estimatedCostMicroUsd: number;
  expiresAt: Date;
  latencyMs: number;
  operationId: string;
  providerRequestId: string | null;
  result: unknown;
  usage: AiTokenUsage;
  userId: string;
  validItems: number;
};

export interface AiGenerationStore {
  begin(
    input: BeginAiGenerationInput,
  ): Promise<
    | { kind: "created"; operation: AiGenerationRecord; regenerationCount: number }
    | { kind: "existing"; operation: AiGenerationRecord }
    | { kind: "concurrency-limited" }
    | { kind: "insufficient-credits" }
    | { kind: "rate-limited" }
    | { kind: "failure-limited" }
    | { kind: "regeneration-active" }
    | { kind: "regeneration-limit" }
    | { kind: "regeneration-mismatch" }
  >;
  complete(input: CompleteAiGenerationInput): Promise<void>;
  discardCollection(userId: string, operationId: string): Promise<boolean>;
  discardMaterialImprovement(userId: string, operationId: string): Promise<boolean>;
  fail(input: {
    attempts: number;
    code: AiErrorCode;
    latencyMs: number;
    operationId: string;
    userId: string;
  }): Promise<void>;
  get(userId: string, operationId: string): Promise<AiGenerationRecord | null>;
  findLatestCollection(userId: string, collectionId: string): Promise<AiGenerationRecord | null>;
}

const collectionGenerationPredicate = (collectionId: string) => sql`(
  ${aiGeneration.result} ->> 'collectionId' = ${collectionId}
  or ${aiGeneration.result} -> 'job' ->> 'collectionId' = ${collectionId}
)`;

/** A follow-up batch never counts as the collection's draft: the draft it continues does. */
const isContinuation = sql`coalesce(
  ${aiGeneration.result} ->> 'continuesOperationId',
  ${aiGeneration.result} -> 'job' ->> 'continuesOperationId'
) is not null`;

const getCollectionId = (result: unknown) => {
  if (!result || typeof result !== "object" || !("job" in result)) return null;
  const job = (result as { job?: unknown }).job;
  if (!job || typeof job !== "object" || !("collectionId" in job)) return null;
  const collectionId = (job as { collectionId?: unknown }).collectionId;
  return typeof collectionId === "string" ? collectionId : null;
};

const discardSucceededDraft = async (
  database: Database,
  userId: string,
  operationId: string,
  type: "collection_generation" | "material_improvement",
) => {
  const discarded = await database
    .update(aiGeneration)
    .set({ expiresAt: new Date() })
    .where(
      and(
        eq(aiGeneration.id, operationId),
        eq(aiGeneration.userId, userId),
        eq(aiGeneration.type, type),
        eq(aiGeneration.status, "succeeded"),
        eq(aiGeneration.approvedItems, 0),
      ),
    )
    .returning({ id: aiGeneration.id });
  return discarded.length > 0;
};

export const createAiGenerationStore = (database: Database): AiGenerationStore => ({
  discardCollection: (userId, operationId) =>
    discardSucceededDraft(database, userId, operationId, "collection_generation"),

  discardMaterialImprovement: (userId, operationId) =>
    discardSucceededDraft(database, userId, operationId, "material_improvement"),

  async findLatestCollection(userId, collectionId) {
    const now = new Date();
    const [operation] = await database
      .select()
      .from(aiGeneration)
      .where(
        and(
          eq(aiGeneration.userId, userId),
          eq(aiGeneration.type, "collection_generation"),
          eq(aiGeneration.approvedItems, 0),
          collectionGenerationPredicate(collectionId),
          not(isContinuation),
          or(eq(aiGeneration.status, "running"), gt(aiGeneration.expiresAt, now)),
        ),
      )
      .orderBy(desc(aiGeneration.createdAt))
      .limit(1);
    return operation ?? null;
  },

  async get(userId, operationId) {
    const [operation] = await database
      .select()
      .from(aiGeneration)
      .where(and(eq(aiGeneration.id, operationId), eq(aiGeneration.userId, userId)))
      .limit(1);
    return operation ?? null;
  },

  async begin(input) {
    return database.transaction(async (tx) => {
      // Serializes admission and balance changes for one account across server replicas.
      await lockAiCreditAccount(tx, input.userId);
      await ensureBasicMonthlyCreditsInTransaction(tx, input.userId);
      const [account] = await tx
        .select()
        .from(aiCreditAccount)
        .where(eq(aiCreditAccount.userId, input.userId))
        .limit(1);
      if (!account) throw new Error("AI credit account was not found after monthly allocation");
      const [existing] = await tx
        .select()
        .from(aiGeneration)
        .where(
          and(
            eq(aiGeneration.userId, input.userId),
            eq(aiGeneration.idempotencyKey, input.idempotencyKey),
          ),
        )
        .orderBy(desc(aiGeneration.createdAt))
        .limit(1);
      if (existing) return { kind: "existing" as const, operation: existing };

      const collectionId =
        input.type === "collection_generation" ? getCollectionId(input.initialResult) : null;
      if (collectionId) {
        const now = new Date();
        const [activeCollectionGeneration] = await tx
          .select()
          .from(aiGeneration)
          .where(
            and(
              eq(aiGeneration.userId, input.userId),
              eq(aiGeneration.type, "collection_generation"),
              eq(aiGeneration.approvedItems, 0),
              collectionGenerationPredicate(collectionId),
              not(isContinuation),
              or(eq(aiGeneration.status, "running"), gt(aiGeneration.expiresAt, now)),
            ),
          )
          .orderBy(desc(aiGeneration.createdAt))
          .limit(1);
        // "Gerar mais" adds a batch to the draft under review instead of replacing it: allowed
        // only when the collection's open draft is the one being continued.
        const continuesOpenDraft =
          Boolean(input.continuationOfId) &&
          activeCollectionGeneration?.id === input.continuationOfId &&
          activeCollectionGeneration.status === "succeeded";
        if (activeCollectionGeneration && !continuesOpenDraft)
          return { kind: "existing" as const, operation: activeCollectionGeneration };
      }

      let regenerationOfId: string | null = null;
      let regenerationCount = 0;
      if (input.regenerationOfId) {
        const [requestedParent] = await tx
          .select()
          .from(aiGeneration)
          .where(
            and(eq(aiGeneration.id, input.regenerationOfId), eq(aiGeneration.userId, input.userId)),
          )
          .limit(1);
        if (!requestedParent) return { kind: "regeneration-mismatch" as const };
        regenerationOfId = requestedParent.regenerationOfId ?? requestedParent.id;
        const [root] = await tx
          .select()
          .from(aiGeneration)
          .where(
            and(
              eq(aiGeneration.id, regenerationOfId),
              eq(aiGeneration.userId, input.userId),
              eq(aiGeneration.status, "succeeded"),
            ),
          )
          .limit(1);
        if (
          !root ||
          root.consumedCredits <= 0 ||
          root.contextFingerprint !== input.contextFingerprint ||
          root.type !== input.type ||
          root.requestedItems !== input.requestedItems
        )
          return { kind: "regeneration-mismatch" as const };

        const [activeRegeneration] = await tx
          .select({ value: count() })
          .from(aiGeneration)
          .where(
            and(
              eq(aiGeneration.regenerationOfId, regenerationOfId),
              eq(aiGeneration.status, "running"),
            ),
          );
        if ((activeRegeneration?.value ?? 0) > 0) return { kind: "regeneration-active" as const };
        const [successfulRegenerations] = await tx
          .select({ value: count() })
          .from(aiGeneration)
          .where(
            and(
              eq(aiGeneration.regenerationOfId, regenerationOfId),
              eq(aiGeneration.status, "succeeded"),
            ),
          );
        regenerationCount = successfulRegenerations?.value ?? 0;
        if (regenerationCount >= AI_FREE_REGENERATIONS)
          return { kind: "regeneration-limit" as const };
      }

      const [active] = await tx
        .select({ value: count() })
        .from(aiGeneration)
        .where(and(eq(aiGeneration.userId, input.userId), eq(aiGeneration.status, "running")));
      if ((active?.value ?? 0) >= AI_MAX_CONCURRENT_GENERATIONS_PER_USER)
        return { kind: "concurrency-limited" as const };

      const windowStart = new Date(Date.now() - AI_RATE_LIMIT_WINDOW_MS);
      const [recent] = await tx
        .select({ value: count() })
        .from(aiGeneration)
        .where(
          and(eq(aiGeneration.userId, input.userId), gte(aiGeneration.createdAt, windowStart)),
        );
      if ((recent?.value ?? 0) >= AI_MAX_GENERATIONS_PER_WINDOW)
        return { kind: "rate-limited" as const };
      const [invalidRecently] = await tx
        .select({ value: count() })
        .from(aiGeneration)
        .where(
          and(
            eq(aiGeneration.userId, input.userId),
            eq(aiGeneration.status, "failed"),
            eq(aiGeneration.errorCode, "AI_INVALID_OUTPUT"),
            gte(aiGeneration.createdAt, new Date(Date.now() - AI_INVALID_OUTPUT_WINDOW_MS)),
          ),
        );
      if ((invalidRecently?.value ?? 0) >= AI_MAX_INVALID_OUTPUTS_PER_HOUR)
        return { kind: "failure-limited" as const };

      const reservedCredits = regenerationOfId ? 0 : input.estimatedCredits;
      if (account.availableBalance < reservedCredits)
        return { kind: "insufficient-credits" as const };

      const { initialResult, ...generationInput } = input;
      const [operation] = await tx
        .insert(aiGeneration)
        .values({
          ...generationInput,
          result: initialResult,
          regenerationOfId,
          reservedCredits,
        })
        .returning();
      if (!operation) throw new Error("AI generation operation was not created");
      if (reservedCredits > 0) {
        await reserveCreditBuckets(tx, {
          amount: reservedCredits,
          generationId: operation.id,
          userId: input.userId,
        });
        const entry = await appendAiCreditLedgerEntry(tx, {
          actorId: input.userId,
          actorType: "user",
          amount: reservedCredits,
          generationId: operation.id,
          idempotencyKey: `generation:${operation.id}:reserve`,
          reason: "Reserva para geração de materiais",
          type: "reserve",
          userId: input.userId,
        });
        if (!entry) throw new Error("AI generation credit reservation was not recorded");
        await updateAiCreditAccount(tx, {
          availableDelta: -reservedCredits,
          reservedDelta: reservedCredits,
          userId: input.userId,
        });
      }
      return {
        kind: "created" as const,
        operation,
        regenerationCount: regenerationOfId ? regenerationCount + 1 : 0,
      };
    });
  },

  async complete(input) {
    await database.transaction(async (tx) => {
      await lockAiCreditAccount(tx, input.userId);
      const [operation] = await tx
        .select()
        .from(aiGeneration)
        .where(
          and(
            eq(aiGeneration.id, input.operationId),
            eq(aiGeneration.userId, input.userId),
            eq(aiGeneration.status, "running"),
          ),
        )
        .for("update");
      if (!operation) return;
      const settlement = operation.regenerationOfId
        ? { consumed: 0, released: 0 }
        : calculateAiCreditSettlement(operation.reservedCredits, input.validItems);
      const consumedCredits = settlement.consumed;
      const releasedCredits = settlement.released;
      if (consumedCredits > 0)
        await appendAiCreditLedgerEntry(tx, {
          actorId: "ai-generation",
          actorType: "system",
          amount: consumedCredits,
          generationId: operation.id,
          idempotencyKey: `generation:${operation.id}:consume`,
          reason: "Materiais válidos gerados",
          type: "consume",
          userId: input.userId,
        });
      if (releasedCredits > 0)
        await appendAiCreditLedgerEntry(tx, {
          actorId: "ai-generation",
          actorType: "system",
          amount: releasedCredits,
          generationId: operation.id,
          idempotencyKey: `generation:${operation.id}:release`,
          reason: "Excedente da reserva de geração",
          type: "release",
          userId: input.userId,
        });
      const restoredCredits =
        operation.reservedCredits > 0
          ? await settleCreditBuckets(tx, {
              generationId: operation.id,
              released: releasedCredits,
              userId: input.userId,
            })
          : 0;
      if (operation.reservedCredits > 0)
        await updateAiCreditAccount(tx, {
          availableDelta: restoredCredits,
          reservedDelta: -operation.reservedCredits,
          userId: input.userId,
        });
      await tx
        .update(aiGeneration)
        .set({
          attempts: input.attempts,
          cachedInputTokens: input.usage.cachedInputTokens,
          effectiveModel: input.effectiveModel,
          estimatedCostMicroUsd: input.estimatedCostMicroUsd,
          expiresAt: input.expiresAt,
          finishedAt: new Date(),
          inputTokens: input.usage.inputTokens,
          latencyMs: input.latencyMs,
          outputTokens: input.usage.outputTokens,
          providerRequestId: input.providerRequestId,
          result: input.result,
          leaseOwner: null,
          leasedUntil: null,
          consumedCredits,
          reservedCredits: 0,
          status: "succeeded",
          totalTokens: input.usage.totalTokens,
          validItems: input.validItems,
        })
        .where(eq(aiGeneration.id, operation.id));
    });
  },

  async fail(input) {
    await database.transaction(async (tx) => {
      await lockAiCreditAccount(tx, input.userId);
      const [operation] = await tx
        .select()
        .from(aiGeneration)
        .where(
          and(
            eq(aiGeneration.id, input.operationId),
            eq(aiGeneration.userId, input.userId),
            eq(aiGeneration.status, "running"),
          ),
        )
        .for("update");
      if (!operation) return;
      if (operation.reservedCredits > 0) {
        const restoredCredits = await settleCreditBuckets(tx, {
          generationId: operation.id,
          released: operation.reservedCredits,
          userId: input.userId,
        });
        await appendAiCreditLedgerEntry(tx, {
          actorId: "ai-generation",
          actorType: "system",
          amount: operation.reservedCredits,
          generationId: operation.id,
          idempotencyKey: `generation:${operation.id}:failure-release`,
          reason: "Geração não concluída",
          type: "release",
          userId: input.userId,
        });
        await updateAiCreditAccount(tx, {
          availableDelta: restoredCredits,
          reservedDelta: -operation.reservedCredits,
          userId: input.userId,
        });
      }
      await tx
        .update(aiGeneration)
        .set({
          attempts: input.attempts,
          errorCode: input.code,
          finishedAt: new Date(),
          latencyMs: input.latencyMs,
          leaseOwner: null,
          leasedUntil: null,
          reservedCredits: 0,
          status: "failed",
        })
        .where(eq(aiGeneration.id, operation.id));
    });
  },
});
