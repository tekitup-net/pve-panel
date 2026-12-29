import path from 'node:path';
import { asIs, panel } from '../vite.shared.ts';

// The panel of the persons, with the page of the console. A new runner downloads runner-setup.sh by its address.
export default panel('customer', {
  pages: ['index.html', 'console.html'],
  api: Number(process.env.PORT || 3000),
  plugins: [asIs(path.join(import.meta.dirname, 'runner-setup.sh'))],
});
