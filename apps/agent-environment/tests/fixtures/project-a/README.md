# Notes (fixture project A)

A small project as a team would write it for one copy on one machine: an nginx
frontend, a PostgREST API, a Postgres database that sets itself up once on an
empty volume, and a worker that marks each queued job as run. Fixed container
names and host ports, nothing else.

```bash
docker compose up
```

- `http://localhost:8080/` — the frontend; it passes `/api/` on to the API
- `http://localhost:3000/health` — the API: `[{"service":"notes-api","setup_runs":1}]`
- `http://localhost:3000/notes`, `POST /jobs` with `{"payload": "..."}`

Two broken variants, for tests that must notice a wrong answer:

- `compose.variant-404.yaml` — the API answers 404 at `/health`
- `compose.variant-wrong-service.yaml` — the frontend answers 200 in the API's place

The project carries nothing for the tool that runs it in tests; the test
driver and every expectation live outside this folder.
