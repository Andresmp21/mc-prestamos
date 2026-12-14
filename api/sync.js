const { pool } = require("./_lib/db");
const { getAuthUser } = require("./_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });
  const auth = getAuthUser(req);
  if (!auth) return res.status(401).json({ error: "No autorizado" });

  const { upserts = {}, deletes = {}, profile, heartbeat, offline } = req.body || {};
  const client = await pool.connect();

  try {
    await client.query(`alter table public.profiles add column if not exists last_seen timestamptz default now()`);

    if (offline) {
      await client.query(
        `update public.profiles set last_seen = now() - interval '5 minutes' where user_id = $1`,
        [auth.id]
      );
      return res.status(200).json({ ok: true });
    }

    if (heartbeat) {
      await client.query(
        `insert into public.profiles (user_id, name, last_seen)
         values ($1, $2, now())
         on conflict (user_id) do update set last_seen = now()`,
        [auth.id, auth.name || (auth.email ? String(auth.email).split("@")[0] : "Socio")]
      );
      const onlineRes = await client.query(
        `select user_id, name, avatar, last_seen,
                (last_seen is not null and last_seen >= now() - interval '45 seconds') as online
         from public.profiles
         order by online desc, name asc`
      );
      return res.status(200).json({ ok: true, socios: onlineRes.rows || [] });
    }

    await client.query("BEGIN");

    // 1. Upsert Préstamos
    for (const r of upserts.loans || []) {
      await client.query(
        `insert into public.loans (
          user_id, id, number, first_name, last_name, dni, phone, amount,
          monthly_rate, early_rate, delivery_date, due_date, notes, partners, created_at
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
        on conflict (user_id, id) do update set
          number = excluded.number, first_name = excluded.first_name, last_name = excluded.last_name,
          dni = excluded.dni, phone = excluded.phone, amount = excluded.amount,
          monthly_rate = excluded.monthly_rate, early_rate = excluded.early_rate,
          delivery_date = excluded.delivery_date, due_date = excluded.due_date,
          notes = excluded.notes, partners = excluded.partners`,
        [
          auth.id, r.id, r.number, r.first_name, r.last_name, r.dni, r.phone, r.amount,
          r.monthly_rate, r.early_rate, r.delivery_date, r.due_date, r.notes,
          JSON.stringify(r.partners || []), r.created_at || new Date().toISOString()
        ]
      );
    }

    // 2. Upsert Pagos
    for (const r of upserts.payments || []) {
      await client.query(
        `insert into public.payments (
          user_id, id, loan_id, date, amount, principal_portion, interest_portion,
          category, method, extended_due_date, created_at
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        on conflict (user_id, id) do update set
          loan_id = excluded.loan_id, date = excluded.date, amount = excluded.amount,
          principal_portion = excluded.principal_portion, interest_portion = excluded.interest_portion,
          category = excluded.category, method = excluded.method, extended_due_date = excluded.extended_due_date`,
        [
          auth.id, r.id, r.loan_id, r.date, r.amount, r.principal_portion, r.interest_portion,
          r.category, r.method, r.extended_due_date || null, r.created_at || new Date().toISOString()
        ]
      );
    }

    // 3. Upsert Gastos
    for (const r of upserts.expenses || []) {
      await client.query(
        `insert into public.expenses (user_id, id, date, description, category, amount)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (user_id, id) do update set
           date = excluded.date, description = excluded.description,
           category = excluded.category, amount = excluded.amount`,
        [auth.id, r.id, r.date, r.description, r.category, r.amount]
      );
    }

    // 4. Eliminaciones (orden correcto por clave foránea: payments -> expenses -> loans)
    if ((deletes.payments || []).length) {
      await client.query("delete from public.payments where user_id = $1 and id = any($2::text[])", [auth.id, deletes.payments]);
    }
    if ((deletes.expenses || []).length) {
      await client.query("delete from public.expenses where user_id = $1 and id = any($2::text[])", [auth.id, deletes.expenses]);
    }
    if ((deletes.loans || []).length) {
      await client.query("delete from public.loans where user_id = $1 and id = any($2::text[])", [auth.id, deletes.loans]);
    }

    // 5. Perfil / Capital
    if (profile) {
      await client.query(
        `insert into public.profiles (user_id, name, avatar, capital, last_seen)
         values ($1, $2, $3, $4, now())
         on conflict (user_id) do update set
           name = excluded.name, avatar = excluded.avatar, capital = excluded.capital, last_seen = now()`,
        [auth.id, profile.name || "", profile.avatar || null, profile.capital || 0]
      );
    } else {
      await client.query(`update public.profiles set last_seen = now() where user_id = $1`, [auth.id]);
    }

    await client.query("COMMIT");
    return res.status(200).json({ ok: true });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("SYNC ERROR:", err);
    return res.status(500).json({ error: "Error al sincronizar cambios" });
  } finally {
    client.release();
  }
};
