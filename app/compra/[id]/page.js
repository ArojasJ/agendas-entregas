"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { precioWeb } from "@/lib/precioWeb";

function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-MX", {
    day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function formatDateShort(iso) {
  if (!iso) return "—";
  return new Date(iso + "T12:00:00").toLocaleDateString("es-MX", {
    day: "numeric", month: "long", year: "numeric",
  });
}

export default function CompraPage() {
  const { id } = useParams();
  const [sale, setSale] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [resultadoPago, setResultadoPago] = useState(null);
  const [reintentos, setReintentos] = useState(0);

  useEffect(() => {
    // Se lee de window y no con useSearchParams para no envolver la página en Suspense
    const pago = new URLSearchParams(window.location.search).get("pago");
    if (pago) {
      setResultadoPago(pago);
      // El pago salió bien: el carrito ya no sirve
      if (pago === "ok") {
        try { localStorage.removeItem("noreste_cart_v2"); } catch {}
      }
    }
  }, []);

  useEffect(() => {
    if (!id) return;
    fetch(`/api/public/sale/${id}`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(data => setSale(data.sale))
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false));
  }, [id]);

  // MercadoPago nos regresa en el instante en que aprueba el pago, pero quien marca la
  // venta pagada es su aviso al servidor, y eso tarda: medido, medio minuto. En ese hueco
  // la clienta veía "¡Pago recibido!" en verde y debajo el estado todavía sin pagar.
  //
  // Antes casi no pasaba porque había que ver un link en letra chica y darle clic. Con el
  // regreso automático el hueco es seguro, así que se vuelve a preguntar hasta que entre
  // el aviso. Se para a los 20 segundos: si para entonces no llegó, el recibo se enseña
  // como esté en vez de dejarla girando para siempre.
  useEffect(() => {
    if (resultadoPago !== "ok" || !sale || sale.status === "paid" || reintentos >= 10) return;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/public/sale/${id}`);
        if (r.ok) {
          const data = await r.json();
          if (data.sale) setSale(data.sale);
        }
      } catch {}
      setReintentos((n) => n + 1);
    }, 2000);
    return () => clearTimeout(t);
  }, [resultadoPago, sale, reintentos, id]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (notFound || !sale) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 px-6 text-center">
        <p className="text-5xl mb-4">🔍</p>
        <h1 className="text-xl font-black text-slate-800 mb-2">Compra no encontrada</h1>
        <p className="text-slate-500 text-sm">El link puede haber expirado o ser incorrecto.</p>
      </div>
    );
  }

  // Esta pantalla la abre la CLIENTA, así que enseña lo que ELLA pagó, no lo que se
  // registró. En un pedido pagado en línea son dos números distintos a propósito: ella
  // pagó el precio del catálogo web y al negocio le llegó el del sistema, porque la
  // diferencia se la quedó MercadoPago. Un recibo que dice $450 cuando su banco dice
  // $474 es un reclamo seguro. Ver lib/precioWeb.js.
  //
  // `expires_at` es la marca de que se cobró en línea: solo lo escribe checkout-pago.
  // Un pedido del catálogo que se cobró por transferencia no lo tiene, y ese sí se
  // enseña al precio del sistema, que es justo lo que la clienta depositó.
  const cobradoEnLinea = !!sale.expires_at;
  const precioDe = (i) => (cobradoEnLinea ? precioWeb(i.unit_price) : Number(i.unit_price));
  const totalMostrado = cobradoEnLinea
    ? (sale.sale_items || []).reduce((acc, i) => acc + precioDe(i) * Number(i.quantity), 0)
    : Number(sale.total || 0);

  const totalAbonos = (sale.payments || []).reduce((s, p) => s + Number(p.amount), 0);
  const isCatalog = sale.status === "catalog_pending" || sale.status === "catalog_viewed";
  const isCredit = sale.status === "credit";
  const isPaid = sale.status === "paid";
  const isCancelled = sale.status === "cancelled";

  const totalPagado = isCatalog
    ? 0
    : cobradoEnLinea && isPaid
      ? totalMostrado
      : Number(sale.down_payment || 0) + totalAbonos;
  const deuda = isPaid ? 0 : Math.max(0, totalMostrado - totalPagado);

  // Lo ya entregado no se agenda otra vez. Y una compra entregada completa no tiene por
  // qué seguir enseñándole a la clienta un botón para agendar lo que ya recibió.
  const faltaPorEntregar = (sale.sale_items || []).some((i) => i.delivery_status !== "delivered");

  const clientName = sale.clients?.name || "—";
  const clientIg = sale.clients?.instagram
    ? `@${sale.clients.instagram.replace(/^@/, "")}`
    : null;

  // Acabamos de volver del pago aprobado y el aviso de MercadoPago todavía no entra.
  //
  // Se acaba cuando se acaban los reintentos. Si pasados los 20 segundos el aviso no
  // llegó, algo falló de verdad y la clienta tiene que ver su estado real: dejarla con
  // "Confirmando…" para siempre —o peor, si vuelve mañana con el mismo link— le
  // escondería que su pedido no quedó.
  const confirmando = resultadoPago === "ok" && !isPaid && !isCancelled && reintentos < 10;

  const statusInfo = isCancelled
    ? { label: "Cancelado", color: "bg-red-100 text-red-700 border-red-200" }
    : isPaid
    ? { label: "✓ Pagado", color: "bg-emerald-100 text-emerald-700 border-emerald-200" }
    : confirmando
    ? { label: "Confirmando tu pago…", color: "bg-emerald-50 text-emerald-700 border-emerald-200" }
    : isCatalog
    ? { label: "Apartado — pendiente de confirmar", color: "bg-amber-100 text-amber-700 border-amber-200" }
    : isCredit
    ? { label: "Crédito — pago pendiente", color: "bg-sky-100 text-sky-700 border-sky-200" }
    // Nunca el estado en crudo: a la clienta le salía "pending_payment" en la cara.
    : { label: "Pendiente", color: "bg-slate-100 text-slate-600 border-slate-200" };

  return (
    <div
      className="min-h-screen bg-slate-50"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="max-w-lg mx-auto px-4 py-8">

        {/* Header */}
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-14 h-14 bg-emerald-500 rounded-2xl mb-3 shadow-lg shadow-emerald-500/30">
            <span className="text-2xl">🛍️</span>
          </div>
          <h1 className="text-2xl font-black text-slate-900">Resumen de tu Compra</h1>
          <p className="text-sm text-slate-400 mt-1">{formatDate(sale.created_at)}</p>
        </div>

        {resultadoPago && (
          <div className={`rounded-2xl border p-4 mb-5 text-center ${
            resultadoPago === "ok"
              ? "bg-emerald-50 border-emerald-200"
              : resultadoPago === "pendiente"
              ? "bg-amber-50 border-amber-200"
              : "bg-red-50 border-red-200"
          }`}>
            <p className="text-3xl mb-1">
              {resultadoPago === "ok" ? "✅" : resultadoPago === "pendiente" ? "⏳" : "❌"}
            </p>
            <p className={`font-black text-sm ${
              resultadoPago === "ok" ? "text-emerald-800"
                : resultadoPago === "pendiente" ? "text-amber-800" : "text-red-800"
            }`}>
              {resultadoPago === "ok" ? "¡Pago recibido!"
                : resultadoPago === "pendiente" ? "Tu pago se está procesando"
                : "El pago no se completó"}
            </p>
            <p className={`text-xs mt-1 leading-relaxed ${
              resultadoPago === "ok" ? "text-emerald-700"
                : resultadoPago === "pendiente" ? "text-amber-700" : "text-red-700"
            }`}>
              {resultadoPago === "ok"
                ? "Ya puedes agendar la entrega de tus productos."
                : resultadoPago === "pendiente"
                ? "En cuanto se confirme te avisamos. Puede tardar unos minutos."
                : "Tus productos volvieron a estar disponibles. Si quieres, inténtalo otra vez desde el catálogo."}
            </p>
          </div>
        )}

        {/* Estado */}
        <div className={`flex items-center justify-center mb-5`}>
          <span className={`text-sm font-black px-4 py-1.5 rounded-full border ${statusInfo.color}`}>
            {statusInfo.label}
          </span>
        </div>

        {/* Cliente */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 mb-4 flex items-center gap-3">
          <div className="w-10 h-10 bg-slate-100 rounded-xl flex items-center justify-center text-lg shrink-0">
            👤
          </div>
          <div>
            <p className="font-black text-slate-900">{clientName}</p>
            {clientIg && <p className="text-sm text-slate-400">{clientIg}</p>}
          </div>
        </div>

        {/* Productos */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden mb-4">
          <div className="px-4 py-3 border-b border-slate-100">
            <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Productos</p>
          </div>
          <div className="divide-y divide-slate-100">
            {(sale.sale_items || []).map((item, idx) => {
              const isDelivered = item.delivery_status === "delivered";
              return (
                <div key={idx} className="flex items-center gap-3 px-4 py-3">
                  {item.products?.image_url ? (
                    <img
                      src={item.products.image_url}
                      alt={item.products?.name}
                      className="w-12 h-12 rounded-xl object-cover bg-slate-100 shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center text-xl shrink-0">
                      📦
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-slate-900 text-sm leading-tight">
                      {item.products?.name || "Producto"}
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {item.quantity} {item.quantity === 1 ? "unidad" : "unidades"} · ${precioDe(item).toFixed(2)} c/u
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-black text-slate-900 text-sm">
                      ${(precioDe(item) * Number(item.quantity)).toFixed(2)}
                    </p>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                      isDelivered
                        ? "bg-emerald-50 text-emerald-600"
                        : "bg-amber-50 text-amber-600"
                    }`}>
                      {isDelivered ? "✓ Entregado" : "Pendiente"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Resumen de pago */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden mb-4">
          <div className="px-4 py-3 border-b border-slate-100">
            <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Resumen de Pago</p>
          </div>
          <div className="px-4 py-3 space-y-2.5">
            <div className="flex justify-between text-sm">
              <span className="text-slate-500">Total de la compra</span>
              <span className="font-black text-slate-900">${totalMostrado.toFixed(2)}</span>
            </div>
            {Number(sale.discount || 0) > 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Descuento</span>
                <span className="font-bold text-emerald-600">-${Number(sale.discount).toFixed(2)}</span>
              </div>
            )}
            {!isCatalog && !cobradoEnLinea && Number(sale.down_payment || 0) > 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Enganche</span>
                <span className="font-bold text-emerald-600">${Number(sale.down_payment).toFixed(2)}</span>
              </div>
            )}
            {!cobradoEnLinea && (sale.payments || []).map((p, idx) => (
              <div key={idx} className="flex justify-between text-sm">
                <span className="text-slate-500">
                  Abono {idx + 1}
                  <span className="text-slate-400 text-xs ml-1">
                    ({new Date(p.created_at).toLocaleDateString("es-MX", { day: "numeric", month: "short" })})
                  </span>
                </span>
                <span className="font-bold text-emerald-600">${Number(p.amount).toFixed(2)}</span>
              </div>
            ))}
            <div className="border-t border-slate-100 pt-2.5 flex justify-between">
              <span className="text-sm font-bold text-slate-700">Total pagado</span>
              {/* Mientras entra el aviso de MercadoPago no hay número honesto que poner:
                  el cobro ya se aprobó pero el sistema todavía no lo registra. Poner $0
                  —y debajo el total como saldo pendiente— le diría a una clienta que acaba
                  de pagar que sigue debiendo. */}
              <span className="font-black text-emerald-600">
                {confirmando ? "Confirmando…" : `$${totalPagado.toFixed(2)}`}
              </span>
            </div>
            {deuda > 0 && !confirmando && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 flex justify-between items-center">
                <span className="text-sm font-black text-amber-700">Saldo pendiente</span>
                <span className="font-black text-xl text-amber-700">${deuda.toFixed(2)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Fecha límite de pago */}
        {(isCredit || isCatalog) && sale.due_date && !isCancelled && (
          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 mb-4 flex items-center gap-3">
            <span className="text-2xl">📅</span>
            <div>
              <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Fecha límite de pago</p>
              <p className="font-black text-slate-900">{formatDateShort(sale.due_date)}</p>
            </div>
          </div>
        )}


        {/* Cómo recibe su compra.
            Quien paga en línea no habló con nadie: nadie le dijo por teléfono cómo le va a
            llegar su producto. Si no se le dice AQUÍ que tiene que agendar, se queda
            esperando un paquete que no va a salir, porque del otro lado nadie sabe a dónde
            mandarlo. Por eso el paso que falta se dice con todas sus letras.
            Las formas de entrega NO se enumeran aquí: la bodega se abre y se cierra según
            el día, y una lista aquí se queda vieja y le promete a la clienta algo que al
            llegar a /agendar no existe. Que las enseñe la pantalla que sí las sabe. */}
        {faltaPorEntregar && (isPaid || confirmando) && !isCancelled && (
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden mb-4">
            <div className="px-4 py-3 border-b border-slate-100">
              <p className="text-xs font-black text-slate-400 uppercase tracking-widest">¿Y ahora cómo lo recibo?</p>
            </div>
            <div className="px-4 py-4">
              <div className="space-y-3 mb-4">
                <div className="flex gap-3">
                  <span className="shrink-0 w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-black flex items-center justify-center">1</span>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    <span className="font-black text-slate-900">Ya está guardado a tu nombre.</span>{" "}
                    Lo apartamos en cuanto se confirmó tu pago.
                  </p>
                </div>
                <div className="flex gap-3">
                  <span className="shrink-0 w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-black flex items-center justify-center">2</span>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    <span className="font-black text-slate-900">Agenda tu entrega.</span>{" "}
                    Ahí eliges el día y la forma de recibirlo.
                  </p>
                </div>
                <div className="flex gap-3">
                  <span className="shrink-0 w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-black flex items-center justify-center">3</span>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    <span className="font-black text-slate-900">Listo.</span>{" "}
                    En cuanto agendes te confirmamos ahí mismo.
                  </p>
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 mb-4">
                <p className="text-xs text-amber-800 leading-relaxed">
                  <span className="font-black">Tu compra no sale sola:</span> hasta que agendes,
                  tu producto se queda guardado esperándote.
                </p>
              </div>

              <a
                href={`/agendar?compra=${sale.id}`}
                className="block w-full text-center bg-slate-900 text-white font-black text-sm py-4 rounded-2xl shadow-lg active:scale-[0.98] transition-transform"
              >
                📅 Agendar mi entrega
              </a>
              <p className="text-center text-xs text-slate-400 mt-2.5">
                Tus datos ya van llenos. Solo eliges el día y, si es a domicilio, tu dirección.
              </p>
            </div>
          </div>
        )}

        {/* Footer */}
        <p className="text-center text-xs text-slate-400 pb-6">
          Este es un resumen de tu compra. Para cualquier duda contáctanos.
        </p>

      </div>
    </div>
  );
}
