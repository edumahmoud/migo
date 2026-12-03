// Catch-all for unknown /api/* paths: same empty 404 as unsupported methods,
// so existing and non-existing API paths are indistinguishable.
import { apiNotFound } from '@/lib/api-not-found';

export {
  apiNotFound as GET,
  apiNotFound as POST,
  apiNotFound as PUT,
  apiNotFound as PATCH,
  apiNotFound as DELETE,
  apiNotFound as HEAD,
  apiNotFound as OPTIONS,
};
