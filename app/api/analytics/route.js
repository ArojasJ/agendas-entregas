import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";

// Los datos del Dashboard.
//
// Esto se bajaba las ventas de TODA la historia del negocio —3,372 el 14 de diciembre de
// 2026, 2.92 MB, 9.4 segundos medidos contra producción— y la pantalla tiraba el 86% en
// el navegador, porque su filtro viene en "Últimos 30 días": 469 ventas. Las otras 2,903
// viajaban para nada, y entran unas 400 al mes, así que el Dashboard se iba poniendo más
// lento cada día sin que nadie tocara una línea.
//
// Ahora el periodo se recorta en la BASE. Hay dos cosas que cuidar:
//
//   · `desde` es la frontera, no el filtro fino. La pantalla vuelve a filtrar por fecha
//     local —el día del negocio no empieza a la misma hora que el UTC de la base—, así
//     que aquí se manda un poco de más a propósito y se deja que ella recorte.
//   · Sin `desde` se devuelve todo, que es lo que pide "Histórico completo". Esa opción
//     sigue tardando, y está bien: se escoge a mano y una vez.
//
// Las columnas también se nombran. Con `*` viajaban las 18 de `sales` y la pantalla solo
// usa cinco.

// Lo que de verdad lee app/panel/page.js. Si alguien agrega un número al Dashboard y le
// sale `undefined`, el campo se agrega AQUÍ; es más barato que volver a traerlas todas.
const CAMPOS = `
  id, created_at, total, status, down_payment,
  clients ( id, name, instagram ),
  sale_items ( quantity, unit_price, costo_unitario, products ( id, name, cost ) ),
  payments ( amount, created_at )
`;

export async function GET(req) {
  const session = getPanelSession(req);
  if (!session || session.role !== 'admin') {
    return Response.json({ message: "No autorizado (requiere admin)" }, { status: 403 });
  }

  try {
    const desde = new URL(req.url).searchParams.get("desde");

    const allSales = [];
    let from = 0;
    const pageSize = 1000;
    let fetchError = null;

    while (true) {
      let consulta = supabase.from("sales").select(CAMPOS);
      if (desde) consulta = consulta.gte("created_at", desde);

      const { data, error } = await consulta
        .order("created_at", { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) { fetchError = error; break; }
      if (!data || data.length === 0) break;
      allSales.push(...data);
      if (data.length < pageSize) break;
      from += pageSize;
    }

    if (fetchError) {
      console.error(fetchError);
      return Response.json({ message: "Error al leer analíticas." }, { status: 500 });
    }

    return Response.json({ sales: allSales });
  } catch (err) {
    console.error(err);
    return Response.json({ message: "Error en el servidor." }, { status: 500 });
  }
}
