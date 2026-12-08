import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";
import { costoEnPesos, costoEnDolares, TAX } from "@/lib/registroCompras";
import { leerCifra, leerPiezas } from "@/lib/cifras";

// Registro de compras: la vuelta a Estados Unidos.
//
// Capturan varias personas en varias computadoras a la vez, así que nada de leer el stock
// aquí y escribirlo después: la suma la hace `registrar_compra_item()` en la base, de un
// solo golpe. Ver migrations/2026-12-07-registro-de-compras.sql.

const quien = (s) => s.displayName || s.username || null;

async function cargarVuelta(id) {
  const { data: compra } = await supabase.from("compras").select("*").eq("id", id).single();
  if (!compra) return null;
  const { data: items } = await supabase
    .from("compra_items").select("*").eq("compra_id", id).order("created_at", { ascending: false });
  const { data: tickets } = await supabase
    .from("compra_tickets").select("*").eq("compra_id", id).order("created_at", { ascending: true });
  return { ...compra, items: items || [], tickets: tickets || [] };
}

// GET: la vuelta abierta (si hay) y el historial de las cerradas.
export async function GET(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (id) {
    const vuelta = await cargarVuelta(id);
    if (!vuelta) return Response.json({ message: "Esa vuelta no existe" }, { status: 404 });
    return Response.json({ vuelta });
  }

  const { data: abierta } = await supabase
    .from("compras").select("id").eq("estado", "abierta").maybeSingle();

  const { data: historial } = await supabase
    .from("compras").select("*").eq("estado", "cerrada")
    .order("cerrada_at", { ascending: false }).limit(30);

  return Response.json({
    vuelta: abierta ? await cargarVuelta(abierta.id) : null,
    historial: historial || [],
  });
}

// POST: abrir la vuelta, capturar un renglón, agregar un ticket.
export async function POST(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const { accion } = body;

  // ── Abrir la vuelta ────────────────────────────────────────────────────────────────
  if (accion === "abrir") {
    const tipoCambio = leerCifra(body.tipo_cambio);
    const tax = body.tax === undefined ? TAX : leerCifra(body.tax);
    if (tipoCambio === null || tipoCambio <= 0)
      return Response.json({ message: "Falta decir a cuánto salió el dólar." }, { status: 400 });
    if (tax === null || tax < 0)
      return Response.json({ message: "El tax no se entendió." }, { status: 400 });

    const { data, error } = await supabase.from("compras").insert([{
      nombre: String(body.nombre || "").trim() || "Vuelta sin nombre",
      tipo_cambio: tipoCambio,
      tax,
      abierta_por: quien(session),
    }]).select().single();

    // La base solo deja UNA vuelta abierta a la vez. Si alguien más la abrió primero,
    // no es un error: es que ya hay a dónde capturar.
    if (error) {
      const { data: yaHabia } = await supabase
        .from("compras").select("id").eq("estado", "abierta").maybeSingle();
      if (yaHabia) {
        return Response.json({
          message: "Ya hay una vuelta abierta; te metí a esa.",
          vuelta: await cargarVuelta(yaHabia.id),
        });
      }
      return Response.json({ message: "No se pudo abrir: " + error.message }, { status: 500 });
    }
    return Response.json({ vuelta: await cargarVuelta(data.id) });
  }

  // ── Capturar un renglón ────────────────────────────────────────────────────────────
  if (accion === "capturar") {
    const { compra_id, variant_id, nombre, es_nuevo } = body;
    let { product_id } = body;
    if (!compra_id) return Response.json({ message: "Falta la vuelta" }, { status: 400 });

    const { data: compra } = await supabase
      .from("compras").select("*").eq("id", compra_id).single();
    if (!compra) return Response.json({ message: "Esa vuelta no existe" }, { status: 404 });
    if (compra.estado !== "abierta")
      return Response.json({ message: "La vuelta ya se cerró." }, { status: 409 });

    // Toda cantidad que escribe una persona pasa por leerCifra: "$20" no es 20 para
    // Number(), es NaN, y `|| 0` lo vuelve un cero silencioso. Ver lib/cifras.js.
    const piezas = leerPiezas(body.cantidad);
    const usd = leerCifra(body.costo_usd);
    const precio = body.precio === undefined || body.precio === null || body.precio === ""
      ? null : leerCifra(body.precio);

    if (usd === null) return Response.json({ message: "El costo en dólares no se entendió." }, { status: 400 });
    if (piezas === null || piezas <= 0) return Response.json({ message: "Las piezas no se entendieron." }, { status: 400 });
    if (body.precio !== undefined && body.precio !== null && body.precio !== "" && precio === null)
      return Response.json({ message: "El precio de venta no se entendió." }, { status: 400 });

    const costoMxn = costoEnPesos({ usd, tipoCambio: compra.tipo_cambio, tax: compra.tax });
    const costoUsdConTax = costoEnDolares({ usd, tax: compra.tax });
    if (costoMxn === null || costoUsdConTax === null)
      return Response.json({ message: "No se pudo sacar el costo." }, { status: 400 });

    // Producto nuevo: se da de alta aquí mismo. Mandar a quien está sacando cosas de una
    // caja a otra pantalla a crearlo y luego a regresar es donde se rompe la captura.
    // Nace con stock CERO: las piezas se las suma registrar_compra_item(), para que haya
    // un solo lugar que mueva el stock y la cuenta no se duplique.
    if (!product_id) {
      const nombreNuevo = String(nombre || "").trim();
      if (!nombreNuevo)
        return Response.json({ message: "Un producto nuevo necesita nombre." }, { status: 400 });

      const codigo = String(body.barcode || "").trim() || null;
      if (codigo) {
        const { data: ocupado } = await supabase
          .from("products").select("id, name").eq("barcode", codigo).maybeSingle();
        if (ocupado)
          return Response.json({
            message: `Ese código de barras ya es de "${ocupado.name}". ¿Es el mismo producto?`,
          }, { status: 409 });
      }

      const { data: creado, error: errAlta } = await supabase.from("products").insert([{
        name: nombreNuevo,
        // La categoría viene con espacios al final en 429 productos de la base y eso
        // parte una categoría en dos. Aquí entra limpia.
        category: String(body.category || "").trim() || "General",
        barcode: codigo,
        stock: 0,
        cost: costoMxn,
        price: precio ?? 0,
        created_by_staff_id: session.staffId || null,
      }]).select().single();

      if (errAlta)
        return Response.json({ message: "No se pudo crear el producto: " + errAlta.message }, { status: 500 });
      product_id = creado.id;
    }

    // Una sola llamada: guarda el renglón, actualiza costo y precio, y SUMA el stock.
    const { data, error } = await supabase.rpc("registrar_compra_item", {
      p_compra_id: compra_id,
      p_product_id: product_id,
      p_variant_id: variant_id || null,
      p_nombre: String(nombre || "").trim() || "producto",
      p_es_nuevo: !!es_nuevo || !body.product_id,
      p_cantidad: piezas,
      p_costo_usd: usd,
      p_costo_usd_con_tax: costoUsdConTax,
      p_costo_mxn: costoMxn,
      p_precio: precio,
      p_quien: quien(session),
    });

    if (error) return Response.json({ message: error.message }, { status: 400 });
    return Response.json({ item: data, vuelta: await cargarVuelta(compra_id) });
  }

  // ── Agregar un ticket ──────────────────────────────────────────────────────────────
  if (accion === "ticket") {
    const monto = leerCifra(body.monto_usd);
    if (!body.compra_id) return Response.json({ message: "Falta la vuelta" }, { status: 400 });
    if (monto === null || monto < 0)
      return Response.json({ message: "El total del ticket no se entendió." }, { status: 400 });

    const { error } = await supabase.from("compra_tickets").insert([{
      compra_id: body.compra_id,
      tienda: String(body.tienda || "").trim() || null,
      monto_usd: monto,
    }]);
    if (error) return Response.json({ message: error.message }, { status: 500 });
    return Response.json({ vuelta: await cargarVuelta(body.compra_id) });
  }

  return Response.json({ message: "Acción desconocida" }, { status: 400 });
}

// PATCH: cerrar la vuelta.
export async function PATCH(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });
  if (session.role !== "admin")
    return Response.json({ message: "Solo el admin cierra una vuelta." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  if (!body.id) return Response.json({ message: "Falta la vuelta" }, { status: 400 });

  const { error } = await supabase.from("compras").update({
    estado: "cerrada",
    cerrada_at: new Date().toISOString(),
    cerrada_por: quien(session),
    motivo: String(body.motivo || "").trim() || null,
    notas: String(body.notas || "").trim() || null,
  }).eq("id", body.id).eq("estado", "abierta");

  if (error) return Response.json({ message: error.message }, { status: 500 });
  return Response.json({ vuelta: await cargarVuelta(body.id) });
}

// DELETE: deshacer un renglón recién capturado, devolviéndole el stock.
export async function DELETE(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const itemId = searchParams.get("item");
  const ticketId = searchParams.get("ticket");

  if (ticketId) {
    const { error } = await supabase.from("compra_tickets").delete().eq("id", ticketId);
    if (error) return Response.json({ message: error.message }, { status: 500 });
    return Response.json({ ok: true });
  }

  if (!itemId) return Response.json({ message: "Falta el renglón" }, { status: 400 });
  const { error } = await supabase.rpc("deshacer_compra_item", { p_item_id: itemId });
  if (error) return Response.json({ message: error.message }, { status: 400 });
  return Response.json({ ok: true });
}

// PUT: descartar la vuelta entera, deshaciendo TODO lo que tocó.
//
// No es un borrar. Capturar le suma stock de verdad a productos de verdad y les reescribe
// el costo: borrar nada más el registro dejaría mercancía fantasma en el inventario y el
// costo viejo perdido. `descartar_compra()` va renglón por renglón del más nuevo al más
// viejo devolviendo piezas y costos, y se lleva los productos que nacieron en la vuelta
// si nadie alcanzó a venderlos.
//
// Solo admin, porque deshace de un golpe lo que capturaron tres personas.
export async function PUT(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });
  if (session.role !== "admin")
    return Response.json({ message: "Solo el admin puede descartar una vuelta." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  if (body.accion !== "descartar")
    return Response.json({ message: "Acción desconocida" }, { status: 400 });
  if (!body.id) return Response.json({ message: "Falta la vuelta" }, { status: 400 });

  const { data: compra } = await supabase
    .from("compras").select("nombre, estado").eq("id", body.id).single();
  if (!compra) return Response.json({ message: "Esa vuelta no existe" }, { status: 404 });

  const { data, error } = await supabase.rpc("descartar_compra", { p_compra_id: body.id });
  if (error) return Response.json({ message: error.message }, { status: 400 });

  const r = Array.isArray(data) ? data[0] : data;
  return Response.json({
    ok: true,
    resumen: {
      nombre: compra.nombre,
      renglones: r?.renglones ?? 0,
      piezas: r?.piezas ?? 0,
      productos_borrados: r?.productos_borrados ?? 0,
    },
  });
}
