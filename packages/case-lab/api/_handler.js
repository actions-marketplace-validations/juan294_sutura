// Shared by api/dispatch.js and api/health.js. Vercel does not route files that start with an underscore.
import release from '../release.json' with { type: 'json' };
// Import the dispatcher modules directly, not the package barrel: the barrel
// re-exports the site builder, which would drag esbuild into the function bundle.
import { caseLabEnvironment, createCaseLabHandler, corsHeaders, DEMO_REPOSITORY, parseDispatchEnvelope, refusal } from '../dist/dispatcher.js';
import { createGitHubDispatchClient } from '../dist/github.js';

let cached;

/**
 * The environment is read on every invocation so a changed CASE_LAB_ENABLED
 * takes effect at the next request of a warm instance. The handler itself is
 * reused while the configuration is unchanged, so its check-then-dispatch
 * serialization holds across the requests of one instance.
 */
export function handlerFor(env) {
  const environment = caseLabEnvironment(env, release);
  const key = JSON.stringify([environment.token, environment.enabled, environment.siteOrigin]);
  if (!cached || cached.key !== key) {
    cached = {
      key,
      handler: createCaseLabHandler(environment, {
        github: createGitHubDispatchClient({ repository: DEMO_REPOSITORY, token: environment.token }),
      }),
    };
  }
  return cached.handler;
}

export function send({ status, headers, body }) {
  return status === 204 ? new Response(null, { status, headers }) : Response.json(body, { status, headers });
}

export async function answer(path, request, body, deadline) {
  let handler;
  try {
    handler = handlerFor(process.env);
  } catch {
    let identity;
    if (path === '/api/dispatch') {
      try { identity = parseDispatchEnvelope(body); } catch { /* No valid identity to echo. */ }
    }
    return send(refusal(500, 'dispatcher unavailable', corsHeaders(process.env.CASE_LAB_SITE_ORIGIN), identity));
  }
  const result = await handler({
    method: request.method ?? 'GET',
    path,
    contentType: request.headers.get('content-type'),
    body,
    deadline,
  });
  return send(result);
}
