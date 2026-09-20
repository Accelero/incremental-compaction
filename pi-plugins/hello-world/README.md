# Hello-world Pi extension

Minimal project-local Pi extension used to verify the Bun-based development setup.

## Check and test

From the repository root, run `bun install --frozen-lockfile` and `bun run check` for linting, type checking, and all plugin tests.

## Run in Pi

From the repository root:

```sh
pi -e ./pi-plugins/hello-world/index.ts
```

Pi should show a greeting when the session starts. The `/hello-world` command shows it again.
