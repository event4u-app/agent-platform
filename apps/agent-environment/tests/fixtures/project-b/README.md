# Shop (fixture project B)

A project with the wiring real ones grow: two repositories (the shared module,
fixture `project-b-shared`, is checked out at `modules/shared` as a repository
of its own), fixed container names and host ports, a test network shared with
other stacks on the machine plus a private network, a network alias the
frontend relies on (`backend`), a local config file, a nested start command, a
build and a dev server that reloads on change.

```bash
git clone <shared module> modules/shared
cp config/local.ini.example config/local.ini
docker network create shop-shared
docker compose up --build
```

- `http://localhost:5173/` — the frontend's dev server; `/api/…` goes to `http://backend:8080`, cookies passed both ways
- `http://localhost:8081/` — the backend: `{"service":"shop-php", "shared": "...", "user": ...}`
- `/login.php?user=<name>`, `/logout.php` — a login with PHP's default session cookie

The backing services live in their own file:

```bash
docker compose -f compose.yaml -f compose.services.yaml up --build
```

- a cache and a job queue (one Redis each), a worker that takes jobs from the
  queue, a volume for uploaded files and a mail catcher (`http://localhost:8025/`)
- `/cache.php` (POST `key`, `value`; GET `?key=`), `/jobs.php` (POST `payload`;
  GET `?payload=` says how often it ran and which host ran it), `/files.php`
  (POST `name`, `body`; GET lists the files), `/mail.php` (POST `to`, `subject`;
  GET lists the subjects the catcher holds)

The project carries nothing for the tool that runs it in tests; the test
driver and every expectation live outside this folder.
