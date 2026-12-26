import { answer } from './_handler.js';

export default { fetch: request => answer('/api/health', request, '') };
