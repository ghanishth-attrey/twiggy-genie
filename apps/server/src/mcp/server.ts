import {
  createMcpHandler,
  McpServer,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import { config } from '../config.ts';
import { verifyToken } from '../domain/accounts.ts';
import type { Ctx } from '../domain/context.ts';
import { DomainError } from '../domain/errors.ts';
import { parse } from '../domain/parse.ts';
import { report } from '../log.ts';
import { type Operation, operations } from '../operations.ts';
import { limiter } from '../routes/limit.ts';
import { publicOrigin } from '../routes/request.ts';
import { inputSchema, outputSchema } from './schema.ts';

const INSTRUCTIONS = `Twiggy orders food for the signed-in user. Their saved city, address, diet and allergies are enforced by the server, so never ask for them.
The server can't hear this chat. If the user mentions an allergy here, telling them it is noted saves nothing: pass it as exclude_allergens in your next search_restaurants. From then on it is enforced, for later orders too.
Usual path: search_restaurants, add_to_cart, preview_order, show the user the preview, wait for a clear yes, place_order.
When the user wants to order, do the first three in one go. Previewing orders nothing, so never ask whether to preview.
Ask one short question when a request could mean different things. Otherwise choose and say what you chose.
If a dish is refused for an allergy or diet, do not look for a way around it. Offer a safe dish.
Never order something different from what was asked without saying so first.`;

/**
 * Refusals are returned as tool results and not as protocol errors, so the agent can read them and try something
 * else.
 */
const refusal = (code: string, message: string, details: Record<string, unknown> = {}) => ({
  isError: true,
  content: [
    {
      type: 'text' as const,
      text: `${code}: ${message}${Object.keys(details).length ? `\n${JSON.stringify(details)}` : ''}`,
    },
  ],
});

const TOOLS = (Object.entries(operations) as [string, Operation][]).map(([name, op]) => ({
  name,
  op,
  about: {
    title: op.title,
    description: op.description,
    inputSchema: inputSchema(op.input),
    outputSchema: outputSchema(op.output),
    annotations: op.hints,
  },
}));

export function createMcp(ctx: Ctx) {
  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token) {
      const caller = await verifyToken(ctx, token);
      if (!caller) throw new OAuthError(OAuthErrorCode.InvalidToken, 'This token is not valid or has expired.');
      return { token, clientId: caller.userId, scopes: [], expiresAt: Math.floor(caller.expiresAt.getTime() / 1000) };
    },
  };
  const limit = limiter(config.mcpCallsPerMinute);

  // One server per request. Nothing about a user is kept between calls.
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'twiggy', title: 'Twiggy', version: '1.0.0' }, { instructions: INSTRUCTIONS });
    for (const { name, op, about } of TOOLS)
      server.registerTool(name, about, async (sent, extra) => {
        const userId = extra.http?.authInfo?.clientId;
        if (!userId) return refusal('UNAUTHORIZED', 'Connect with a bearer token.');
        try {
          const result = (await op.run(ctx, userId, parse(op.input, sent))) as Record<string, unknown>;
          return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          if (error instanceof DomainError) return refusal(error.code, error.message, error.details);
          report(name, error);
          return refusal(
            'INTERNAL',
            'Something went wrong on our side. Nothing was ordered by this call. Check with view_cart or track_order before trying again.',
          );
        }
      });
    return server;
  });

  return async (request: Request): Promise<Response> => {
    // The refusal says where to sign in. That is how Claude and ChatGPT find our sign-in page with only the address.
    const resourceMetadataUrl = `${publicOrigin(request)}/.well-known/oauth-protected-resource/mcp`,
      auth = await requireBearerAuth({ verifier, resourceMetadataUrl })(request);
    if (auth instanceof Response) return auth;
    try {
      limit(auth.clientId);
    } catch {
      return Response.json(
        { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many calls. Wait a minute and try again.' } },
        { status: 429, headers: { 'Retry-After': '60' } },
      );
    }
    await ctx.menus.check();
    const accept = request.headers.get('accept') ?? '';
    if (request.method !== 'POST' || (/application\/json/i.test(accept) && /text\/event-stream/i.test(accept)))
      return handler.fetch(request, { authInfo: auth });
    // The library refuses callers that don't say they can read streams, such as curl or a simple script. We give them
    // the same answer as plain JSON.
    const headers = new Headers(request.headers);
    headers.set('accept', 'application/json, text/event-stream');
    const response = await handler.fetch(new Request(request, { headers }), { authInfo: auth });
    if (!response.headers.get('content-type')?.includes('text/event-stream')) return response;
    const answers = [...(await response.text()).matchAll(/^data: ?(\{.*)$/gm)].map(m => m[1]);
    return new Response(answers.length === 1 ? answers[0] : `[${answers.join()}]`, {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  };
}
