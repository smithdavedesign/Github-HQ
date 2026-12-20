import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import antiSlop from './eslint-rules/anti-slop.mjs'

const eslintConfig = defineConfig([
  ...nextVitals,
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
  {
    rules: {
      // localStorage/sessionStorage init in useEffect is the correct Next.js pattern to
      // avoid SSR hydration mismatches — calling setState synchronously is intentional here.
      'react-hooks/set-state-in-effect': 'off',
      // Components defined inside server-component render functions are fine in Next.js 16
      // App Router since server components don't re-render — the perf concern doesn't apply.
      'react-hooks/static-components': 'off',
      // TanStack Table's useReactTable() is a genuine React hook — the rule doesn't recognize
      // third-party hook libraries and produces a false positive here.
      'react-hooks/incompatible-library': 'off',
    },
  },
  {
    // RepoHQ's own anti-slop rules (eslint-rules/anti-slop.mjs, docs/anti-slop.md): the same bar the factory
    // judge sets for factory changes. Judge fixtures are recorded model output, kept as they were.
    files: ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    ignores: ['factory/judge-fixtures/**'],
    plugins: { 'anti-slop': antiSlop },
    rules: {
      'anti-slop/no-ts-suppression': 'error',
      'anti-slop/no-unexplained-any': 'error',
      'anti-slop/no-narrating-comment': 'error',
      'anti-slop/no-stock-copy': 'error',
    },
  },
])

export default eslintConfig
