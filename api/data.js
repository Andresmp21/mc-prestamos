
const { pool } = require("./_lib/db");
const { getAuthUser } = require("./_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Método no permitido" });
  }

  const auth = getAuthUser(req);
  if (!auth) {
    return res.status(401).json({ error: "No autorizado" });
  }

  const client = await pool.connect();

  try {
    const [profileRes, loansRes, paymentsRes, expensesRes] = await Promise.all([
      client.query(
        `select user_id, name, avatar, capital
         from public.profiles
         where user_id = $1
         limit 1`,
        [auth.id]
      ),
      client.query(
        `select id, number, first_name, last_name, dni, phone, amount,
                monthly_rate, early_rate, delivery_date, due_date, notes, partners, created_at
         from public.loans
         where user_id = $1
         order by created_at desc nulls last, id desc`,
        [auth.id]
      ),
      client.query(
        `select id, loan_id, date, amount, principal_portion, interest_portion,
                category, method, extended_due_date, created_at
         from public.payments
         where user_id = $1
         order by date desc nulls last, created_at desc nulls last, id desc`,
        [auth.id]
      ),
      client.query(
        `select id, date, description, category, amount
         from public.expenses
         where user_id = $1
         order by date desc nulls last, id desc`,
        [auth.id]
      ),
      const { pool } = require("./_lib/db");
const { getAuthUser } = require("./_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Método no permitido" });
  }

  const auth = getAuthUser(req);
  if (!auth) {
    return res.status(401).json({ error: "No autorizado" });
  }

  const client = await pool.connect();

  try {
    await client.query(`alter table public.profiles add column if not exists last_seen timestamptz default now()`);

    await client.query(
      `insert into public.profiles (user_id, name, last_seen)
       values ($1, $2, now())
       on conflict (user_id) do update set last_seen = now()`,
      [auth.id, auth.name || (auth.email ? String(auth.email).split("@")[0] : "Socio")]
    );

    const [profileRes, loansRes, paymentsRes, expensesRes, onlineRes] = await Promise.all([
      client.query(
        `select user_id, name, avatar, capital
         from public.profiles
         where user_id = $1
         limit 1`,
        [auth.id]
      ),
      client.query(
        `select id, number, first_name, last_name, dni, phone, amount,
                monthly_rate, early_rate, delivery_date, due_date, notes, partners, created_at
         from public.loans
         where user_id = $1
         order by created_at desc nulls last, id desc`,
        [auth.id]
      ),
      client.query(
        `select id, loan_id, date, amount, principal_portion, interest_portion,
                category, method, extended_due_date, created_at
         from public.payments
         where user_id = $1
         order by date desc nulls last, created_at desc nulls last, id desc`,
        [auth.id]
      ),
      client.query(
        `select id, date, description, category, amount
         from public.expenses
         where user_id = $1
         order by date desc nulls last, id desc`,
        [auth.id]
      ),
      client.query(
        `select user_id, name, avatar, last_seen,
                (last_seen is not null and last_seen >= now() - interval '45 seconds') as online
         from public.profiles
         order by online desc, name asc`
      ),
    ]);

    return res.status(200).json({
      profile: profileRes.rows[0] || null,
      loans: loansRes.rows || [],
      payments: paymentsRes.rows || [],
      expenses: expensesRes.rows || [],
      socios: onlineRes.rows || [],
    });
  } catch (err) {
    console.error("DATA LOAD ERROR:", err);
    return res.status(500).json({ error: "Error al cargar datos" });
  } finally {
    client.release();
  }
};
    ]);

    return res.status(200).json({
      profile: profileRes.rows[0] || null,
      loans: loansRes.rows || [],
      payments: paymentsRes.rows || [],
      expenses: expensesRes.rows || [],
    });
  } catch (err) {
    console.error("DATA LOAD ERROR:", err);
    return res.status(500).json({ error: "Error al cargar datos" });
  } finally {
    client.release();
  }
};
