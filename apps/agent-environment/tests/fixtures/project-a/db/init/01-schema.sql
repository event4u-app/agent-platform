-- Runs once, when the database volume is empty.
create schema api;

create table api.notes (
  id serial primary key,
  body text not null,
  created_at timestamptz not null default now()
);

create table api.jobs (
  id serial primary key,
  payload text not null,
  runs integer not null default 0,
  done_by text,
  done_at timestamptz
);

-- One row per setup run: a second setup on the same volume would show as 2.
create table api.setup_runs (
  id serial primary key,
  at timestamptz not null default now()
);
insert into api.setup_runs default values;

create view api.health as
  select 'notes-api'::text as service, (select count(*) from api.setup_runs) as setup_runs;

insert into api.notes (body) values ('welcome');

create role web_anon nologin;
grant usage on schema api to web_anon;
grant select, insert on api.notes, api.jobs to web_anon;
grant select on api.health, api.setup_runs to web_anon;
grant usage on all sequences in schema api to web_anon;

create role authenticator noinherit login password 'authenticator';
grant web_anon to authenticator;

create role worker login password 'worker';
grant usage on schema api to worker;
grant select, update on api.jobs to worker;
