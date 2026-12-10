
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
