// Mide la consulta del Dashboard contra producción: la vieja contra la nueva.
//
// La vieja pedía `*` y TODAS las ventas; la nueva nombra sus columnas y recorta el
// periodo en la base. Esto le pega a Supabase igual que la API, con los mismos joins,
// para que el número sea el de verdad y no el de la consulta pelada —que en la base
// tarda menos de un milisegundo: lo que pesaba eran los joins y los megas de regreso—.
//
// Uso: node --env-file=.env.local scripts/medir-analytics.mjs
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const VIEJO = `
  *,
  clients ( id, name, instagram ),
  sale_items ( quantity, unit_price, costo_unitario, products ( id, name, cost ) ),
  payments ( amount, created_at )
`;

const NUEVO = `
  id, created_at, total, status, down_payment,
  clients ( id, name, instagram ),
  sale_items ( quantity, unit_price, costo_unitario, products ( id, name, cost ) ),
  payments ( amount, created_at )
`;

async function medir(nombre, campos, desde) {
  const t = Date.now();
  const filas = [];
  let from = 0;
  while (true) {
    let q = supabase.from("sales").select(campos);
    if (desde) q = q.gte("created_at", desde);
    const { data, error } = await q
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    filas.push(...data);
    if (data.length < 1000) break;
    from += 1000;
  }
  const ms = Date.now() - t;
  const mb = Buffer.byteLength(JSON.stringify(filas)) / 1024 / 1024;
  console.log(`${nombre}: ${(ms / 1000).toFixed(2)} s · ${mb.toFixed(2)} MB · ${filas.length} ventas`);
  return { ms, mb, filas: filas.length };
}

const desde = new Date();
desde.setDate(desde.getDate() - 32);
desde.setHours(0, 0, 0, 0);

const antes = await medir("ANTES  (todo, select *)", VIEJO, null);
const despues = await medir("AHORA  (32 días, columnas)", NUEVO, desde.toISOString());

console.log(
  `\nMejora: ${(antes.ms / despues.ms).toFixed(1)}× más rápido · ` +
    `${(100 - (despues.mb / antes.mb) * 100).toFixed(0)}% menos datos`
);
