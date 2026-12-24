# dev-tools

[![test](https://github.com/asad-makhdoom/dev-tools/actions/workflows/test.yml/badge.svg)](https://github.com/asad-makhdoom/dev-tools/actions/workflows/test.yml)

Small command line tools for Next.js, React and Node projects. No dependencies; Node 20 or later.

| Tool | What it does |
| --- | --- |
| [envcheck](tools/envcheck) | Finds environment variables missing from `.env.example`, and server-only ones read in client components |

## Use

```sh
git clone https://github.com/asad-makhdoom/dev-tools.git
node dev-tools/tools/envcheck/cli.js path/to/project
```

## Test

```sh
npm test
```

## License

[MIT](LICENSE)
