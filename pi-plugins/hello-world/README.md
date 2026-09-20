# Hello-world Pi extension

Minimal project-local Pi extension used to verify the Bun-based development setup.

## Check and test

```sh
bun run check
bun test
```

## Run in Pi

From the repository root:

```sh
pi -e ./plugins/hello-world/index.ts
```

Pi should show a greeting when the session starts. The `/hello-world` command shows it again.
