import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rawBody from "fastify-raw-body";
import Fastify, { LogController } from "fastify";

import { createAiCreditReconciler } from "./ai-credits/ai-credit-reconciler.ts";
import { createAccountDeletionLifecycle } from "./account-settings/account-deletion.ts";
import { createAccountExportWorker } from "./account-settings/account-export-worker.ts";
import { createAccountSettingsRoutes } from "./account-settings/account-settings-routes.ts";
import { createAnalyticsRoutes } from "./analytics/analytics-routes.ts";
import { createAnalyticsService } from "./analytics/analytics-service.ts";
import { createAiCreditRoutes } from "./ai-credits/ai-credit-routes.ts";
import { createAiCreditService } from "./ai-credits/ai-credit-service.ts";
import { createAiGenerationRoutes } from "./ai/ai-generation-routes.ts";
import { createAiCollectionWorker } from "./ai/ai-collection-worker.ts";
import { createAiGenerationService } from "./ai/ai-generation-service.ts";
import { createAiGenerationStore } from "./ai/ai-generation-store.ts";
import { createDevelopmentAiProvider } from "./ai/development-ai-provider.ts";
import { createOpenAiProvider } from "./ai/openai-provider.ts";
import type { ServerEnv } from "./config.ts";
import { createAuth } from "./auth/auth.ts";
import { createCommercialRoutes } from "./commercial/commercial-routes.ts";
import { createCommercialMaintenanceService } from "./commercial/commercial-maintenance-service.ts";
import { createCommercialMaintenanceWorker } from "./commercial/commercial-maintenance-worker.ts";
import { createStripeBillingService } from "./commercial/stripe-billing-service.ts";
import { createDatabase } from "./database/client.ts";
import { createDashboardRoutes } from "./dashboard/dashboard-routes.ts";
import { createStoneRoutes } from "./stone/stone-routes.ts";
import { createStudyMetricsRoutes } from "./study-metrics/study-metrics-routes.ts";
import { createDocumentRoutes } from "./documents/document-routes.ts";
import { createDocumentAssetRoutes } from "./documents/document-asset-routes.ts";
import { createDocumentImportRoutes } from "./document-imports/document-import-routes.ts";
import { createDocumentImportWorker } from "./document-imports/document-import-worker.ts";
import { createFlashcardCollectionRoutes } from "./flashcards/flashcard-collection-routes.ts";
import { createFlashcardRoutes } from "./flashcards/flashcard-routes.ts";
import { createFlashcardPracticeRoutes } from "./flashcards/flashcard-practice-routes.ts";
import { createLogger, logRequest } from "./logger.ts";
import { createMcpOauthRoutes } from "./mcp/mcp-oauth-routes.ts";
import { createMcpRoutes } from "./mcp/mcp-routes.ts";
import { createMcpTokenRoutes } from "./mcp/mcp-token-routes.ts";
import { createProjectRoutes } from "./projects/project-routes.ts";
import { createProjectCoverRoutes } from "./projects/project-cover-routes.ts";
import { createQuizCollectionRoutes } from "./quizzes/quiz-collection-routes.ts";
import { createQuizRoutes } from "./quizzes/quiz-routes.ts";
import { createReferenceRoutes } from "./references/reference-routes.ts";
import { createAuthRoutes } from "./routes/auth-routes.ts";
import { healthRoutes } from "./routes/health.ts";
import { createFavoriteRoutes } from "./favorites/favorite-routes.ts";
import { createGlobalSearchRoutes } from "./search/global-search-routes.ts";
import { createLifecycleEmailWorker } from "./email/email-worker.ts";
import { createObjectStorage } from "./storage/object-storage.ts";
import { createLegalAccessGuard } from "./legal/legal-access.ts";
import { createLegalRoutes } from "./legal/legal-routes.ts";
import { getLegalStatus } from "./legal/legal-service.ts";

/** Postgres unique_violation (23505), directly or as the cause of a drizzle query error. */
export const isUniqueViolation = (error: unknown) => {
  for (let current = error, depth = 0; current && depth < 4; depth += 1) {
    if (typeof current === "object" && (current as { code?: unknown }).code === "23505")
      return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
};

export const buildApp = (env: ServerEnv) => {
  const app = Fastify({
    // Requests are logged by route pattern (see logRequest), never by URL.
    logController: new LogController({ disableRequestLogging: true }),
    loggerInstance: createLogger(env),
  });
  app.addHook("onResponse", logRequest);
  // Every response: never sniffed into another type, no referrer leaked from the API, and private
  // JSON (projects, documents, account data) never kept by a shared or browser cache unless a
  // route chose its own caching (asset content, which is private and immutable).
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    if (!reply.hasHeader("Cache-Control")) reply.header("Cache-Control", "no-store");
    return payload;
  });
  const database = createDatabase(env.DATABASE_URL);
  const analytics = createAnalyticsService(env, database.db, app.log);
  const storage = createObjectStorage(env);
  const stripeBilling = createStripeBillingService(env, database.db, analytics);
  const accountDeletion = createAccountDeletionLifecycle({
    database: database.db,
    logger: app.log,
    storage,
    stripe: stripeBilling,
  });
  const auth = createAuth(env, database.db, app.log, accountDeletion);
  const accountExportWorker = createAccountExportWorker(database.db, storage, env, app.log);
  const lifecycleEmailWorker = createLifecycleEmailWorker(database.db, storage, env, app.log);
  const importWorker = createDocumentImportWorker(
    database.db,
    storage,
    app.log,
    env.COMMERCIAL_LIMITS_ENFORCED,
    analytics,
  );
  const aiCreditService = createAiCreditService(database.db);
  const aiCreditReconciler = createAiCreditReconciler(aiCreditService, app.log);
  const aiGenerationService = createAiGenerationService({
    analytics,
    logger: app.log,
    provider: env.AI_REAL_CALLS_ENABLED ? createOpenAiProvider(env) : createDevelopmentAiProvider(),
    store: createAiGenerationStore(database.db),
  });
  const aiCollectionWorker = createAiCollectionWorker(database.db, aiGenerationService, app.log);
  const commercialMaintenanceWorker = createCommercialMaintenanceWorker(
    createCommercialMaintenanceService(database.db, stripeBilling),
    app.log,
  );

  void app.register(cors, {
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    origin: env.WEBSITE_URL,
  });
  void app.register(multipart, { limits: { files: 1 } });
  void app.register(rawBody, { encoding: false, global: false, runFirst: true });

  app.setErrorHandler((error, request, reply) => {
    // Ids are chosen by the client (for idempotent retries): one that already belongs to another
    // row is a conflict to report, not a server failure, and says nothing about that row.
    if (isUniqueViolation(error))
      return reply.status(409).send({
        code: "CONFLICT",
        message: "Este item já existe. Atualize a página e tente novamente.",
      });
    request.log.error({ err: error }, "unhandled request error");
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    const clientError = statusCode >= 400 && statusCode < 500;
    return reply.status(clientError ? statusCode : 500).send({
      code: clientError ? "REQUEST_ERROR" : "INTERNAL_ERROR",
      message: clientError
        ? "Não foi possível processar esta solicitação."
        : "Não foi possível concluir esta operação.",
    });
  });

  app.addHook(
    "preHandler",
    createLegalAccessGuard(auth, (userId) => getLegalStatus(database.db, userId)),
  );
  app.register(createLegalRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }));
  app.register(createAuthRoutes(auth, env));
  app.register(createFavoriteRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }));
  app.register(
    createProjectCoverRoutes({
      auth,
      database: database.db,
      storage,
      websiteUrl: env.WEBSITE_URL,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
    }),
  );
  app.register(
    createGlobalSearchRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }),
  );
  app.register(
    createAccountSettingsRoutes({
      auth,
      database: database.db,
      googleEnabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      rollbackAccountDeletion: (userId) => accountDeletion.rollback(userId),
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createMcpTokenRoutes({
      auth,
      database: database.db,
      serverUrl: env.BETTER_AUTH_URL,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createMcpRoutes({
      database: database.db,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
      serverUrl: env.BETTER_AUTH_URL,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createMcpOauthRoutes({
      auth,
      database: database.db,
      serverUrl: env.BETTER_AUTH_URL,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(createAnalyticsRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }));
  app.register(
    createCommercialRoutes({
      analytics,
      auth,
      database: database.db,
      stripe: stripeBilling,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(createDashboardRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }));
  app.register(createStoneRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }));
  app.register(createStudyMetricsRoutes({ auth, database: database.db }));
  app.register(createAiCreditRoutes({ auth, service: aiCreditService }));
  app.register(
    createAiGenerationRoutes({
      analytics,
      auth,
      database: database.db,
      service: aiGenerationService,
      storage,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createProjectRoutes({
      analytics,
      auth,
      database: database.db,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createDocumentRoutes({
      analytics,
      auth,
      database: database.db,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createFlashcardCollectionRoutes({
      auth,
      database: database.db,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createFlashcardRoutes({
      auth,
      database: database.db,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
      storage,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createFlashcardPracticeRoutes({
      analytics,
      auth,
      database: database.db,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createQuizCollectionRoutes({
      auth,
      database: database.db,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createQuizRoutes({
      analytics,
      auth,
      database: database.db,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
      storage,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(createReferenceRoutes({ auth, database: database.db, websiteUrl: env.WEBSITE_URL }));
  app.register(
    createDocumentAssetRoutes({
      auth,
      database: database.db,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
      storage,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(
    createDocumentImportRoutes({
      auth,
      database: database.db,
      enforceCommercialLimits: env.COMMERCIAL_LIMITS_ENFORCED,
      storage,
      websiteUrl: env.WEBSITE_URL,
    }),
  );
  app.register(healthRoutes);

  app.addHook("onClose", async () => {
    await lifecycleEmailWorker.stop();
    aiCreditReconciler.stop();
    commercialMaintenanceWorker.stop();
    aiCollectionWorker.stop();
    await accountExportWorker.stop();
    await importWorker.stop();
    await analytics.shutdown();
    storage.destroy();
    await database.client.end({ timeout: 1 });
  });

  if (env.NODE_ENV !== "test")
    app.addHook("onReady", async () => {
      await storage.ensureBucket();
      importWorker.start();
      accountExportWorker.start();
      lifecycleEmailWorker.start();
      aiCollectionWorker.start();
      aiCreditReconciler.start();
      commercialMaintenanceWorker.start();
    });

  return app;
};
