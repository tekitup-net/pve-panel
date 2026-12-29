import { panel } from '../vite.shared.ts';

// The administration.
export default panel('admin', { api: Number(process.env.ADMIN_PORT || 3001) });
