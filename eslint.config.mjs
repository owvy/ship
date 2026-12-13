import { owvy } from '@owvy/config/eslint';

export default owvy({ tsconfigRootDir: import.meta.dirname, publicApi: ['src/index.ts', 'src/plugins.ts'] });
