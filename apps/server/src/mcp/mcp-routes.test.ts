import type { McpScope } from "@lazuli/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../database/client.ts";
import { createMcpRoutes } from "./mcp-routes.ts";

const quizQueries = vi.hoisted(() => ({
  deleteQuizQuestion: vi.fn(),
  getQuizQuestion: vi.fn(),
  importQuizQuestions: vi.fn(),
  listQuizQuestions: vi.fn(),
  updateQuizQuestion: vi.fn(),
}));
const quizCollectionQueries = vi.hoisted(() => ({
  createQuizCollection: vi.fn(),
  deleteQuizCollection: vi.fn(),
  getQuizCollection: vi.fn(),
  listQuizCollections: vi.fn(),
  updateQuizCollection: vi.fn(),
}));
const stoneQueries = vi.hoisted(() => ({
  getStone: vi.fn(),
  readGoal: vi.fn(),
  updateStudyGoal: vi.fn(),
}));
const projectQueries = vi.hoisted(() => ({
  createProject: vi.fn(),
  deleteProject: vi.fn(),
  getProject: vi.fn(),
  listProjects: vi.fn(),
  updateProject: vi.fn(),
}));
vi.mock("../quizzes/quiz-question-queries.ts", () => quizQueries);
vi.mock("../quizzes/quiz-collection-queries.ts", () => quizCollectionQueries);
vi.mock("../stone/stone-queries.ts", () => stoneQueries);
vi.mock("../projects/project-queries.ts", () => projectQueries);
vi.mock("../flashcards/flashcard-queries.ts", () => ({
  batchFlashcards: vi.fn(),
  getFlashcard: vi.fn(),
  importFlashcards: vi.fn(),
  listFlashcards: vi.fn(),
  updateFlashcard: vi.fn(),
}));
vi.mock("../flashcards/flashcard-collection-queries.ts", () => ({
  createFlashcardCollection: vi.fn(),
  deleteFlashcardCollection: vi.fn(),
  getFlashcardCollection: vi.fn(),
  listFlashcardCollections: vi.fn(),
  updateFlashcardCollection: vi.fn(),
}));

const collectionId = "2a36ca27-f1e7-4b07-bd5a-bf831fee8f62";
const secret = "lzl_mcp_test-secret";
const apps: ReturnType<typeof Fastify>[] = [];

const register = async ({
  accepted = true,
  scopes = ["quizzes:read", "quizzes:write"],
}: { accepted?: boolean; scopes?: McpScope[] } = {}) => {
  const app = Fastify({ logger: false });
  apps.push(app);
  await app.register(
    createMcpRoutes({
      authenticate: async (value) =>
        value === secret ? { tokenId: "token-1", userId: "user-1", scopes: new Set(scopes) } : null,
      database: {} as Database,
      legalAccepted: async () => accepted,
      serverUrl: "http://localhost:3001",
      websiteUrl: "http://localhost:3000",
    }),
  );
  return app;
};

const rpc = (
  app: Awaited<ReturnType<typeof register>>,
  body: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${secret}` },
) => app.inject({ method: "POST", url: "/mcp", headers, payload: body as object });

const call = (name: string, args: unknown) => ({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name, arguments: args },
});

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("MCP endpoint", () => {
  it("asks for an access key", async () => {
    const app = await register();
    const response = await rpc(app, { jsonrpc: "2.0", id: 1, method: "ping" }, {});
    expect(response.statusCode).toBe(401);
    expect(response.headers["www-authenticate"]).toContain("Bearer");
    const wrong = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: "Bearer lzl_mcp_other" },
    );
    expect(wrong.statusCode).toBe(401);
  });

  it("refuses pages from other origins and people who did not accept the terms", async () => {
    const app = await register();
    const foreign = await rpc(
      app,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: `Bearer ${secret}`, origin: "https://evil.example" },
    );
    expect(foreign.statusCode).toBe(403);
    const unaccepted = await register({ accepted: false });
    expect((await rpc(unaccepted, { jsonrpc: "2.0", id: 1, method: "ping" })).statusCode).toBe(403);
  });

  it("negotiates the protocol version and acknowledges notifications", async () => {
    const app = await register();
    const response = await rpc(app, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } },
    });
    expect(response.json().result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "lazuli" },
    });
    const old = await rpc(app, {
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect(old.json().result.protocolVersion).toBe("2025-11-25");
    const notification = await rpc(app, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notification.statusCode).toBe(202);
    expect((await app.inject({ method: "GET", url: "/mcp" })).statusCode).toBe(405);
  });

  it("lists only the tools the key's permissions allow", async () => {
    const app = await register({ scopes: ["quizzes:read", "study:read"] });
    const response = await rpc(app, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = response.json().result.tools.map(({ name }: { name: string }) => name);
    expect(names).toContain("list_quiz_questions");
    expect(names).toContain("get_study_progress");
    expect(names).not.toContain("create_quiz_questions");
    expect(names).not.toContain("list_projects");
    const tool = response
      .json()
      .result.tools.find(({ name }: { name: string }) => name === "list_quiz_questions");
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["collectionId"] });
    expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it("refuses a tool outside the key's permissions as a tool error", async () => {
    const app = await register({ scopes: ["quizzes:read"] });
    const response = await rpc(app, call("delete_quiz_collection", { collectionId }));
    expect(response.json().result.isError).toBe(true);
    expect(response.json().result.content[0].text).toContain("quizzes:delete");
    expect(quizCollectionQueries.deleteQuizCollection).not.toHaveBeenCalled();
  });

  it("creates quiz questions as the key's owner", async () => {
    quizCollectionQueries.getQuizCollection.mockResolvedValue({
      id: collectionId,
      archivedAt: null,
    });
    quizQueries.importQuizQuestions.mockImplementation(async (_db, _user, _collection, input) => ({
      kind: "ok",
      imported: input.questions.length,
      ids: input.questions.map(({ id }: { id: string }) => id),
    }));
    const app = await register();
    const response = await rpc(
      app,
      call("create_quiz_questions", {
        collectionId,
        questions: [
          { question: "Capital da França?", options: ["Londres", "Paris"], correctIndex: 1 },
        ],
      }),
    );
    const result = response.json().result;
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.created).toBe(1);
    expect(quizQueries.importQuizQuestions).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      collectionId,
      {
        questions: [
          expect.objectContaining({
            question: "Capital da França?",
            correctIndex: 1,
            id: expect.any(String),
          }),
        ],
      },
    );
  });

  it("explains invalid arguments without touching data", async () => {
    const app = await register();
    const response = await rpc(
      app,
      call("create_quiz_questions", {
        collectionId,
        questions: [{ question: "Igual?", options: ["Sim", "sim"], correctIndex: 0 }],
      }),
    );
    expect(response.json().result.isError).toBe(true);
    expect(quizQueries.importQuizQuestions).not.toHaveBeenCalled();
    const unknown = await rpc(app, call("drop_database", {}));
    expect(unknown.json().error.code).toBe(-32602);
  });

  it("updates the study goal, keeping what is not given", async () => {
    stoneQueries.readGoal.mockResolvedValue({
      counts: "both",
      practices: 2,
      days: [true, true, true, true, true, true, true],
    });
    stoneQueries.updateStudyGoal.mockImplementation(async (_db, _user, goal) => goal);
    const app = await register({ scopes: ["study:write"] });
    const response = await rpc(
      app,
      call("update_study_goal", { practicesPerDay: 3, studyDays: ["monday", "wednesday"] }),
    );
    expect(response.json().result.structuredContent.goal).toEqual({
      practicesPerDay: 3,
      counts: "both",
      studyDays: ["monday", "wednesday"],
    });
    expect(stoneQueries.updateStudyGoal).toHaveBeenCalledWith(expect.anything(), "user-1", {
      counts: "both",
      practices: 3,
      days: [true, false, true, false, false, false, false],
    });
  });
});
