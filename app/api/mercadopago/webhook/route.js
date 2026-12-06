import crypto from "crypto";
import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { VENTA_ESPERANDO_PAGO } from "@/lib/constants";
import { precioWeb } from "@/lib/precioWeb";
import { acomodarPedidoWebPagado } from "@/lib/ubicaciones";

export const dynamic = "force-dynamic";

// Confirmación de pago de MercadoPago.
//
// Dos candados, y el segundo es el que de verdad importa:
//
// 1. Se valida la firma del encabezado x-signature.
// 2. Nunca se cree lo que trae el aviso. Llegue de donde llegue, la orden se vuelve a
//    consultar contra la API de MercadoPago con nuestro propio token, y solo eso decide
//    si la venta se marca pagada. Así, aunque alguien falsificara un aviso, tendría que
//    controlar además la respuesta de MercadoPago para cobrarse una venta.
//
// Responde 200 incluso ante avisos que no aplican: un error haría que MercadoPago
// reintente cada 15 minutos para siempre.
export async function POST(req) {
  try {
    const url = new URL(req.url);
    const dataId = url.searchParams.get("data.id") || url.searchParams.get("id");
    const cuerpo = await req.json().catch(() => ({}));
    const recursoId = dataId || cuerpo?.data?.id;

    if (!recursoId) return Response.json({ ok: true, nota: "sin id" });

    if (!firmaValida(req, recursoId)) {
      console.warn("Webhook con firma inválida, ignorado:", recursoId);
      return Response.json({ ok: true, nota: "firma inválida" });
    }

    const orden = await consultarOrden(recursoId);
    if (!orden) return Response.json({ ok: true, nota: "orden no encontrada" });

    const ventaId = orden.external_reference;
    if (!ventaId) return Response.json({ ok: true, nota: "orden sin referencia" });

    const pagado = Number(orden.total_paid_amount || 0);
    if (pagado <= 0) {
      return Response.json({ ok: true, nota: `sin pago aún (${orden.status})` });
    }

    const { data: venta } = await supabase
      .from("sales")
      .select("id, total, status")
      .eq("id", ventaId)
      .single();

    if (!venta) return Response.json({ ok: true, nota: "venta no encontrada" });

    // Ya procesada: MercadoPago reintenta el mismo aviso, y marcarla dos veces
    // duplicaría el abono.
    if (venta.status === "paid") {
      return Response.json({ ok: true, nota: "ya estaba pagada" });
    }

    // Lo que se registra NO es lo que pagó la clienta.
    //
    // En el catálogo pagó el precio web —el del sistema con la comisión de MercadoPago
    // ya adentro—, pero al banco llega el del sistema. Apuntar los $474 que cobró
    // MercadoPago inventaría $24 de ingreso que nunca entraron a la cuenta y el estado
    // de resultados mentiría en cada venta en línea. Se registra `venta.total`, que el
    // checkout guardó al precio del sistema justo para esto. Ver lib/precioWeb.js.
    const registrado = Number(venta.total || 0);

    if (pagado + 1 < esperadoEnLinea(registrado)) {
      // No detiene el pago —rechazar un cobro real por un centavo fue justo el error
      // que costó la venta del 6 de diciembre—, pero queda anotado para revisarlo.
      console.warn(
        `Venta ${ventaId}: MercadoPago reporta $${pagado} y se esperaban ` +
          `$${esperadoEnLinea(registrado)} por una venta de $${registrado}.`
      );
    }

    // Solo avanza quien gana el cambio de estado. Si el barrido de reservas vencidas
    // corre en este instante, uno de los dos pierde y no quedan estados mezclados.
    const { data: ganada } = await supabase
      .from("sales")
      .update({ status: "paid", down_payment: registrado, payment_method: "Pedido Web" })
      .eq("id", ventaId)
      .in("status", [VENTA_ESPERANDO_PAGO, "cancelled"])
      .select("id");

    if (!ganada || ganada.length === 0) {
      return Response.json({ ok: true, nota: "otro proceso la tomó" });
    }

    // NO se inserta además un renglón en `payments`. En todo el sistema lo pagado es
    // `down_payment` MÁS los abonos (loQueDebe, el corte de caja, la ficha de la
    // clienta): apuntarlo en los dos lados contaba el dinero doble —una venta de $450
    // aparecía con $900 pagados y $450 a favor— e inflaba el corte. El punto de venta
    // hace lo mismo que aquí: una venta pagada de contado solo escribe down_payment.

    // La clienta pagó sola, a la hora que fuera, y nadie en la tienda se enteró: aquí
    // mismo se le da caja o estante y queda el recado en la Bitácora de ir a guardarlo.
    // Corre una sola vez porque el cambio de estado de arriba ya filtró los reintentos
    // de MercadoPago. Si algo falla, el pago NO se deshace: la venta queda pagada y lo
    // que se pierde es el acomodo, que se puede hacer a mano.
    let acomodo = null;
    try {
      acomodo = await acomodarPedidoWebPagado(ventaId);
    } catch (e) {
      console.error("No se pudo acomodar el pedido web " + ventaId + ":", e);
    }

    console.log(
      `Pago confirmado: venta ${ventaId} — cobrados $${pagado}, registrados $${registrado}` +
        (acomodo ? ` · ${acomodo.tipo}${acomodo.caja ? " " + acomodo.caja : ""} (${acomodo.motivo})` : "")
    );
    return Response.json({ ok: true, venta: ventaId, cobrado: pagado, registrado, acomodo });
  } catch (err) {
    console.error("Error en webhook de MercadoPago:", err);
    // 200 a propósito: si respondemos error, MercadoPago reintenta sin parar
    return Response.json({ ok: true, nota: "error registrado" });
  }
}

export async function GET() {
  return Response.json({ ok: true });
}

function firmaValida(req, recursoId) {
  const secreto = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  if (!secreto) {
    console.warn("MERCADOPAGO_WEBHOOK_SECRET sin configurar; se omite la validación de firma.");
    return true;
  }

  const firma = req.headers.get("x-signature");
  const requestId = req.headers.get("x-request-id");
  if (!firma) return false;

  const partes = Object.fromEntries(
    firma.split(",").map((p) => p.split("=").map((s) => s.trim()))
  );
  const { ts, v1 } = partes;
  if (!ts || !v1) return false;

  // MercadoPago pasa el id a MINÚSCULAS para firmar cuando trae letras, y su
  // documentación no lo dice. Su propio simulador firma con el id tal cual, así que
  // probar con el simulador decía que todo estaba bien: el 6 de diciembre un pago real
  // de $15 se rechazó por firma inválida y la venta se quedó esperando pago mientras el
  // dinero ya había salido. En producción eso es una clienta que paga y pierde su
  // pedido a los 30 minutos.
  //
  // Se aceptan las dos formas porque las dos vienen de MercadoPago. No afloja el
  // candado: siguen siendo dos resúmenes de 256 bits contra nuestra clave, y el que de
  // verdad decide es el segundo —volver a preguntarle a MercadoPago por la orden—.
  const comoLlega = String(recursoId);
  const enMinusculas = comoLlega.toLowerCase();
  const formas = enMinusculas === comoLlega ? [comoLlega] : [comoLlega, enMinusculas];

  return formas.some((id) => {
    const manifiesto = `id:${id};request-id:${requestId};ts:${ts};`;
    const esperado = crypto.createHmac("sha256", secreto).update(manifiesto).digest("hex");
    const a = Buffer.from(esperado);
    const b = Buffer.from(v1);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

// Lo que se le debió cobrar en línea a una venta registrada al precio del sistema.
// Se calcula sobre el total y no producto por producto: aquí solo sirve para avisar si
// algo no cuadra, y de todos modos la cuota fija se cobra una vez por operación.
function esperadoEnLinea(totalDelSistema) {
  return precioWeb(totalDelSistema);
}

async function consultarOrden(id) {
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!token) return null;

  // El aviso puede traer el id de la orden o el del pago; se intentan ambos.
  for (const ruta of [`/v1/orders/${id}`, `/v1/payments/${id}`]) {
    const r = await fetch(`https://api.mercadopago.com${ruta}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) continue;
    const d = await r.json();

    if (ruta.startsWith("/v1/orders")) return d;

    // Un pago trae la referencia en otro campo y el monto aprobado aparte
    return {
      external_reference: d.external_reference,
      status: d.status,
      total_paid_amount: d.status === "approved" ? d.transaction_amount : 0,
    };
  }
  return null;
}
