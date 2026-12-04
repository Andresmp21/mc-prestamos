# MC PRESTAMOS · Control de préstamos

Web estática (HTML + CSS + JS, sin build) con **login y base de datos en Supabase**.
Se publica gratis en **GitHub Pages**.

```
index.html          pantalla principal
css/styles.css      estilos
js/app.js           lógica de la app (préstamos, pagos, gastos, estadísticas, fichas PDF)
js/config.js        ← AQUÍ pones la URL y la clave de tu Supabase
js/assets.js        logos embebidos
supabase/schema.sql tablas + seguridad (se ejecuta una vez en Supabase)
```

## 1. Crear el proyecto en Supabase
1. Entra a <https://supabase.com> → **New project** (guarda la contraseña de la base).
2. **SQL Editor → New query**, pega todo `supabase/schema.sql` y pulsa **Run**.
   Crea las tablas `profiles`, `loans`, `payments`, `expenses` y activa RLS: cada usuario solo ve sus datos.
3. **Project Settings → API**: copia el **Project URL** y la clave **anon / publishable**.
4. Pégalas en `js/config.js`.

> La clave `anon` es pública por diseño (va en el navegador); lo que protege tus datos es RLS.
> **Nunca** pongas la clave `service_role` en este proyecto.

## 2. Configurar el login (Authentication)
- **Authentication → Providers → Email**: activado.
- **Confirm email** (a elección):
  - *Activado* (recomendado): al crear la cuenta llega un correo de confirmación.
  - *Desactivado*: entras directo tras registrarte (cómodo si es solo para ti).
- **Authentication → URL Configuration**:
  - **Site URL**: la URL de tu página, p. ej. `https://TU-USUARIO.github.io/mc-prestamos/`
  - **Redirect URLs**: agrega la misma URL (y `http://localhost:8000/` para pruebas).
  Sin esto, los enlaces de confirmación y de "olvidé mi contraseña" no te devuelven a la app.
- Si **solo tú** usarás la app: después de crear tu cuenta, desactiva **Allow new users to sign up**
  (Authentication → Sign In / Providers) para que nadie más pueda registrarse.

## 3. Probar en tu computadora
```bash
cd mc-prestamos
python3 -m http.server 8000      # o la extensión Live Server de VS Code
# abre http://localhost:8000
```
Mejor no abrir `index.html` con doble clic (`file://`): los enlaces del correo no funcionan ahí.

## 4. Subir a GitHub y publicar
```bash
cd mc-prestamos
git init
git add .
git commit -m "MC Prestamos con Supabase"
git branch -M main
git remote add origin https://github.com/TU-USUARIO/mc-prestamos.git
git push -u origin main
```
Luego en GitHub: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save**.
En ~1 minuto queda en `https://TU-USUARIO.github.io/mc-prestamos/` (usa esa URL en el paso 2).

## Cómo guarda los datos
- Al iniciar sesión se cargan tus préstamos, pagos y gastos desde Supabase.
- Cada cambio se sube solo (indicador **☁ Guardado** en la cabecera). Si falla la red, queda
  pendiente, aparece **⚠ Sin guardar · reintentar** y se reintenta solo al volver la conexión.
- Funciona desde varios dispositivos con la misma cuenta; al volver a la pestaña se traen los cambios.
- **Perfil → Respaldo de datos**: descarga una copia JSON o importa una anterior.

## Pasar datos de la versión anterior (localStorage)
Si ya tenías préstamos en la versión de un solo archivo, abre esa versión, abre la consola del
navegador (F12) y ejecuta `copy(localStorage.getItem("mcp_db"))`; pega el resultado en un archivo
`respaldo.json` y súbelo en **Perfil → Importar respaldo**.

## Notas
- Las contraseñas las gestiona Supabase Auth (no se guardan en tu código ni en tus tablas).
- Las preguntas de seguridad y el código de recuperación de la versión anterior se reemplazaron por
  recuperación por correo.
- Los recordatorios del navegador siguen funcionando solo con la página abierta.
