-- =====================================================================
-- MC PRESTAMOS · Esquema de base de datos para Supabase
-- Pégalo completo en: Supabase → SQL Editor → New query → Run
-- Es seguro ejecutarlo más de una vez.
-- =====================================================================

-- ---------- Perfil (1 fila por usuario): nombre, foto y capital aportado ----------
create table if not exists public.profiles (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  name       text not null default '',
  avatar     text,
  capital    numeric(14,2) not null default 0,
  updated_at timestamptz not null default now()
);

-- ---------- Préstamos ----------
create table if not exists public.loans (
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id            text not null,
  number        integer,
  first_name    text not null default '',
  last_name     text not null default '',
  dni           text not null,
  phone         text not null default '',
  amount        numeric(14,2) not null check (amount > 0),
  monthly_rate  numeric(8,4)  not null default 0,
  early_rate    numeric(8,4)  not null default 0,
  delivery_date date not null,
  due_date      date not null,
  notes         text not null default '',
  partners      jsonb not null default '[]'::jsonb,   -- [{name, pct, uid?}]
  created_at    timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists loans_user_dni_idx on public.loans (user_id, dni);

-- ---------- Pagos ----------
create table if not exists public.payments (
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id                text not null,
  loan_id           text not null,
  date              date not null,
  amount            numeric(14,2) not null check (amount > 0),
  principal_portion numeric(14,2) not null default 0,
  interest_portion  numeric(14,2) not null default 0,
  category          text not null,   -- interes | capital_e_interes | pago_por_partes | cancelacion_anticipada | cancelacion_total
  method            text not null default 'Efectivo',
  extended_due_date date,
  created_at        timestamptz not null default now(),
  primary key (user_id, id),
  foreign key (user_id, loan_id) references public.loans (user_id, id) on delete cascade
);
create index if not exists payments_loan_idx on public.payments (user_id, loan_id);
create index if not exists payments_date_idx on public.payments (user_id, date);

-- ---------- Gastos ----------
create table if not exists public.expenses (
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id          text not null,
  date        date not null,
  description text not null default '',
  category    text not null default '',
  amount      numeric(14,2) not null check (amount > 0),
  created_at  timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists expenses_date_idx on public.expenses (user_id, date);

-- ---------- Seguridad: cada usuario solo ve y modifica SUS filas ----------
alter table public.profiles enable row level security;
alter table public.loans    enable row level security;
alter table public.payments enable row level security;
alter table public.expenses enable row level security;

drop policy if exists "profiles: solo el dueño" on public.profiles;
create policy "profiles: solo el dueño" on public.profiles
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "loans: solo el dueño" on public.loans;
create policy "loans: solo el dueño" on public.loans
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "payments: solo el dueño" on public.payments;
create policy "payments: solo el dueño" on public.payments
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "expenses: solo el dueño" on public.expenses;
create policy "expenses: solo el dueño" on public.expenses
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Permisos: solo usuarios con sesión; el visitante anónimo no accede a nada
revoke all on public.profiles, public.loans, public.payments, public.expenses from anon;
grant select, insert, update, delete on public.profiles, public.loans, public.payments, public.expenses to authenticated;

-- ---------- Al registrarse un usuario, crear su perfil automáticamente ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (user_id, name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'name', ''), split_part(new.email, '@', 1)))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- updated_at automático en profiles ----------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();
