import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";

// Buscar el producto que se tiene en la mano, para capturarlo.
//
// NO se reusa /api/products: ese trae los 2,307 productos con sus fotos y sus variantes
// en una sola respuesta, y aquí se escribe letra por letra mientras alguien saca cosas de
// una caja. Esto devuelve lo mínimo y como mucho 20 renglones.
//
// El 87% de los productos tiene código de barras (2,005 de 2,307), así que escanear es el
// camino rápido: un código completo contesta UN producto y la pantalla salta directo a
// los campos. También se busca por el código de la variante, que casi todas tienen
// (670 de 701).

const CAMPOS = "id, name, category, barcode, cost, price, stock, " +
  "product_variants (id, name, option_type, barcode, cost, price, stock)";

export async function GET(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  const params = new URL(req.url).searchParams;

  // La lista de categorías, para dar de alta un producto nuevo sin salirse de aquí.
  // No se reusa /api/panel/categories: esa es solo de admin y trae el catálogo web
  // entero, y aquí también capturan Gaby y Dennis.
  if (params.get("categorias")) {
    const { data } = await supabase
      .from("products").select("category").not("category", "is", null).limit(5000);
    // 429 productos traen la categoría con un espacio al final, y eso parte una
    // categoría en dos. Se limpian al leerlas para que la lista no salga duplicada.
    const vistas = new Map();
    for (const r of data || []) {
      const limpia = String(r.category || "").trim();
      if (limpia) vistas.set(limpia.toUpperCase(), limpia);
    }
    return Response.json({ categorias: [...vistas.values()].sort((a, b) => a.localeCompare(b, "es")) });
  }

  const q = (params.get("q") || "").trim();
  if (q.length < 2) return Response.json({ productos: [], porCodigo: null });

  // 1. ¿Es un código de barras, tal cual? Un escáner teclea el código y da Enter.
  const { data: exacto } = await supabase.from("products").select(CAMPOS).eq("barcode", q).limit(1);
  if (exacto && exacto.length > 0) {
    return Response.json({ productos: exacto, porCodigo: { producto: exacto[0].id, variante: null } });
  }

  // 2. ¿El código de una variante? Entonces además hay que saber CUÁL variante, para no
  //    hacer escoger el color de algo que ya se escaneó.
  const { data: porVariante } = await supabase
    .from("product_variants").select("id, product_id").eq("barcode", q).limit(1);
  if (porVariante && porVariante.length > 0) {
    const { data: padre } = await supabase
      .from("products").select(CAMPOS).eq("id", porVariante[0].product_id).limit(1);
    if (padre && padre.length > 0) {
      return Response.json({
        productos: padre,
        porCodigo: { producto: padre[0].id, variante: porVariante[0].id },
      });
    }
  }

  // 3. Por nombre. `%` y `,` rompen el filtro de PostgREST si van crudos.
  const limpio = q.replace(/[%,()]/g, " ").trim();
  if (!limpio) return Response.json({ productos: [], porCodigo: null });
  const { data, error } = await supabase
    .from("products").select(CAMPOS)
    .ilike("name", `%${limpio}%`)
    .order("name", { ascending: true })
    .limit(20);

  if (error) return Response.json({ message: error.message }, { status: 500 });
  return Response.json({ productos: data || [], porCodigo: null });
}
