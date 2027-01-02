-- Einmal in einem LEEREN Tab im Supabase SQL-Editor ausführen (für /fm).
create table if not exists listenbrainz_users (
    user_id text primary key,
    username text not null
);
alter table listenbrainz_users enable row level security;

notify pgrst, 'reload schema';
