// Terms that developers commonly type as commands or identifiers. Keep this
// separate from general language vocabulary: entries here deliberately make a
// wrong-layout token eligible for deterministic correction without an LLM.
export const technicalEnglishWords: ReadonlySet<string> = new Set([
  // Shell, package managers and JavaScript/TypeScript tooling.
  'npm', 'npx', 'pnpm', 'yarn', 'bun', 'node', 'nodejs', 'node.js', 'deno',
  'run', 'dev', 'development', 'dist', 'prod', 'production', 'start', 'restart',
  'stop', 'build', 'rebuild', 'clean', 'check', 'typecheck', 'storybook', 'docs',
  'serve', 'preview', 'watch', 'install', 'uninstall', 'update', 'upgrade',
  'outdated', 'init', 'create', 'exec', 'ci', 'audit', 'fix', 'publish', 'pack',
  'preinstall', 'postinstall', 'prepare',
  'test', 'coverage', 'lint', 'format', 'deploy', 'generate', 'add', 'remove',
  'package', 'script', 'workspace', 'workspaces', 'registry', 'lockfile',
  'javascript', 'typescript', 'tsx', 'jsx', 'tsnode', 'nodemon', 'vite',
  'webpack', 'rollup', 'esbuild', 'swc', 'babel', 'eslint', 'prettier',
  'vitest', 'jest', 'playwright', 'cypress', 'electron', 'express', 'fastify',
  'nestjs', 'koa', 'prisma', 'sequelize', 'typeorm', 'mongoose', 'socket',
  'websocket', 'graphql', 'rest', 'api', 'endpoint', 'fetch', 'axios',
  'abortcontroller', 'abortsignal', 'localstorage', 'sessionstorage',

  // React and its common ecosystem/API identifiers.
  'react', 'reactdom', 'next', 'nextjs', 'remix', 'gatsby', 'astro', 'tanstack',
  'queryclient', 'redux', 'zustand', 'router', 'route', 'routes', 'component',
  'components', 'hook', 'hooks', 'props', 'state', 'context', 'reducer',
  'useeffect', 'usestate', 'usememo', 'usecallback', 'useref', 'usecontext',
  'usereducer', 'uselayouteffect', 'suspense', 'hydration', 'mutation', 'query',

  // Vue and Nuxt.
  'vue', 'vuejs', 'nuxt', 'nuxtjs', 'pinia', 'vuex', 'composable',
  'composables', 'computed', 'reactive', 'ref', 'watcher', 'mounted',
  'unmounted', 'emit', 'emits', 'directive', 'directives', 'template',

  // PHP and Laravel CLI, generators and frequently named subsystems.
  'php', 'composer', 'artisan', 'laravel', 'sail', 'valet', 'pest', 'phpunit', 'pint',
  'serve', 'tinker', 'migrate', 'migration', 'migrations', 'rollback', 'fresh',
  'seed', 'seeder', 'factory', 'factories', 'model', 'controller', 'middleware',
  'request', 'resource', 'command', 'job', 'event', 'listener', 'policy',
  'provider', 'notification', 'mail', 'queue', 'worker', 'schedule', 'route',
  'cache', 'config', 'view', 'storage', 'optimize', 'sanctum', 'passport',
  'horizon', 'telescope', 'breeze', 'jetstream', 'inertia', 'livewire',
  'filament', 'eloquent', 'blade', 'octane', 'reverb', 'forge', 'vapor',
  'make:model', 'make:controller', 'make:migration', 'make:middleware',
  'make:request', 'make:resource', 'make:command', 'make:job', 'make:event',
  'make:listener', 'make:policy', 'make:provider', 'make:notification',
  'make:mail', 'make:test', 'migrate:fresh', 'migrate:refresh',
  'migrate:reset', 'migrate:rollback', 'db:seed', 'queue:work',
  'route:list', 'route:cache', 'config:cache', 'view:cache', 'cache:clear',
  'optimize:clear', 'storage:link',

  // Yii console, generators and application concepts.
  'yii', 'yii2', 'gii', 'fixture', 'fixtures', 'module', 'modules', 'extension',
  'extensions', 'behavior', 'behaviors', 'validator', 'validators', 'widget',
  'widgets', 'activeform', 'activerecord', 'console', 'message', 'messages',
  'migrate/create', 'migrate/up', 'migrate/down', 'migrate/redo',
  'migrate/fresh', 'migrate/history', 'cache/flush', 'fixture/load'
])
