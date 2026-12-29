import {
  createMcpTokenResponseSchema,
  mcpTokenListResponseSchema,
  mcpOauthAuthorizationInfoSchema,
  mcpOauthDecisionResponseSchema,
  mcpTokenSummarySchema,
  type CreateMcpTokenInput,
  type DecideMcpOauthAuthorizationInput,
  type UpdateMcpTokenInput,
} from "@lazuli/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiRequest } from "@/lib/api-client.ts";
import { QUERY_KEY_ROOTS } from "@/lib/query-key-roots.ts";

const tokenPath = (tokenId: string) => `/api/mcp-tokens/${encodeURIComponent(tokenId)}`;

export const mcpTokenKeys = {
  list: () => [...QUERY_KEY_ROOTS.accountSettings, "mcp-tokens"] as const,
};

export const useMcpTokens = () =>
  useQuery({
    queryKey: mcpTokenKeys.list(),
    queryFn: ({ signal }) => apiRequest("/api/mcp-tokens", mcpTokenListResponseSchema, { signal }),
  });

const useInvalidateTokens = () => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: mcpTokenKeys.list() });
};

export const useCreateMcpToken = () => {
  const invalidate = useInvalidateTokens();
  return useMutation({
    mutationFn: (input: CreateMcpTokenInput) =>
      apiRequest("/api/mcp-tokens", createMcpTokenResponseSchema, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: invalidate,
  });
};

export const useUpdateMcpToken = () => {
  const invalidate = useInvalidateTokens();
  return useMutation({
    mutationFn: ({ input, tokenId }: { input: UpdateMcpTokenInput; tokenId: string }) =>
      apiRequest(tokenPath(tokenId), mcpTokenSummarySchema, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    onSuccess: invalidate,
  });
};

export const useRevokeMcpToken = () => {
  const invalidate = useInvalidateTokens();
  return useMutation({
    mutationFn: (tokenId: string) => apiRequest(tokenPath(tokenId), null, { method: "DELETE" }),
    onSuccess: invalidate,
  });
};

export const useMcpOauthAuthorization = (search: string) =>
  useQuery({
    queryKey: ["mcp-oauth-authorization", search],
    queryFn: ({ signal }) =>
      apiRequest(`/api/mcp-oauth/authorization?${search}`, mcpOauthAuthorizationInfoSchema, {
        signal,
      }),
    retry: false,
    staleTime: Infinity,
  });

export const useDecideMcpOauthAuthorization = () =>
  useMutation({
    mutationFn: (input: DecideMcpOauthAuthorizationInput) =>
      apiRequest("/api/mcp-oauth/authorization", mcpOauthDecisionResponseSchema, {
        method: "POST",
        body: JSON.stringify(input),
      }),
  });
