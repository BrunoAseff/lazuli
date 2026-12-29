import {
  FLASHCARD_IMPORT_TEXT_MAX_LENGTH,
  PROJECT_COVER_KEYS,
  QUIZ_IMPORT_TEXT_MAX_LENGTH,
  QUIZ_MAX_OPTIONS,
  QUIZ_MIN_OPTIONS,
  QUIZ_OPTION_MAX_LENGTH,
  STUDY_GOAL_MAX,
  STUDY_GOAL_MIN,
  flashcardListQuerySchema,
  normalizeTimeZone,
  quizImportRowSchema,
  quizQuestionListQuerySchema,
} from "@lazuli/shared";
import { z } from "zod";

import type { Database } from "../database/client.ts";
import { plainTextContent, richContentToPlainText } from "../documents/plain-text-content.ts";
import {
  createFlashcardCollection,
  deleteFlashcardCollection,
  getFlashcardCollection,
  listFlashcardCollections,
  updateFlashcardCollection,
} from "../flashcards/flashcard-collection-queries.ts";
import {
  batchFlashcards,
  getFlashcard,
  importFlashcards,
  listFlashcards,
  updateFlashcard,
} from "../flashcards/flashcard-queries.ts";
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  updateProject,
} from "../projects/project-queries.ts";
import {
  createQuizCollection,
  deleteQuizCollection,
  getQuizCollection,
  listQuizCollections,
  updateQuizCollection,
} from "../quizzes/quiz-collection-queries.ts";
import {
  deleteQuizQuestion,
  getQuizQuestion,
  importQuizQuestions,
  listQuizQuestions,
  updateQuizQuestion,
} from "../quizzes/quiz-question-queries.ts";
import { getStone, readGoal, updateStudyGoal } from "../stone/stone-queries.ts";
import { defineTool, McpToolError, type McpTool } from "./mcp-protocol.ts";

export type McpToolContext = {
  database: Database;
  userId: string;
  enforceCommercialLimits: boolean;
};

type Tool = McpTool<McpToolContext>;

const MAX_BATCH = 100;
const LIST_PAGE_SIZE_MAX = 50;

const id = (what: string) => z.uuid().describe(`The ${what} id.`);
const page = z.number().int().positive().default(1).describe("Page to read, from 1.");
const pageSize = (max: number, fallback: number) =>
  z.number().int().positive().max(max).default(fallback).describe(`Items per page, up to ${max}.`);
const title = z.string().trim().min(1).max(100).describe("Title, up to 100 characters.");
const collectionStatus = z
  .enum(["active", "archived"])
  .default("active")
  .describe("Active (default) or archived items.");

const iso = (value: Date | null) => value?.toISOString() ?? null;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const notFound = (what: string) =>
  new McpToolError(`${what} not found, or it does not belong to this account.`);

// Projects -------------------------------------------------------------------------------------

const serializeProject = (project: {
  id: string;
  title: string;
  coverKey: string | null;
  documentCount: number;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: project.id,
  title: project.title,
  coverKey: project.coverKey,
  documentCount: project.documentCount,
  createdAt: iso(project.createdAt),
  updatedAt: iso(project.updatedAt),
});

const coverKey = z
  .enum(PROJECT_COVER_KEYS)
  .nullable()
  .describe(`One of the built-in covers (${PROJECT_COVER_KEYS.join(", ")}), or null for none.`);

const projectTools: Tool[] = [
  defineTool({
    name: "list_projects",
    title: "List projects",
    description:
      "Lists the person's projects (newest first), optionally filtered by a title search. A project groups documents and may hold flashcard and quiz collections.",
    scope: "projects:read",
    annotations: { readOnlyHint: true },
    input: z.object({
      query: z.string().trim().max(100).default("").describe("Search in project titles."),
      page,
      pageSize: pageSize(24, 24),
    }),
    run: async (args, { database, userId }) => {
      const result = await listProjects(database, userId, { ...args, favorites: "all" });
      return {
        items: result.items.map(serializeProject),
        pagination: result.pagination,
      };
    },
  }),
  defineTool({
    name: "get_project",
    title: "Get a project",
    description: "Reads one project. To see its collections, list them with its id as projectId.",
    scope: "projects:read",
    annotations: { readOnlyHint: true },
    input: z.object({ projectId: id("project") }),
    run: async ({ projectId }, { database, userId }) => {
      const project = await getProject(database, userId, projectId);
      if (!project) throw notFound("Project");
      return serializeProject(project);
    },
  }),
  defineTool({
    name: "create_project",
    title: "Create a project",
    description: "Creates a project. Returns it with its id.",
    scope: "projects:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    input: z.object({ title, coverKey: coverKey.default(null) }),
    run: async (args, { database, enforceCommercialLimits, userId }) => {
      const result = await createProject(
        database,
        userId,
        { id: crypto.randomUUID(), title: oneLine(args.title), coverKey: args.coverKey },
        enforceCommercialLimits,
      );
      if (!result) throw new McpToolError("The project could not be created. Try again.");
      if ("kind" in result)
        throw new McpToolError(
          `The account reached its limit of ${result.limit} projects on its current plan.`,
        );
      return serializeProject(result.project!);
    },
  }),
  defineTool({
    name: "update_project",
    title: "Update a project",
    description: "Renames a project or changes its built-in cover.",
    scope: "projects:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    input: z.object({
      projectId: id("project"),
      title: title.optional(),
      coverKey: coverKey.optional(),
    }),
    run: async ({ coverKey: cover, projectId, title: name }, { database, userId }) => {
      if (name === undefined && cover === undefined)
        throw new McpToolError("Pass a new title or coverKey.");
      const project = await updateProject(database, userId, projectId, {
        ...(name !== undefined && { title: oneLine(name) }),
        ...(cover !== undefined && { coverKey: cover }),
      });
      if (!project) throw notFound("Project");
      return serializeProject(project);
    },
  }),
  defineTool({
    name: "delete_project",
    title: "Delete a project",
    description:
      "Permanently deletes a project and every document in it. Its flashcard and quiz collections are kept, without a project. Cannot be undone: confirm with the person first.",
    scope: "projects:delete",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    input: z.object({ projectId: id("project") }),
    run: async ({ projectId }, { database, userId }) => {
      if (!(await deleteProject(database, userId, projectId))) throw notFound("Project");
      return { deleted: true, projectId };
    },
  }),
];

// Collections, shared by flashcards and quizzes --------------------------------------------------

type CollectionKind = "flashcard" | "quiz";

const collectionQueries = {
  flashcard: {
    list: listFlashcardCollections,
    get: getFlashcardCollection,
    create: createFlashcardCollection,
    update: updateFlashcardCollection,
    remove: deleteFlashcardCollection,
  },
  quiz: {
    list: listQuizCollections,
    get: getQuizCollection,
    create: createQuizCollection,
    update: updateQuizCollection,
    remove: deleteQuizCollection,
  },
};

const serializeCollection = (collection: {
  id: string;
  title: string;
  project: { id: string; title: string } | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  [metric: string]: unknown;
}) => {
  const { archivedAt, createdAt, updatedAt, ...rest } = collection;
  return Object.fromEntries(
    Object.entries({
      ...rest,
      archived: Boolean(archivedAt),
      createdAt: iso(createdAt),
      updatedAt: iso(updatedAt),
    }).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value]),
  );
};

const collectionTools = (kind: CollectionKind): Tool[] => {
  const queries = collectionQueries[kind];
  const scope = kind === "flashcard" ? "flashcards" : "quizzes";
  const items = kind === "flashcard" ? "flashcards" : "quiz questions";
  const label = kind === "flashcard" ? "flashcard collection" : "quiz collection";
  const Label = kind === "flashcard" ? "Flashcard collection" : "Quiz collection";
  return [
    defineTool({
      name: `list_${kind}_collections`,
      title: `List ${label}s`,
      description: `Lists the person's ${label}s (newest first) with their counts, optionally filtered by title, project or status.`,
      scope: `${scope}:read`,
      annotations: { readOnlyHint: true },
      input: z.object({
        query: z.string().trim().max(100).default("").describe("Search in collection titles."),
        projectId: z
          .union([z.uuid(), z.literal("none")])
          .optional()
          .describe('Only collections of this project, or "none" for those without a project.'),
        status: collectionStatus,
        page,
        pageSize: pageSize(24, 24),
      }),
      run: async ({ projectId, ...args }, { database, userId }) => {
        const result = await queries.list(database, userId, {
          ...args,
          project: projectId,
          favorites: "all",
        });
        return {
          items: result.items.map(serializeCollection),
          pagination: result.pagination,
        };
      },
    }),
    defineTool({
      name: `create_${kind}_collection`,
      title: `Create a ${label}`,
      description: `Creates a ${label}, optionally inside a project. Add ${items} to it afterwards.`,
      scope: `${scope}:write`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      input: z.object({
        title,
        projectId: z.uuid().nullable().default(null).describe("The project to put it in, if any."),
      }),
      run: async (args, { database, userId }) => {
        const result = await queries.create(database, userId, {
          id: crypto.randomUUID(),
          title: oneLine(args.title),
          projectId: args.projectId,
        });
        if (result.kind === "project-not-found") throw notFound("Project");
        if (result.kind !== "ok" || !result.collection)
          throw new McpToolError("The collection could not be created. Try again.");
        return serializeCollection(result.collection);
      },
    }),
    defineTool({
      name: `update_${kind}_collection`,
      title: `Update a ${label}`,
      description: `Renames a ${label}, moves it to another project (null removes it from its project), or archives or restores it. Archived collections are hidden from practice but keep everything.`,
      scope: `${scope}:write`,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      input: z.object({
        collectionId: id("collection"),
        title: title.optional(),
        projectId: z.uuid().nullable().optional().describe("New project, or null for none."),
        archived: z.boolean().optional(),
      }),
      run: async ({ collectionId, ...args }, { database, userId }) => {
        if (Object.values(args).every((value) => value === undefined))
          throw new McpToolError("Pass at least one change: title, projectId or archived.");
        const result = await queries.update(database, userId, collectionId, {
          ...args,
          ...(args.title !== undefined && { title: oneLine(args.title) }),
        });
        if (result.kind === "project-not-found") throw notFound("Project");
        if (result.kind !== "ok") throw notFound(Label);
        return serializeCollection(result.collection);
      },
    }),
    defineTool({
      name: `delete_${kind}_collection`,
      title: `Delete a ${label}`,
      description: `Permanently deletes a ${label} with all its ${items} and their study history. Cannot be undone: confirm with the person first, or archive instead.`,
      scope: `${scope}:delete`,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      input: z.object({ collectionId: id("collection") }),
      run: async ({ collectionId }, { database, userId }) => {
        if (!(await queries.remove(database, userId, collectionId))) throw notFound(Label);
        return { deleted: true, collectionId };
      },
    }),
  ];
};

const requireCollection = async (
  kind: CollectionKind,
  context: McpToolContext,
  collectionId: string,
) => {
  const collection = await collectionQueries[kind].get(
    context.database,
    context.userId,
    collectionId,
  );
  if (!collection)
    throw notFound(kind === "flashcard" ? "Flashcard collection" : "Quiz collection");
  if (collection.archivedAt)
    throw new McpToolError("This collection is archived: restore it before changing it.");
  return collection;
};

// Flashcards -----------------------------------------------------------------------------------

const cardText = z.string().trim().min(1).max(FLASHCARD_IMPORT_TEXT_MAX_LENGTH);

const serializeCard = (card: {
  id: string;
  collectionId: string;
  question: unknown;
  answer: unknown;
  srsState: string;
  dueAt: Date;
  lastReviewedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: card.id,
  collectionId: card.collectionId,
  question: richContentToPlainText(card.question),
  answer: richContentToPlainText(card.answer),
  state: card.srsState,
  dueAt: iso(card.dueAt),
  lastReviewedAt: iso(card.lastReviewedAt),
  archived: Boolean(card.archivedAt),
  createdAt: iso(card.createdAt),
  updatedAt: iso(card.updatedAt),
});

const flashcardTools: Tool[] = [
  ...collectionTools("flashcard"),
  defineTool({
    name: "list_flashcards",
    title: "List flashcards",
    description:
      "Lists the flashcards of a collection with their text (collapsed to one line) and review state. Filter by search, status or schedule (new, due, scheduled).",
    scope: "flashcards:read",
    annotations: { readOnlyHint: true },
    input: z.object({
      collectionId: id("flashcard collection"),
      query: z.string().trim().max(200).default("").describe("Search in questions and answers."),
      status: collectionStatus,
      filter: z
        .enum(["all", "new", "due", "scheduled"])
        .default("all")
        .describe("new: never reviewed; due: to review now; scheduled: reviewed and not due."),
      page,
      pageSize: pageSize(LIST_PAGE_SIZE_MAX, 25),
    }),
    run: async ({ collectionId, ...args }, { database, userId }) => {
      const result = await listFlashcards(
        database,
        userId,
        collectionId,
        flashcardListQuerySchema.parse({ ...args, sort: "created" }),
      );
      if (!result) throw notFound("Flashcard collection");
      return {
        items: result.items.map((card) => ({
          id: card.id,
          question: card.questionText,
          answer: card.answerText,
          hasImage: card.questionHasImage || card.answerHasImage,
          state: card.srsState,
          dueAt: iso(card.dueAt),
          archived: Boolean(card.archivedAt),
        })),
        pagination: result.pagination,
      };
    },
  }),
  defineTool({
    name: "get_flashcard",
    title: "Get a flashcard",
    description: "Reads one flashcard: its question and answer as plain text, and review state.",
    scope: "flashcards:read",
    annotations: { readOnlyHint: true },
    input: z.object({ collectionId: id("flashcard collection"), flashcardId: id("flashcard") }),
    run: async ({ collectionId, flashcardId }, { database, userId }) => {
      const card = await getFlashcard(database, userId, collectionId, flashcardId);
      if (!card) throw notFound("Flashcard");
      return serializeCard(card);
    },
  }),
  defineTool({
    name: "create_flashcards",
    title: "Create flashcards",
    description: `Adds up to ${MAX_BATCH} flashcards to a collection at once. Each has a question (front) and an answer (back) in plain text. All are created, or none.`,
    scope: "flashcards:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    input: z.object({
      collectionId: id("flashcard collection"),
      flashcards: z
        .array(z.object({ question: cardText, answer: cardText }))
        .min(1)
        .max(MAX_BATCH),
    }),
    run: async ({ collectionId, flashcards }, context) => {
      await requireCollection("flashcard", context, collectionId);
      const cards = flashcards.map((card) => ({ ...card, id: crypto.randomUUID() }));
      const result = await importFlashcards(context.database, context.userId, collectionId, {
        cards,
      });
      if (result.kind === "not-found") throw notFound("Flashcard collection");
      if (result.kind === "limit")
        throw new McpToolError("The account reached its flashcard limit. Create fewer flashcards.");
      if (result.kind === "conflict") throw new McpToolError("Try again.");
      return { created: result.imported, ids: cards.map((card) => card.id) };
    },
  }),
  defineTool({
    name: "update_flashcard",
    title: "Update a flashcard",
    description:
      "Changes a flashcard's question or answer (replaced by the plain text given, so formatting and images of that side are lost), archives or restores it, or moves it to another collection. Its review history is kept.",
    scope: "flashcards:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    input: z.object({
      collectionId: id("flashcard collection"),
      flashcardId: id("flashcard"),
      question: cardText.optional(),
      answer: cardText.optional(),
      archived: z.boolean().optional(),
      moveToCollectionId: z
        .uuid()
        .optional()
        .describe("Another flashcard collection to move it to."),
    }),
    run: async (args, { database, userId }) => {
      const { answer, archived, collectionId, flashcardId, moveToCollectionId, question } = args;
      if ([answer, archived, moveToCollectionId, question].every((value) => value === undefined))
        throw new McpToolError("Pass at least one change.");
      const result = await updateFlashcard(database, userId, collectionId, flashcardId, {
        ...(question !== undefined && { question: plainTextContent(question) }),
        ...(answer !== undefined && { answer: plainTextContent(answer) }),
        ...(archived !== undefined && { archived }),
        ...(moveToCollectionId !== undefined && { collectionId: moveToCollectionId }),
      });
      if (result.kind === "not-found") throw notFound("Flashcard");
      if (result.kind === "collection-not-found")
        throw new McpToolError("The target collection is not available (missing or archived).");
      if (result.kind !== "ok" || !result.card) throw new McpToolError("Try again.");
      return serializeCard(result.card);
    },
  }),
  defineTool({
    name: "delete_flashcards",
    title: "Delete flashcards",
    description: `Permanently deletes up to ${MAX_BATCH} flashcards of one collection, with their review history. Cannot be undone: confirm with the person first, or archive instead.`,
    scope: "flashcards:delete",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    input: z.object({
      collectionId: id("flashcard collection"),
      flashcardIds: z
        .array(z.uuid())
        .min(1)
        .max(MAX_BATCH)
        .refine((ids) => new Set(ids).size === ids.length, "Repeated ids."),
    }),
    run: async ({ collectionId, flashcardIds }, { database, userId }) => {
      const result = await batchFlashcards(database, userId, collectionId, {
        ids: flashcardIds,
        action: { type: "delete" },
      });
      if (result.kind !== "ok")
        throw new McpToolError(
          "A flashcard was not found in this collection. Nothing was deleted.",
        );
      return { deleted: result.count };
    },
  }),
];

// Quizzes --------------------------------------------------------------------------------------

const questionText = z.string().trim().min(1).max(QUIZ_IMPORT_TEXT_MAX_LENGTH);
const optionsInput = z
  .array(z.string().trim().min(1).max(QUIZ_OPTION_MAX_LENGTH))
  .min(QUIZ_MIN_OPTIONS)
  .max(QUIZ_MAX_OPTIONS)
  .describe(`From ${QUIZ_MIN_OPTIONS} to ${QUIZ_MAX_OPTIONS} different alternatives, in order.`);
const correctIndex = z
  .number()
  .int()
  .nonnegative()
  .describe("Position of the right alternative, from 0.");

const serializeQuestion = (question: {
  id: string;
  collectionId: string;
  content: unknown;
  options: Array<{ text: string; isCorrect: boolean }>;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: question.id,
  collectionId: question.collectionId,
  question: richContentToPlainText(question.content),
  options: question.options.map(({ text }) => text),
  correctIndex: question.options.findIndex(({ isCorrect }) => isCorrect),
  archived: Boolean(question.archivedAt),
  createdAt: iso(question.createdAt),
  updatedAt: iso(question.updatedAt),
});

const quizTools: Tool[] = [
  ...collectionTools("quiz"),
  defineTool({
    name: "list_quiz_questions",
    title: "List quiz questions",
    description:
      "Lists the questions of a quiz collection in order, with the question text (collapsed to one line) and its right answer.",
    scope: "quizzes:read",
    annotations: { readOnlyHint: true },
    input: z.object({
      collectionId: id("quiz collection"),
      query: z.string().trim().max(200).default("").describe("Search in question text."),
      status: collectionStatus,
      page,
      pageSize: pageSize(LIST_PAGE_SIZE_MAX, 25),
    }),
    run: async ({ collectionId, ...args }, { database, userId }) => {
      const result = await listQuizQuestions(
        database,
        userId,
        collectionId,
        quizQuestionListQuerySchema.parse({ ...args, sort: "position" }),
      );
      if (!result) throw notFound("Quiz collection");
      return {
        items: result.items.map((item) => ({
          id: item.id,
          question: item.contentText,
          hasImage: item.hasImage,
          optionCount: item.optionCount,
          correctAnswer: item.correctOptionText,
          archived: Boolean(item.archivedAt),
        })),
        pagination: result.pagination,
      };
    },
  }),
  defineTool({
    name: "get_quiz_question",
    title: "Get a quiz question",
    description: "Reads one quiz question with all its alternatives and which one is right.",
    scope: "quizzes:read",
    annotations: { readOnlyHint: true },
    input: z.object({ collectionId: id("quiz collection"), questionId: id("question") }),
    run: async ({ collectionId, questionId }, { database, userId }) => {
      const question = await getQuizQuestion(database, userId, collectionId, questionId);
      if (!question) throw notFound("Question");
      return serializeQuestion(question);
    },
  }),
  defineTool({
    name: "create_quiz_questions",
    title: "Create quiz questions",
    description: `Adds up to ${MAX_BATCH} multiple-choice questions to the end of a quiz collection. Each has the question in plain text, ${QUIZ_MIN_OPTIONS} to ${QUIZ_MAX_OPTIONS} different alternatives and the position of the right one. All are created, or none.`,
    scope: "quizzes:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    input: z.object({
      collectionId: id("quiz collection"),
      questions: z
        .array(z.object({ question: questionText, options: optionsInput, correctIndex }))
        .min(1)
        .max(MAX_BATCH),
    }),
    run: async ({ collectionId, questions }, context) => {
      await requireCollection("quiz", context, collectionId);
      const problems = questions.flatMap((question, index) => {
        const parsed = quizImportRowSchema.safeParse(question);
        return parsed.success
          ? []
          : [
              `questions[${index}]: ${parsed.error.issues.map(({ message }) => message).join("; ")}`,
            ];
      });
      if (problems.length) throw new McpToolError(`Nothing was created.\n${problems.join("\n")}`);
      const withIds = questions.map((question) => ({ ...question, id: crypto.randomUUID() }));
      const result = await importQuizQuestions(context.database, context.userId, collectionId, {
        questions: withIds,
      });
      if (result.kind === "not-found") throw notFound("Quiz collection");
      if (result.kind === "limit")
        throw new McpToolError("The account reached its question limit. Create fewer questions.");
      if (result.kind === "conflict") throw new McpToolError("Try again.");
      return { created: result.imported, ids: result.ids };
    },
  }),
  defineTool({
    name: "update_quiz_question",
    title: "Update a quiz question",
    description:
      "Changes a quiz question: its text (replaced by the plain text given, so formatting and images are lost), its alternatives, which one is right, archives or restores it, or moves it to another quiz collection. Past attempts keep what was answered.",
    scope: "quizzes:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    input: z.object({
      collectionId: id("quiz collection"),
      questionId: id("question"),
      question: questionText.optional(),
      options: optionsInput.optional(),
      correctIndex: correctIndex
        .optional()
        .describe("Position of the right alternative, from 0. Required when options change."),
      archived: z.boolean().optional(),
      moveToCollectionId: z.uuid().optional().describe("Another quiz collection to move it to."),
    }),
    run: async (args, { database, userId }) => {
      const { archived, collectionId, moveToCollectionId, options, question, questionId } = args;
      if (
        [archived, args.correctIndex, moveToCollectionId, options, question].every(
          (value) => value === undefined,
        )
      )
        throw new McpToolError("Pass at least one change.");
      const current = await getQuizQuestion(database, userId, collectionId, questionId);
      if (!current) throw notFound("Question");
      let nextOptions: Array<{ id: string; text: string; isCorrect: boolean }> | undefined;
      if (options !== undefined || args.correctIndex !== undefined) {
        if (options !== undefined && args.correctIndex === undefined)
          throw new McpToolError("Pass correctIndex together with options.");
        const texts = options ?? current.options.map(({ text }) => text);
        const parsed = quizImportRowSchema.safeParse({
          question: "-",
          options: texts,
          correctIndex: args.correctIndex,
        });
        if (!parsed.success)
          throw new McpToolError(parsed.error.issues.map(({ message }) => message).join("; "));
        // Alternatives keep their ids by position, so links to them stay where they were.
        nextOptions = texts.map((text, position) => ({
          id: current.options[position]?.id ?? crypto.randomUUID(),
          text,
          isCorrect: position === args.correctIndex,
        }));
      }
      const result = await updateQuizQuestion(database, userId, collectionId, questionId, {
        ...(question !== undefined && { content: plainTextContent(question) }),
        ...(nextOptions && { options: nextOptions }),
        ...(archived !== undefined && { archived }),
        ...(moveToCollectionId !== undefined && { collectionId: moveToCollectionId }),
      });
      if (result.kind === "not-found")
        throw new McpToolError("Question not found, or its collection is archived.");
      if (result.kind === "collection-not-found")
        throw new McpToolError("The target collection is not available (missing or archived).");
      if (result.kind !== "ok" || !result.question) throw new McpToolError("Try again.");
      return serializeQuestion(result.question);
    },
  }),
  defineTool({
    name: "delete_quiz_questions",
    title: "Delete quiz questions",
    description: `Permanently deletes up to ${MAX_BATCH} questions of one quiz collection. Past attempts keep a copy of what was answered. Cannot be undone: confirm with the person first, or archive instead.`,
    scope: "quizzes:delete",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    input: z.object({
      collectionId: id("quiz collection"),
      questionIds: z
        .array(z.uuid())
        .min(1)
        .max(MAX_BATCH)
        .refine((ids) => new Set(ids).size === ids.length, "Repeated ids."),
    }),
    run: async ({ collectionId, questionIds }, { database, userId }) => {
      const missing: string[] = [];
      for (const questionId of questionIds)
        if (!(await deleteQuizQuestion(database, userId, collectionId, questionId)))
          missing.push(questionId);
      return { deleted: questionIds.length - missing.length, notFound: missing };
    },
  }),
];

// Study goal and progress ----------------------------------------------------------------------

const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

const timeZone = z
  .string()
  .max(100)
  .optional()
  .describe('IANA time zone for "today", such as America/Sao_Paulo. Defaults to UTC.');

const describeGoal = (goal: { counts: string; practices: number; days: boolean[] }) => ({
  practicesPerDay: goal.practices,
  counts: goal.counts,
  studyDays: WEEKDAYS.filter((_, index) => goal.days[index]),
});

const studyTools: Tool[] = [
  defineTool({
    name: "get_study_progress",
    title: "Get study goal and progress",
    description:
      "Reads the person's daily study goal (practices per day, what counts, study days), today's progress, the last 7 days, the stone level (1 to 5, from items ever mastered) and mastery per project.",
    scope: "study:read",
    annotations: { readOnlyHint: true },
    input: z.object({ timeZone }),
    run: async ({ timeZone: zone }, { database, userId }) => {
      const stone = await getStone(database, userId, normalizeTimeZone(zone) ?? "UTC");
      const week = stone.history.slice(-7);
      return {
        goal: describeGoal(stone.goal),
        goalPaused: stone.paused,
        today: week.at(-1),
        lastSevenDays: week,
        keptDays: stone.keptDays,
        plannedDays: stone.plannedDays,
        level: stone.level,
        masteredItems: stone.mastered,
        notMasteredItems: stone.notMastered,
        projects: stone.projects,
      };
    },
  }),
  defineTool({
    name: "update_study_goal",
    title: "Update the study goal",
    description: `Changes the person's daily study goal ("meta"). Pass only what changes. practicesPerDay: ${STUDY_GOAL_MIN} to ${STUDY_GOAL_MAX} (a practice is a flashcard practice or a quiz). counts: which practices count. studyDays: the weekdays with a goal; other days are days off. The new goal applies to every day shown, past ones too.`,
    scope: "study:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    input: z.object({
      practicesPerDay: z.number().int().min(STUDY_GOAL_MIN).max(STUDY_GOAL_MAX).optional(),
      counts: z.enum(["both", "flashcards", "quizzes"]).optional(),
      studyDays: z
        .array(z.enum(WEEKDAYS))
        .min(1)
        .max(7)
        .optional()
        .describe("Weekdays with a goal, at least one."),
    }),
    run: async ({ counts, practicesPerDay, studyDays }, { database, userId }) => {
      if ([counts, practicesPerDay, studyDays].every((value) => value === undefined))
        throw new McpToolError("Pass at least one change.");
      const current = await readGoal(database, userId);
      const goal = await updateStudyGoal(database, userId, {
        counts: counts ?? current.counts,
        practices: practicesPerDay ?? current.practices,
        days: studyDays ? WEEKDAYS.map((day) => studyDays.includes(day)) : current.days,
      });
      return { goal: describeGoal(goal) };
    },
  }),
];

export const mcpTools: Tool[] = [...projectTools, ...flashcardTools, ...quizTools, ...studyTools];
