const db = require("./_lib/db");
const { hashPassword, verifyPassword, signToken, getAuthUser } = require("./_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });

  const { action, email, password, name, newPassword } = req.body || {};
  const cleanEmail = String(email || "").trim().toLowerCase();

  try {
    if (action === "register") {
      // Límite opcional de seguridad: máximo 3 cuentas registradas
      const countRes = await db.query("select count(*)::int as total from public.users");
      if (countRes.rows[0].total >= 3) {
        return res.status(403).json({ error: "Límite máximo de 3 usuarios alcanzado." });
      }
      if (!cleanEmail || !password || password.length < 6) {
        return res.status(400).json({ error: "Correo inválido o contraseña muy corta (mín. 6)." });
      }
      const exists = await db.query("select id from public.users where email = $1", [cleanEmail]);
      if (exists.rows.length) {
        return res.status(400).json({ error: "Ese correo ya tiene cuenta. Inicia sesión." });
      }

      const hash = await hashPassword(password);
      const ins = await db.query(
        "insert into public.users (email, password_hash) values ($1, $2) returning id, email",
        [cleanEmail, hash]
      );
      const user = ins.rows[0];
      const displayName = String(name || "").trim() || cleanEmail.split("@")[0];
      await db.query(
        `insert into public.profiles (user_id, name, capital)
         values ($1, $2, 0)
         on conflict (user_id) do update set name = excluded.name`,
        [user.id, displayName]
      );

      const token = signToken(user);
      return res.status(200).json({ token, user: { id: user.id, email: user.email, name: displayName } });
    }

    if (action === "login") {
      const q = await db.query(
        `select u.id, u.email, u.password_hash, p.name, p.avatar
         from public.users u
         left join public.profiles p on p.user_id = u.id
         where u.email = $1`,
        [cleanEmail]
      );
      const row = q.rows[0];
      if (!row || !(await verifyPassword(password || "", row.password_hash))) {
        return res.status(401).json({ error: "Correo o contraseña incorrectos." });
      }
      const token = signToken(row);
      return res.status(200).json({
        token,
        user: { id: row.id, email: row.email, name: row.name || row.email.split("@")[0], avatar: row.avatar || null }
      });
    }

    if (action === "me") {
      const auth = getAuthUser(req);
      if (!auth) return res.status(401).json({ error: "Sesión expirada" });
      const q = await db.query(
        `select u.id, u.email, p.name, p.avatar
         from public.users u
         left join public.profiles p on p.user_id = u.id
         where u.id = $1`,
        [auth.id]
      );
      if (!q.rows[0]) return res.status(401).json({ error: "Usuario no encontrado" });
      return res.status(200).json({ user: q.rows[0] });
    }

    if (action === "change_password") {
      const auth = getAuthUser(req);
      if (!auth) return res.status(401).json({ error: "No autorizado" });
      if (!newPassword || newPassword.length < 6) {
        return res.status(400).json({ error: "La contraseña debe tener al menos 6 caracteres." });
      }
      const hash = await hashPassword(newPassword);
      await db.query("update public.users set password_hash = $1 where id = $2", [hash, auth.id]);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Acción no válida" });
  } catch (err) {
    console.error("AUTH ERROR:", err);
    return res.status(500).json({ error: "Error interno del servidor" });
  }
};
