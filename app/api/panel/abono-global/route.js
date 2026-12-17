import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";
import { loQueDebeLaVenta } from "@/lib/deuda";

export const dynamic = "force-dynamic";

// Abonar a VARIAS compras de un jalón.
//
// "Tiene 3 compras, en una debe 100, en otra 100 y en otra 100. Te tienes que meter a
// cada una en específico, abonarle los 100 pesos que deben cada una." Por eso existe
// esto: la clienta llega y paga 300, y aquí se registran los tres abonos.
//
// El reparto lo arma la pantalla —cuando el abono alcanza para todo se reparte solo, y
// cuando no, lo decide una persona— pero **lo que manda el navegador no se toma como
// verdad**: aquí se vuelve a leer la deuda de la base y se compara. Entre que se pinta
// la pantalla y se le da Guardar, la clienta pudo haber abonado por otro lado, y un
// abono de más no se puede deshacer con un botón: **no existe el saldo a favor**.
export async function POST(req) {
  const session = getPanelSession(req);
  if (!session || !["admin", "worker"].includes(session.role)) {
    return Response.json({ message: "No autorizado" }, { status: 403 });
  }

  let reparto;
  try {
    ({ reparto } = await req.json());
  } catch {
    return Response.json({ message: "No se entendió la petición" }, { status: 400 });
  }

  const renglones = (reparto || [])
    .map((r) => ({ sale_id: r.sale_id, amount: Math.round(Number(r.amount) * 100) / 100 }))
    .filter((r) => r.sale_id && Number.isFinite(r.amount) && r.amount > 0);

  if (renglones.length === 0) {
    return Response.json({ message: "No hay nada que abonar" }, { status: 400 });
  }

  // Una compra no puede venir dos veces: si viniera, cada mitad pasaría el filtro de
  // "no es más de lo que debe" por separado y juntas se pasarían del total.
  const vistas = new Set();
  for (const r of renglones) {
    if (vistas.has(r.sale_id)) {
      return Response.json({ message: "Una misma compra viene repetida en el reparto" }, { status: 400 });
    }
    vistas.add(r.sale_id);
  }

  const { data: ventas, error: errVentas } = await supabase
    .from("sales")
    .select("id, total, down_payment, status, client_id, payments ( amount )")
    .in("id", renglones.map((r) => r.sale_id));

  if (errVentas) {
    console.error("Error al releer las compras:", errVentas);
    return Response.json({ message: "No se pudieron leer las compras" }, { status: 500 });
  }

  const porId = new Map((ventas || []).map((v) => [v.id, v]));
  for (const r of renglones) {
    const venta = porId.get(r.sale_id);
    if (!venta) {
      return Response.json({ message: "Una de las compras ya no existe" }, { status: 409 });
    }
    const debe = loQueDebeLaVenta(venta);
    if (r.amount > debe) {
      return Response.json({
        message: debe > 0
          ? `Una compra ya solo debe $${debe} y se le quisieron abonar $${r.amount}. Vuelve a abrir el expediente: alguien más pudo haber cobrado.`
          : `Una compra ya está liquidada. Vuelve a abrir el expediente: alguien más pudo haber cobrado.`,
      }, { status: 409 });
    }
  }

  // Todas de una, para no dejar la mitad de los abonos puestos si algo falla a medias.
  const { data: puestos, error: errAbonos } = await supabase
    .from("payments")
    .insert(renglones.map((r) => ({ sale_id: r.sale_id, amount: r.amount })))
    .select("id, sale_id, amount");

  if (errAbonos) {
    console.error("Error al registrar los abonos:", errAbonos);
    return Response.json({ message: "No se pudieron registrar los abonos" }, { status: 500 });
  }

  // Y liquidar las que ya quedaron cubiertas. Se vuelve a leer en vez de sumar lo de
  // arriba: así la decisión de dar una venta por pagada la toma el estado real.
  const liquidadas = [];
  for (const r of renglones) {
    const { data: v } = await supabase
      .from("sales")
      .select("id, total, down_payment, status, payments ( amount )")
      .eq("id", r.sale_id)
      .single();
    if (!v) continue;
    if (loQueDebeLaVenta(v) <= 0 && v.status !== "paid") {
      await supabase.from("sales").update({ status: "paid" }).eq("id", r.sale_id);
      liquidadas.push(r.sale_id);
    }
  }

  const total = Math.round(renglones.reduce((s, r) => s + r.amount, 0) * 100) / 100;
  return Response.json({
    ok: true,
    total,
    abonos: (puestos || []).length,
    liquidadas: liquidadas.length,
  });
}
