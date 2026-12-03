// Shared empty-404 handler for unsupported HTTP methods on API routes.
// Returning 404 (not 405) keeps the API surface non-enumerable: a probing
// client cannot tell whether a path exists from its status code.
export function apiNotFound() {
  return new Response(null, { status: 404 });
}
