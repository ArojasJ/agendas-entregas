"use client";
import { useEffect, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import EditarVenta from "./EditarVenta";
import { cajasDeTexto, etiquetaDeLugar } from "@/lib/constants";
import { leerCifra, limpiarAlEscribir } from "@/lib/cifras";
import CajasTrasCancelar from "../../CajasTrasCancelar";
import ElegirUbicacion from "../../ElegirUbicacion";

export default function SaleDetailPage() {
  const router = useRouter();
  const { id } = useParams();
  const [sale, setSale] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showEdit, setShowEdit] = useState(false);
  const [panelRole, setPanelRole] = useState(null);

  // Estados del modal de pago (Catálogo)
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [paymentMode, setPaymentMode] = useState("paid"); // "paid" o "credit"
  const [downPayment, setDownPayment] = useState("");

  const [showAbonoModal, setShowAbonoModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  // Qué pasó con las cajas de la clienta al cancelar: se pregunta, no se asume.
  const [cajasTrasCancelar, setCajasTrasCancelar] = useState(null);
  // Mercancía que se quitó de la venta y sigue físicamente en una caja o el estante
  const [porSacar, setPorSacar] = useState([]);
  // Cambiar de lugar esta compra sin tener que ir a la ficha de la clienta
  const [moviendoLugar, setMoviendoLugar] = useState(false);
  const [lugarElegido, setLugarElegido] = useState(null);
  const [guardandoLugar, setGuardandoLugar] = useState(false);
  // Y mover UN producto, cuando no cabe donde está lo demás: un espejo grande con tres
  // blusas. Guarda el renglón que se está moviendo, no un booleano, porque la pregunta
  // es siempre sobre un producto concreto.
  const [moviendoProducto, setMoviendoProducto] = useState(null);
  const [lugarDelProducto, setLugarDelProducto] = useState(null);
  const [guardandoProducto, setGuardandoProducto] = useState(false);
  const [showRevertModal, setShowRevertModal] = useState(false);
  const [showDueDateModal, setShowDueDateModal] = useState(false);
  const [newDueDate, setNewDueDate] = useState("");
  const [abonoAmount, setAbonoAmount] = useState("");
  const [savingAbono, setSavingAbono] = useState(false);
  const [deletingPaymentId, setDeletingPaymentId] = useState(null);
  const [toast, setToast] = useState({ show: false, message: "", type: "success" });
  const [resyncingDelivery, setResyncingDelivery] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const handleCopyLink = () => {
    const url = `${window.location.origin}/compra/${sale.id}`;
    navigator.clipboard.writeText(url).then(() => {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2500);
    });
  };

  const showToast = (message, type = "success") => {
    setToast({ show: true, message, type });
    setTimeout(() => setToast({ show: false, message: "", type: "success" }), 4000);
  };

  useEffect(() => {
    setPanelRole(localStorage.getItem("panelRole"));
    if (id) { fetchSaleDetail(); cargarPorSacar(); }
  }, [id]);

  // Al quitar un producto de la venta, el renglón se borra pero la mercancía sigue
  // dentro de la caja. Ese pendiente se guarda en la base y no en esta pantalla:
  // quien va por ella casi nunca es quien corrigió la venta, ni el mismo día ni desde
  // el mismo aparato. También sale en la Bitácora.
  const cargarPorSacar = async () => {
    try {
      const res = await fetch(`/api/panel/pendientes-sacar?saleId=${id}`, {
        headers: { "x-panel-token": localStorage.getItem("panelToken") || "" },
      });
      if (res.ok) setPorSacar((await res.json()).pendientes || []);
    } catch {}
  };

  // Mover UN producto. `tipo: "venta"` lo vuelve a juntar con su compra, que es la
  // única salida si alguien lo movió por equivocación: sin eso quedaría marcado para
  // siempre y mover la compra entera ya no se lo llevaría.
  const guardarLugarProducto = async (tipo) => {
    if (!moviendoProducto || guardandoProducto) return;
    setGuardandoProducto(true);
    try {
      const res = await fetch("/api/panel/ubicacion", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-panel-token": localStorage.getItem("panelToken") || "" },
        body: JSON.stringify({
          itemId: moviendoProducto.id,
          tipo: tipo || lugarDelProducto?.tipo,
          caja: tipo === "venta" ? null : lugarDelProducto?.caja,
        }),
      });
      if (res.ok) {
        const nombre = moviendoProducto.products?.name || "El producto";
        setMoviendoProducto(null);
        setLugarDelProducto(null);
        showToast(
          tipo === "venta" ? `${nombre} vuelve a guardarse con el resto de la compra`
          : lugarDelProducto?.tipo === "caja" ? `${nombre} va a la caja ${lugarDelProducto.caja}`
          : `${nombre} va al estante`
        );
        fetchSaleDetail();
      } else {
        showToast((await res.json()).message || "No se pudo mover el producto", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    }
    setGuardandoProducto(false);
  };

  // Mover de lugar lo de esta compra. Antes solo se podía desde la ficha de la
  // clienta: quien está viendo la venta tenía que acordarse de que existía ese camino.
  const guardarLugar = async () => {
    if (!lugarElegido || guardandoLugar) return;
    setGuardandoLugar(true);
    try {
      const res = await fetch("/api/panel/ubicacion", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": localStorage.getItem("panelToken") || "" },
        body: JSON.stringify({
          saleIds: [sale.id, ...(lugarElegido.aMover || [])],
          tipo: lugarElegido.tipo,
          caja: lugarElegido.caja,
        }),
      });
      if (res.ok) {
        setMoviendoLugar(false);
        setLugarElegido(null);
        showToast(lugarElegido.tipo === "caja" ? `Guardado en la caja ${lugarElegido.caja}` : "Guardado en el estante");
        fetchSaleDetail();
      } else {
        showToast((await res.json()).message || "No se pudo cambiar el lugar", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    }
    setGuardandoLugar(false);
  };

  const yaLoSaque = async () => {
    const ids = porSacar.map((p) => p.id);
    if (ids.length === 0) return;
    setPorSacar([]);
    try {
      const res = await fetch("/api/panel/pendientes-sacar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": localStorage.getItem("panelToken") || "" },
        body: JSON.stringify({ ids, hecha: true }),
      });
      if (!res.ok) {
        showToast("No se pudo guardar; el pendiente sigue ahí", "error");
        cargarPorSacar();
      }
    } catch {
      showToast("Sin conexión; el pendiente sigue ahí", "error");
      cargarPorSacar();
    }
  };

  const fetchSaleDetail = async () => {
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/sales/${id}`, {
        headers: { "x-panel-token": token },
      });
      if (res.ok) {
        const data = await res.json();
        
        if (data.sale && data.sale.status === "catalog_pending") {
          await fetch(`/api/sales/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "x-panel-token": token },
            body: JSON.stringify({ status: "catalog_viewed" })
          });
          data.sale.status = "catalog_viewed";
        }

        setSale(data.sale);
        // Cargar bookings para detectar intentos fallidos por item
        const bRes = await fetch("/api/bookings", { headers: { "x-panel-token": token } });
        if (bRes.ok) {
          const bData = await bRes.json();
          setBookings(bData.bookings || []);
        }
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <div className="p-10 text-center opacity-50">Cargando detalles de la venta...</div>;
  }

  if (!sale) {
    return (
      <div className="p-10 text-center">
        <h1 className="text-2xl font-bold mb-4">Venta no encontrada</h1>
        <button onClick={() => router.back()} className="px-4 py-2 bg-slate-100 rounded-xl text-slate-700">Regresar</button>
      </div>
    );
  }

  const date = new Date(sale.created_at).toLocaleString("es-MX", {
    day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit"
  });

  // Detectar items pendientes y buscar la entrega "entregado" vinculada
  const pendingDeliveryItems = (sale.sale_items || []).filter(it => it.delivery_status !== "delivered");
  const clientIg = (sale.clients?.instagram || "").trim().replace(/^@/, "").toLowerCase();
  const matchingDeliveredBooking = pendingDeliveryItems.length > 0
    ? bookings.find(bk => {
        if (bk.delivery_status !== "entregado") return false;
        let ids = bk.sale_item_ids || [];
        if (typeof ids === "string") { try { ids = JSON.parse(ids); } catch (e) { ids = []; } }
        if (Array.isArray(ids) && ids.length > 0) {
          return pendingDeliveryItems.some(it => ids.includes(it.id));
        }
        const bkIg = (bk.instagram || "").trim().replace(/^@/, "").toLowerCase();
        return clientIg && bkIg === clientIg;
      })
    : null;

  const handleResyncDelivery = async () => {
    if (!matchingDeliveredBooking) return;
    setResyncingDelivery(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch("/api/bookings/update-delivery", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ id: matchingDeliveredBooking.id, deliveryStatus: "entregado", saleId: sale.id }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message || "Sincronización completada", "success");
        fetchSaleDetail();
      } else {
        showToast(data.message || "Error al sincronizar", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    } finally {
      setResyncingDelivery(false);
    }
  };

  // Una venta que espera el pago en línea tampoco tiene dinero recibido: si no se
  // agrupa aquí, el detalle la daba por liquidada y cobrada de contado.
  const isCatalog = sale.status === 'catalog_pending' || sale.status === 'catalog_viewed' || sale.status === 'pending_payment';
  const isEsperandoPago = sale.status === 'pending_payment';
  const isCredit = sale.status === 'credit';
  const isCancelled = sale.status === 'cancelled';
  // Una venta cancelada sin penalización registrada no es un apartado incumplido: es un
  // pago en línea que la clienta nunca completó. No hay dinero que retener ni devolver.
  const isPagoAbandonado = isCancelled && sale.penalty_amount == null;
  const totalPagadoAbonos = (sale.payments || []).reduce((sum, p) => sum + Number(p.amount), 0);
  const totalPagado = isCatalog ? 0 : Number(sale.down_payment) + totalPagadoAbonos;
  const deuda = isCatalog ? Number(sale.total) : isCredit ? Math.max(0, Number(sale.total) - totalPagado) : 0;
  
  const handleConfirmCatalog = async (e) => {
    e.preventDefault();
    if (paymentMode === "credit" && (!downPayment || Number(downPayment) <= 0)) {
      return showToast("Ingresa un enganche válido", "error");
    }

    setSavingAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const finalStatus = paymentMode === "credit" ? "credit" : "paid";
      const finalDownPayment = paymentMode === "credit" ? Number(downPayment) : Number(sale.total);

      const res = await fetch(`/api/sales/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ 
          status: finalStatus,
          payment_method: "Pedido Web",
          down_payment: finalDownPayment
        })
      });

      if (res.ok) {
        showToast("Venta confirmada exitosamente", "success");
        setShowConfirmModal(false);
        fetchSaleDetail();
      } else {
        showToast("Error al confirmar", "error");
      }
    } catch (err) {
      showToast("Error de conexión", "error");
    } finally {
      setSavingAbono(false);
    }
  };
  
  const handleCancelForfeit = async () => {
    setSavingAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/sales/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ action: "cancel_forfeit" })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showToast("Venta penalizada correctamente", "success");
        setShowCancelModal(false);
        // La mercancía cancelada ya no ocupa su lugar. Si quedó algo de otras compras
        // en esa caja, o repartido en varias, se pregunta en vez de decidirlo solo.
        if (data.cajas && (data.cajas.seLibero || data.cajas.cajasConRestos?.length > 0)) {
          setCajasTrasCancelar(data.cajas);
        }
        fetchSaleDetail();
      } else {
        showToast("Error al penalizar", "error");
      }
    } catch (err) {
      showToast("Error de conexión", "error");
    } finally {
      setSavingAbono(false);
    }
  };

  const handleAbono = async (e) => {
    e.preventDefault();
    // Un "$500" pegado daba NaN, y NaN no es menor ni mayor que nada: se colaba por
    // los dos filtros y el abono llegaba al servidor en null. Ver lib/cifras.js.
    const monto = leerCifra(abonoAmount);
    if (monto === null || monto <= 0) return showToast("Ingresa una cantidad válida", "error");
    if (monto > deuda) return showToast("El abono no puede ser mayor al adeudo", "error");

    setSavingAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch("/api/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ sale_id: sale.id, amount: monto })
      });
      if (res.ok) {
        showToast("Abono registrado con éxito", "success");
        setShowAbonoModal(false);
        setAbonoAmount("");
        fetchSaleDetail(); // Recargar venta
      } else {
        showToast("Error al registrar abono", "error");
      }
    } catch (err) {
      showToast("Error de conexión", "error");
    } finally {
      setSavingAbono(false);
    }
  };

  const handleDeletePayment = async (paymentId) => {
    if (!confirm("¿Eliminar este abono? Esta acción no se puede deshacer.")) return;
    setDeletingPaymentId(paymentId);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/payments?id=${paymentId}`, {
        method: "DELETE",
        headers: { "x-panel-token": token },
      });
      const data = await res.json();
      if (res.ok) {
        showToast("Abono eliminado", "success");
        fetchSaleDetail();
      } else {
        showToast(data.message || "Error al eliminar abono", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    } finally {
      setDeletingPaymentId(null);
    }
  };

  const handleRevertCancel = async () => {
    setSavingAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/sales/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ action: "revert_cancel" })
      });
      if (res.ok) {
        showToast("Penalización revertida correctamente", "success");
        setShowRevertModal(false);
        fetchSaleDetail();
      } else {
        showToast("Error al revertir", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    } finally {
      setSavingAbono(false);
    }
  };

  // Dejar constancia de que el efectivo ya se le entregó, para que la venta deje de
  // pedirlo. El monto no cambia: lo que cambia es que ya está saldado.
  const marcarDevuelto = async (devolver) => {
    setSavingAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/sales/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ action: devolver ? "marcar_devuelto" : "deshacer_devuelto" }),
      });
      if (res.ok) {
        showToast(devolver ? "Anotado: ya se le devolvió" : "Vuelve a quedar pendiente de devolver", "success");
        fetchSaleDetail();
      } else {
        showToast("No se pudo guardar", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    } finally {
      setSavingAbono(false);
    }
  };

  const handleSaveDueDate = async () => {
    if (!newDueDate) return;
    setSavingAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/sales/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ due_date: newDueDate })
      });
      if (res.ok) {
        showToast("Fecha de vencimiento actualizada", "success");
        setShowDueDateModal(false);
        fetchSaleDetail();
      } else {
        showToast("Error al actualizar", "error");
      }
    } catch {
      showToast("Error de conexión", "error");
    } finally {
      setSavingAbono(false);
    }
  };

  const effectiveDueDate = sale?.due_date || (() => {
    if (!sale?.created_at) return null;
    const d = new Date(sale.created_at);
    d.setDate(d.getDate() + 14);
    return d.toISOString().split("T")[0];
  })();

  const getDaysRemaining = (dueDateStr) => {
    if (!dueDateStr) return null;
    const due = new Date(dueDateStr + "T00:00:00");
    due.setHours(0, 0, 0, 0);
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return Math.ceil((due - now) / (1000 * 60 * 60 * 24));
  };

  const igDisplay = sale.clients?.instagram ? sale.clients.instagram : (sale.clients?.name || "Público General");

  // Venta cortada, venta cerrada: ese dinero ya se contó y no se vuelve a tocar.
  const yaCortada = !!sale.pos_cut_id;
  const puedeEditar =
    ["admin", "worker"].includes(panelRole) &&
    !yaCortada &&
    (sale.status === "paid" || sale.status === "credit");
  // Mover mercancía de lugar NO es editar la venta. El candado del corte existe para
  // que no se toque dinero ya contado; dónde está guardada una blusa no es dinero, y
  // una venta cobrada hoy se entrega la semana que viene: sus cosas siguen en una caja
  // y esa caja tiene que poder corregirse. Con !yaCortada aquí, la mercancía de toda
  // venta cobrada quedaba con la dirección congelada —y desde la ficha de la clienta
  // sí se podía mover, así que el candado ni siquiera estaba cerrado: solo escondido.
  const puedeMoverLugar =
    ["admin", "worker"].includes(panelRole) &&
    (sale.status === "paid" || sale.status === "credit");

  return (
    <main className="max-w-4xl mx-auto px-4 md:px-8 py-8 relative">
      {/* TOAST */}
      <div className={`fixed top-6 right-6 z-[60] transition-all duration-500 transform ${toast.show ? "translate-y-0 opacity-100" : "-translate-y-10 opacity-0 pointer-events-none"}`}>
        <div className={`flex items-center gap-3 px-5 py-3.5 rounded-2xl shadow-2xl border backdrop-blur-md ${toast.type === 'error' ? 'bg-red-500/10 border-red-500/20 text-red-400' : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'}`}>
          <span className="text-xl">{toast.type === 'error' ? '⚠️' : '✓'}</span>
          <span className="font-semibold text-sm">{toast.message}</span>
        </div>
      </div>
      <button 
        onClick={() => router.back()} 
        className="mb-6 flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900 transition-colors"
      >
        <span>←</span> Volver atrás
      </button>

      {showEdit && (
        <EditarVenta
          sale={sale}
          onClose={() => setShowEdit(false)}
          onSaved={() => { setShowEdit(false); fetchSaleDetail(); cargarPorSacar(); }}
          showToast={showToast}
        />
      )}

      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-slate-900">Detalle de Venta</h1>
          <p className="text-sm mt-1 text-slate-500">ID: {sale.id} • {date}</p>
        </div>
        <div className="flex flex-col items-end">
          {sale.client_id ? (
            <Link
              href={`/panel/clientes?openId=${sale.client_id}`}
              className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-xl font-bold transition-colors"
            >
              👤 Ver Cliente: {igDisplay}
            </Link>
          ) : (
            <span className="px-4 py-2 bg-slate-100 text-slate-500 rounded-xl font-bold">👤 Público General</span>
          )}
        </div>
      </div>

      {porSacar.length > 0 && (
        <div className="mb-8 rounded-2xl border-2 border-rose-300 bg-rose-50 p-5">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <p className="font-black text-rose-900">Falta sacarlo de la bodega</p>
              <p className="text-xs text-rose-700 mt-0.5 max-w-lg leading-relaxed">
                Se quitó de la venta y ya volvió a existencias, pero la mercancía sigue
                guardada. Mientras no la saques está apartada y se le puede vender a otra
                clienta. También quedó anotado en la Bitácora.
              </p>
            </div>
            <button
              onClick={yaLoSaque}
              className="shrink-0 px-4 py-2 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-500 transition-colors active:scale-95"
            >
              Ya lo saqué
            </button>
          </div>
          <ul className="mt-3 space-y-1.5">
            {porSacar.map((s, n) => (
              <li key={n} className="flex items-start gap-2">
                <span className="shrink-0 text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-rose-200 text-rose-800 tabular-nums mt-0.5">
                  {s.ubicacion === "caja" ? `Caja ${s.caja}` : "Estante"}
                </span>
                <span className="text-sm font-bold text-rose-900 leading-snug">
                  {s.cantidad > 1 ? `${s.cantidad}x ` : ""}{s.producto}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid md:grid-cols-3 gap-6 mb-8">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 block mb-1">Total de la Venta</span>
          <span className="text-3xl font-black text-slate-900">${sale.total}</span>
          <p className="text-xs text-slate-500 mt-2">Método: {sale.payment_method}</p>
        </div>
        
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500 block mb-1">Total Pagado</span>
          <span className="text-3xl font-black text-emerald-600">${isCatalog ? "0.00" : isCancelled ? Number(sale.penalty_amount || 0).toFixed(2) : isCredit ? totalPagado.toFixed(2) : sale.total}</span>
          <p className="text-xs text-slate-500 mt-2">
            {/* Una venta que se liquidó a abonos no se pagó de contado. Decirlo
                escondía que ese dinero entró en pagos, que es justo lo que hay que
                mirar cuando uno de ellos se capturó mal. */}
            {isEsperandoPago ? "Esperando el pago en línea" : isPagoAbandonado ? "El pago nunca se completó" : isCatalog ? "Pendiente de confirmación" : isCancelled ? "15% de penalización retenido" : (isCredit || totalPagadoAbonos > 0) ? `Enganche: $${sale.down_payment} + $${totalPagadoAbonos} en abonos` : "Pagado de contado"}
          </p>
        </div>

        {isPagoAbandonado ? (
          <div className="border border-slate-200 rounded-2xl p-6 shadow-sm bg-white">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 block mb-1">
              Estado
            </span>
            <span className="text-2xl font-black text-slate-900">Cancelada</span>
            <p className="text-xs text-slate-500 mt-2 leading-relaxed">
              La clienta no completó el pago en línea dentro de los 30 minutos. No hubo cobro ni
              penalización, y los productos ya volvieron al inventario.
            </p>
          </div>
        ) : isCancelled ? (
          <div className="border border-red-100 rounded-2xl overflow-hidden shadow-sm">
            <div className="bg-red-50 p-4 border-b border-red-100">
              <span className="text-[10px] font-black uppercase tracking-widest text-red-500 block mb-1">Penalización por impago</span>
              <span className="text-2xl font-black text-red-600">${Number(sale.penalty_amount || 0).toFixed(2)}</span>
              <p className="text-xs text-red-500/70 mt-0.5">15% del total de la venta retenido por la tienda</p>
            </div>
            {(() => {
              const aDevolver = Math.max(0, Math.round(
                ((Number(sale.down_payment) + totalPagadoAbonos) - Number(sale.penalty_amount || 0)) * 100) / 100);
              if (aDevolver <= 0) return null;
              // El monto se sigue enseñando aunque ya se haya devuelto: es parte de la
              // historia de la cancelación, no un pendiente que desaparece.
              return sale.devuelto_at ? (
                <div className="bg-slate-50 p-4">
                  <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 block mb-1">Ya se le devolvió</span>
                  <span className="text-2xl font-black text-slate-500">${aDevolver.toFixed(2)}</span>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {new Date(sale.devuelto_at).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" })}
                    {sale.devuelto_por_name ? ` · ${sale.devuelto_por_name}` : ""}
                  </p>
                  <button onClick={() => marcarDevuelto(false)} disabled={savingAbono}
                    className="mt-2 text-[11px] text-slate-400 hover:text-slate-600 underline disabled:opacity-50">
                    No, todavía no se le ha devuelto
                  </button>
                </div>
              ) : (
                <div className="bg-emerald-50 p-4">
                  <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600 block mb-1">Devolverle en efectivo</span>
                  <span className="text-2xl font-black text-emerald-600">${aDevolver.toFixed(2)}</span>
                  <p className="text-xs text-emerald-600/70 mt-0.5">Lo que pagó de más, descontada la penalización</p>
                  <button onClick={() => marcarDevuelto(true)} disabled={savingAbono}
                    className="mt-3 w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-black hover:bg-emerald-700 transition-colors disabled:opacity-50">
                    Ya se le devolvió
                  </button>
                </div>
              );
            })()}
          </div>
        ) : (
          <div className={`border rounded-2xl p-6 shadow-sm ${deuda > 0 ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200'}`}>
            <span className={`text-[10px] font-black uppercase tracking-widest block mb-1 ${deuda > 0 ? 'text-amber-500' : 'text-slate-400'}`}>
              Estado / Deuda
            </span>
            <span className={`text-3xl font-black ${deuda > 0 ? 'text-amber-600' : 'text-slate-900'}`}>
              {deuda > 0 ? `$${deuda.toFixed(2)}` : "Liquidada"}
            </span>
            <p className={`text-xs mt-2 ${deuda > 0 ? 'text-amber-600/70' : 'text-slate-500'}`}>
              {isEsperandoPago ? "La clienta aún no completa el pago" : isCatalog ? "Pedido Web sin confirmar" : deuda > 0 ? "Pendiente de pago" : "Sin adeudo restante"}
            </p>
          </div>
        )}
      </div>

      {isCatalog && (
        <div className="mb-8 p-6 bg-indigo-50 border border-indigo-200 rounded-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
          <div>
            <h2 className="text-lg font-black text-indigo-900 flex items-center gap-2">
              <span>🛒</span> Pedido Web Pendiente
            </h2>
            <p className="text-sm text-indigo-700/80 mt-1">Confirma el pago de este pedido para registrar el ingreso y quitarlo de la lista de pendientes.</p>
          </div>
          <button 
            onClick={() => setShowConfirmModal(true)}
            className="px-6 py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-black rounded-xl shadow-lg shadow-indigo-500/30 transition-all active:scale-95 whitespace-nowrap"
          >
            ✓ Confirmar Pago
          </button>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          {/* PRODUCTOS */}
          <section>
            <div className="flex items-center justify-between mb-4 gap-3">
              <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                <span className="text-xl">📦</span> Productos
              </h2>
              {puedeEditar ? (
                <button
                  onClick={() => setShowEdit(true)}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-700 text-white text-xs font-black rounded-xl transition-all active:scale-95 whitespace-nowrap"
                >
                  ✏️ Editar venta
                </button>
              ) : yaCortada ? (
                <span
                  className="text-[11px] font-bold text-slate-400 flex items-center gap-1"
                  title="Esta venta ya entró a un corte de caja"
                >
                  🔒 Cerrada por corte
                </span>
              ) : null}
            </div>
            {/* Dónde ir a buscarlos. Son dos datos distintos: el lugar de ESTA compra,
                que es la respuesta exacta, y las cajas de la clienta, que son la pista
                cuando la compra no trae lugar anotado — que es lo más común. */}
            {(() => {
              if (!sale.client_id) return null;
              // Lo que ya se metió en un paquete salió de la caja aunque todavía no se
              // entregue: mandar a alguien a buscarlo a la caja sería mandarlo en balde.
              const porEntregar = (sale.sale_items || []).filter((i) => i.delivery_status !== "delivered");
              // Ya salió todo: de esta compra no queda nada en ninguna caja. `sales.ubicacion`
              // sigue diciendo "caja 54" porque se escribe al vender y solo se borra cuando la
              // clienta ya no tiene NADA en la bodega, así que preguntárselo manda a alguien a
              // una caja de la que la mercancía se fue hace rato. Pasó al marcar entregado un
              // paquete: el renglón decía ENTREGADO y arriba decía Caja 54.
              const todoEntregado = (sale.sale_items || []).length > 0 && porEntregar.length === 0;
              const empacados = porEntregar.filter((i) => i.paquete_booking_id);
              const guardados = porEntregar.filter((i) => !i.paquete_booking_id);
              const todoEnPaquete = empacados.length > 0 && guardados.length === 0;

              // Dónde está de verdad, agrupado por lugar y preguntándole al PRODUCTO.
              // Antes se leía sale.ubicacion, que es UN lugar para toda la compra; desde
              // que un producto puede guardarse aparte eso sería decir "Caja 54" encima
              // de un espejo que está en el estante, y mandar a alguien en balde. Mismo
              // criterio que loQueTieneGuardado().
              const porLugar = new Map();
              if (!todoEntregado) {
                for (const i of guardados) {
                  const u = i.ubicacion ?? sale.ubicacion;
                  const c = i.ubicacion ? i.caja : sale.caja;
                  if (!u) continue;
                  const k = `${u}|${c ?? ""}`;
                  if (!porLugar.has(k)) porLugar.set(k, { ubicacion: u, caja: c, cuantos: 0 });
                  porLugar.get(k).cuantos += 1;
                }
              }
              const lugares = [...porLugar.values()];
              const repartido = lugares.length > 1;
              // Las demás cajas de la clienta. Las que ya salieron arriba no se repiten,
              // y si ya se entregó todo ninguna caja suya tiene que ver con ESTA compra:
              // mandar a buscar ahí es el mismo error con otro número.
              const yaDichas = new Set(lugares.filter((l) => l.ubicacion === "caja").map((l) => Number(l.caja)));
              const susCajas = todoEntregado ? [] :
                cajasDeTexto(sale.clients?.box_1, sale.clients?.box_2)
                  .filter((n) => !yaDichas.has(n));
              // Lo que todavía se puede mover: lo entregado ya salió y lo empacado está
              // fuera de su caja esperando la entrega. Si no queda nada, no hay qué mover.
              const sePuedeMover = guardados.length > 0;
              if (!todoEntregado && !todoEnPaquete && lugares.length === 0 && susCajas.length === 0 && !sePuedeMover) return null;
              return (
                <div className="mb-3 px-4 py-3 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Dónde está</span>
                  {todoEntregado ? (
                    <span className="text-sm font-black text-emerald-700 bg-emerald-100 px-2.5 py-1 rounded-lg">✅ Entregado</span>
                  ) : todoEnPaquete ? (
                    <span className="text-sm font-black text-indigo-700 bg-indigo-100 px-2.5 py-1 rounded-lg">🎁 Paquete armado</span>
                  ) : lugares.length > 0 ? (
                    // Repartida: se enseñan los dos lugares con cuántas cosas hay en cada
                    // uno. Enseñar solo el primero se vería igual de bien y dejaría la
                    // mitad de la compra sin dirección.
                    lugares.map((l) => (
                      <span
                        key={`${l.ubicacion}-${l.caja ?? ""}`}
                        className={`text-sm font-black px-2.5 py-1 rounded-lg tabular-nums ${
                          l.ubicacion === "caja" ? "text-amber-700 bg-amber-100" : "text-rose-700 bg-rose-100"
                        }`}
                      >
                        {l.ubicacion === "caja" ? `📦 Caja ${l.caja}` : "🏷️ Estante"}
                        {repartido && <span className="font-bold opacity-70"> · {l.cuantos}</span>}
                      </span>
                    ))
                  ) : (
                    <span className="text-sm font-bold text-slate-500">Sin lugar anotado</span>
                  )}
                  {repartido && (
                    <span className="text-xs text-slate-500">Esta compra está repartida en {lugares.length} lugares</span>
                  )}
                  {todoEntregado && (
                    <span className="text-xs text-slate-500">Ya salió de la bodega: no queda nada de esta compra guardado</span>
                  )}
                  {todoEnPaquete && (
                    <span className="text-xs text-slate-500">Listo para salir, ya fuera de su caja</span>
                  )}
                  {empacados.length > 0 && guardados.length > 0 && (
                    <span className="text-xs text-indigo-600 font-bold">
                      {empacados.length} de {porEntregar.length} ya en el paquete
                    </span>
                  )}
                  {susCajas.length > 0 && (
                    <span className="text-xs text-slate-500">
                      {lugares.length > 0 ? "También tiene" : todoEnPaquete ? "La clienta tiene" : "Búscalo en sus cajas"}{" "}
                      <span className="font-bold text-slate-700 tabular-nums">
                        {susCajas.map((n) => `caja ${n}`).join(", ")}
                      </span>
                    </span>
                  )}
                  {sePuedeMover && puedeMoverLugar && (
                    <button
                      onClick={() => { setLugarElegido(null); setMoviendoLugar(true); }}
                      className="ml-auto text-xs font-bold text-slate-500 hover:text-slate-900 underline underline-offset-2"
                    >
                      {lugares.length > 0 ? "Cambiar todo" : "Decidir dónde va"}
                    </button>
                  )}
                </div>
              );
            })()}

            {moviendoLugar && (
              <div className="fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
                <div className="bg-white w-full sm:max-w-md sm:rounded-3xl rounded-t-3xl shadow-2xl flex flex-col max-h-[92vh]">
                  <div className="shrink-0 p-5 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-lg font-black text-slate-900">¿Dónde se guarda?</h2>
                    <button onClick={() => setMoviendoLugar(false)}
                      className="w-9 h-9 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500">✕</button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-5">
                    <ElegirUbicacion
                      clientId={sale.client_id}
                      productos={(sale.sale_items || []).filter((i) => i.delivery_status !== "delivered" && !i.paquete_booking_id).length}
                      elegida={lugarElegido}
                      onElegir={setLugarElegido}
                    />
                  </div>
                  <div className="shrink-0 p-5 border-t border-slate-200 grid grid-cols-2 gap-3">
                    <button onClick={() => setMoviendoLugar(false)}
                      className="py-3 rounded-2xl border border-slate-200 text-slate-700 font-bold hover:bg-slate-50">
                      Cancelar
                    </button>
                    <button onClick={guardarLugar} disabled={!lugarElegido || guardandoLugar}
                      className="py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-white font-bold disabled:opacity-50">
                      {guardandoLugar ? "Guardando…" : "Guardar"}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {/* Mover UN producto. Es la excepción —el espejo que no cabe en la caja—, así
                que vive en su propio modal y no estorba el camino normal. Se reusa
                ElegirUbicacion para que las opciones sean las mismas de siempre: dos
                copias de esta lista acaban diciendo cosas distintas. */}
            {moviendoProducto && (
              <div className="fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
                <div className="bg-white w-full sm:max-w-md sm:rounded-3xl rounded-t-3xl shadow-2xl flex flex-col max-h-[92vh]">
                  <div className="shrink-0 p-5 border-b border-slate-200 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="text-lg font-black text-slate-900 leading-tight">¿Dónde se guarda este?</h2>
                      <p className="text-sm text-slate-500 font-bold truncate mt-0.5">
                        {moviendoProducto.products?.name || "Producto"}
                      </p>
                    </div>
                    <button onClick={() => { setMoviendoProducto(null); setLugarDelProducto(null); }}
                      className="shrink-0 w-9 h-9 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500">✕</button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-5 space-y-4">
                    <p className="text-xs text-slate-500 leading-snug bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                      Solo se mueve este producto. Lo demás de la compra se queda donde está,
                      y si después mueves la compra completa, este no se va con ella.
                    </p>
                    {/* La salida para el que se movió por equivocación. Sin esto quedaría
                        marcado para siempre y mover la compra entera ya no lo alcanzaría. */}
                    {moviendoProducto.lugar_propio && (
                      <button
                        onClick={() => guardarLugarProducto("venta")}
                        disabled={guardandoProducto}
                        className="w-full text-left px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
                      >
                        <span className="block text-sm font-bold text-slate-700">↩︎ Volver a guardarlo con la compra</span>
                        <span className="block text-[11px] text-slate-400 leading-snug mt-0.5">
                          Deja de tener lugar propio y vuelve a seguir a la venta
                          {sale.ubicacion ? ` (${etiquetaDeLugar(sale.ubicacion, sale.caja).texto})` : ""}
                        </span>
                      </button>
                    )}
                    <ElegirUbicacion
                      clientId={sale.client_id}
                      productos={1}
                      elegida={lugarDelProducto}
                      onElegir={setLugarDelProducto}
                      compacto
                    />
                  </div>
                  <div className="shrink-0 p-5 border-t border-slate-200 grid grid-cols-2 gap-3">
                    <button onClick={() => { setMoviendoProducto(null); setLugarDelProducto(null); }}
                      className="py-3 rounded-2xl border border-slate-200 text-slate-700 font-bold hover:bg-slate-50">
                      Cancelar
                    </button>
                    <button onClick={() => guardarLugarProducto(lugarDelProducto?.tipo)}
                      disabled={!lugarDelProducto || guardandoProducto}
                      className="py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-white font-bold disabled:opacity-50">
                      {guardandoProducto ? "Guardando…" : "Guardar aquí"}
                    </button>
                  </div>
                </div>
              </div>
            )}
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm divide-y divide-slate-100">
              {sale.sale_items && sale.sale_items.map((item) => (
                <div key={item.id} className="p-4 flex items-center justify-between hover:bg-slate-50 transition-colors">
                  <div className="flex items-center gap-4">
                    {item.products?.image_url ? (
                      <img src={item.products.image_url} alt="Producto" className="w-12 h-12 object-cover rounded-lg border border-slate-200" />
                    ) : (
                      <div className="w-12 h-12 bg-slate-100 rounded-lg border border-slate-200 flex items-center justify-center text-xl">📸</div>
                    )}
                    <div>
                      <h4 className="font-bold text-slate-900">{item.products?.name || "Producto Borrado"}</h4>
                      {item.product_variants && (
                        <p className="text-xs font-semibold text-indigo-600 mt-0.5">
                          {item.product_variants.option_type}: {item.product_variants.name}
                        </p>
                      )}
                      <p className="text-xs text-slate-500">{item.quantity} {item.quantity === 1 ? 'unidad' : 'unidades'} a ${item.unit_price} c/u</p>
                      {item.delivery_status === 'delivered' ? (
                        <div className="flex flex-col gap-1 mt-1 items-start">
                          {/* No todo lo que sale de la bodega se entregó: un apartado
                              sin pagar se revende y a veces el producto se pierde.
                              Esto lo ve el panel; en la pantalla de la clienta ni
                              siquiera llega el dato. */}
                          {item.resolucion === "revendido" ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-50 text-indigo-600 text-[10px] font-black uppercase rounded-md border border-indigo-100">
                              ♻️ Revendido
                            </span>
                          ) : item.resolucion === "perdido" ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 text-red-600 text-[10px] font-black uppercase rounded-md border border-red-100">
                              ❌ Perdido
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-50 text-emerald-600 text-[10px] font-black uppercase rounded-md border border-emerald-100">
                              ✓ Entregado
                            </span>
                          )}
                          {/* Quién lo entregó y cuándo. Lo de antes de noviembre 2026 no
                              lo tiene: no se guardaba, y se dice en vez de inventarlo. */}
                          <span className="text-[11px] text-slate-400">
                            {item.delivered_at ? (
                              <>
                                {new Date(item.delivered_at).toLocaleString("es-MX", {
                                  day: "numeric", month: "long", year: "numeric",
                                  hour: "numeric", minute: "2-digit",
                                })}
                                {item.delivered_by_name && (
                                  <> · por <span className="font-bold text-slate-500">{item.delivered_by_name}</span></>
                                )}
                              </>
                            ) : (
                              <span className="italic">Sin registro de cuándo ni quién</span>
                            )}
                          </span>
                        </div>
                      ) : (() => {
                        const failedBk = bookings.find(bk => {
                          let ids = bk.sale_item_ids || [];
                          if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch(e) { ids = []; } }
                          return Array.isArray(ids) && ids.includes(item.id) && bk.delivery_status === 'no_entregado';
                        });
                        const failedDate = failedBk?.date
                          ? new Date(failedBk.date + "T00:00:00").toLocaleDateString("es-MX", { day: 'numeric', month: 'short', year: 'numeric' })
                          : null;
                        return (
                          <div className="flex flex-col gap-1 mt-1">
                            {failedBk && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-rose-50 text-rose-600 text-[10px] font-black uppercase rounded-md border border-rose-100">
                                ⚠ Intento fallido{failedDate ? ` — ${failedDate}` : ""}
                              </span>
                            )}
                            {item.paquete_booking_id ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-50 text-indigo-600 text-[10px] font-black uppercase rounded-md border border-indigo-100">
                                🎁 En paquete armado
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 text-amber-600 text-[10px] font-black uppercase rounded-md border border-amber-100">
                                ⌛ Pendiente de Entrega
                              </span>
                            )}
                            {/* Dónde está ESTE producto. Lo normal es que diga lo mismo
                                que la compra; cuando alguien lo guardó aparte —un espejo
                                que no cabe en la caja— dice su lugar y lo avisa, para que
                                nadie crea que es un error de la pantalla. Lo que está en
                                un paquete armado ya salió de su caja: ahí no hay lugar
                                que mover. */}
                            {!item.paquete_booking_id && sale.client_id && (() => {
                              const u = item.ubicacion ?? sale.ubicacion;
                              const c = item.ubicacion ? item.caja : sale.caja;
                              return (
                                <span className="inline-flex items-center gap-1.5 flex-wrap mt-0.5">
                                  {u ? (
                                    <span className={`text-[10px] font-black uppercase px-1.5 py-0.5 rounded tabular-nums ${etiquetaDeLugar(u, c).clase}`}>
                                      {etiquetaDeLugar(u, c).texto}
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-bold uppercase text-slate-400">Sin lugar</span>
                                  )}
                                  {item.lugar_propio && (
                                    <span className="text-[10px] font-bold text-slate-400">guardado aparte</span>
                                  )}
                                  {puedeMoverLugar && (
                                    <button
                                      onClick={() => { setLugarDelProducto(null); setMoviendoProducto(item); }}
                                      className="text-[10px] font-bold text-slate-400 hover:text-slate-900 underline underline-offset-2"
                                    >
                                      {item.lugar_propio ? "cambiar" : "guardar aparte"}
                                    </button>
                                  )}
                                </span>
                              );
                            })()}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                  {item.product_id && (
                    <Link 
                      href={`/panel/inventario?id=${item.product_id}`}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition-colors"
                    >
                      Ver en Inventario
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* ABONOS */}
          {/* Una venta liquidada con abonos seguía teniendo su historial, pero la
              pantalla dejaba de enseñarlo en cuanto quedaba pagada. Si el último abono
              se capturó mal —se liquidó por accidente una que solo traía un abono
              chico— no quedaba ningún camino para corregirlo: el botón de borrar estaba
              detrás de una sección que ya no salía. El dinero no se esconde porque la
              venta haya cerrado; lo que lo cierra de verdad es el corte de caja, y eso
              el propio botón ya lo respeta. */}
          {(isCredit || (totalPagadoAbonos > 0 && !isCatalog)) && (
            <section>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-4 gap-3">
                <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                  <span className="text-xl">💸</span> Historial de Abonos
                </h2>
                {deuda > 0 && !isCancelled && (
                  <button
                    onClick={() => { setAbonoAmount(deuda); setShowAbonoModal(true); }}
                    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-bold text-sm rounded-xl transition-all shadow-lg shadow-emerald-500/20 active:scale-95"
                  >
                    + Registrar Abono
                  </button>
                )}
              </div>
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
                {sale.payments && sale.payments.length > 0 ? (
                  <div className="divide-y divide-slate-100">
                    {sale.payments.map(p => (
                      <div key={p.id} className="p-4 flex items-center justify-between hover:bg-slate-50">
                        <div>
                          <p className="font-bold text-slate-900">${p.amount}</p>
                          <p className="text-xs text-slate-500">
                            {new Date(p.created_at).toLocaleString("es-MX", { day: '2-digit', month: 'short', year: 'numeric' })}
                          </p>
                        </div>
                        <button
                          onClick={() => handleDeletePayment(p.id)}
                          disabled={deletingPaymentId === p.id || !!p.pos_cut_id}
                          title={p.pos_cut_id ? "Ya fue incluido en un corte" : "Eliminar abono"}
                          className="text-xs text-red-400 hover:text-red-600 disabled:opacity-30 disabled:cursor-not-allowed transition-colors px-2 py-1 rounded-lg hover:bg-red-50"
                        >
                          {deletingPaymentId === p.id ? "..." : "Eliminar"}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-6 text-center text-slate-500 text-sm">
                    No se han registrado abonos adicionales a esta venta.
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        {/* COLUMNA LATERAL (LOG/METADATA SI ES NECESARIO) */}
        <div className="space-y-6">
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6">
            <h3 className="font-bold text-sm uppercase tracking-widest text-slate-500 mb-4">Acciones de Venta</h3>
            <div className="space-y-3 text-sm">

              {/* Link compartible para el cliente */}
              <button
                onClick={handleCopyLink}
                className={`w-full py-2.5 border font-bold rounded-xl transition-all text-sm flex items-center justify-center gap-2 ${
                  linkCopied
                    ? "bg-emerald-50 border-emerald-200 text-emerald-600"
                    : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
              >
                {linkCopied ? "✓ Link copiado" : "🔗 Copiar link del cliente"}
              </button>

              {/* Re-sincronizar entrega: aparece cuando hay items pendientes pero la entrega ya está marcada como entregado */}
              {matchingDeliveredBooking && (
                <button
                  onClick={handleResyncDelivery}
                  disabled={resyncingDelivery}
                  className="w-full py-2.5 bg-white border border-sky-200 text-sky-600 font-bold rounded-xl hover:bg-sky-50 transition-colors disabled:opacity-50 text-sm"
                >
                  {resyncingDelivery ? "Sincronizando..." : "↺ Re-sincronizar Entrega"}
                </button>
              )}

              {/* Vencimiento — solo ventas a crédito pendientes */}
              {isCredit && deuda > 0 && (() => {
                const days = getDaysRemaining(effectiveDueDate);
                const color = days === null ? "bg-slate-100 text-slate-500 border-slate-200"
                  : days < 0 ? "bg-red-100 text-red-700 border-red-200"
                  : days <= 3 ? "bg-orange-100 text-orange-700 border-orange-200"
                  : days <= 7 ? "bg-amber-100 text-amber-700 border-amber-200"
                  : "bg-emerald-100 text-emerald-700 border-emerald-200";
                const label = days === null ? "Sin fecha de vencimiento"
                  : days < 0 ? `Venció hace ${Math.abs(days)} día${Math.abs(days) !== 1 ? "s" : ""}`
                  : days === 0 ? "Vence hoy"
                  : `Vence en ${days} día${days !== 1 ? "s" : ""}`;
                return (
                  <div className={`rounded-xl border p-3 ${color}`}>
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-[10px] font-black uppercase tracking-widest opacity-70 mb-0.5">Plazo de pago</p>
                        <p className="font-black text-sm">{label}</p>
                        {effectiveDueDate && (
                          <p className="text-[10px] opacity-70 mt-0.5">
                            {new Date(effectiveDueDate + "T12:00:00").toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" })}
                          </p>
                        )}
                      </div>
                      <button
                        onClick={() => { setNewDueDate(effectiveDueDate || ""); setShowDueDateModal(true); }}
                        className="text-[10px] font-black underline underline-offset-2 opacity-70 hover:opacity-100 whitespace-nowrap ml-2"
                      >
                        Editar
                      </button>
                    </div>
                  </div>
                );
              })()}

              {(isCredit || isCatalog) && !isCancelled && (
                <button
                  onClick={() => setShowCancelModal(true)}
                  className="w-full py-2.5 bg-white border border-red-200 text-red-600 font-bold rounded-xl hover:bg-red-50 transition-colors"
                >
                  ⚠️ Cancelar y Penalizar
                </button>
              )}
              {isCancelled && !isPagoAbandonado && (
                <button
                  onClick={() => setShowRevertModal(true)}
                  className="w-full py-2.5 bg-white border border-amber-300 text-amber-700 font-bold rounded-xl hover:bg-amber-50 transition-colors"
                >
                  ↩️ Revertir Penalización
                </button>
              )}
              <div className="pt-2 border-t border-slate-200 mt-2">
                <div className="flex justify-between border-b border-slate-200 pb-2">
                  <span className="text-slate-500">Registrado por:</span>
                  <span className="font-bold text-emerald-600">{sale.staff?.display_name || "Sistema"}</span>
                </div>
                <div className="flex justify-between border-b border-slate-200 pb-2">
                  <span className="text-slate-500">Corte de Caja:</span>
                  <span className="font-medium text-slate-900">
                    {sale.pos_cut_id
                      ? sale.pos_cuts?.created_at
                        ? new Date(sale.pos_cuts.created_at).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
                        : "Cortado"
                      : "Sin corte"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Descuento:</span>
                  <span className="font-medium text-slate-900">${sale.discount || 0}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* MODAL DE CONFIRMAR PEDIDO CATÁLOGO */}
      {showConfirmModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-[70] p-4">
          <div className="bg-white border border-slate-200 rounded-3xl w-full max-w-sm shadow-2xl animate-in fade-in zoom-in">
            <div className="p-5 border-b border-slate-200 flex justify-between items-center bg-white rounded-t-3xl">
              <h2 className="text-lg font-bold">Confirmar Pago</h2>
              <button onClick={() => setShowConfirmModal(false)} className="w-8 h-8 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center">✕</button>
            </div>
            
            <form onSubmit={handleConfirmCatalog} className="p-6">
              
              <div className="flex gap-2 mb-6 p-1 bg-slate-100 rounded-xl">
                <button type="button" onClick={() => setPaymentMode("paid")} className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${paymentMode === 'paid' ? 'bg-white text-emerald-600 shadow-sm' : 'text-slate-500 hover:bg-slate-200'}`}>Pago Completo</button>
                <button type="button" onClick={() => setPaymentMode("credit")} className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${paymentMode === 'credit' ? 'bg-white text-amber-500 shadow-sm' : 'text-slate-500 hover:bg-slate-200'}`}>Dejó Apartado</button>
              </div>

              {paymentMode === "credit" && (
                <div className="mb-6 animate-in slide-in-from-top-2">
                  <label className="block text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">¿Con cuánto apartó?</label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 text-lg">$</span>
                    <input 
                      type="number" 
                      step="0.01"
                      required
                      max={sale.total}
                      value={downPayment}
                      onChange={e => setDownPayment(e.target.value)}
                      className="w-full pl-9 pr-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xl font-bold focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>
              )}

              <div className="flex gap-3">
                <button type="button" onClick={() => setShowConfirmModal(false)} className="flex-1 py-3 rounded-xl border border-slate-200 text-slate-700 font-medium hover:bg-slate-50 transition-colors">Cancelar</button>
                <button type="submit" disabled={savingAbono} className="flex-1 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-bold shadow-lg shadow-emerald-500/20 disabled:opacity-50 transition-all active:scale-95">
                  {savingAbono ? "Guardando..." : "Confirmar Venta"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL DE ABONO */}
      {showAbonoModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-slate-200 rounded-3xl w-full max-w-sm shadow-2xl animate-in fade-in zoom-in">
            <div className="p-5 border-b border-slate-200 flex justify-between items-center bg-white rounded-t-3xl">
              <h2 className="text-lg font-bold">Registrar Abono</h2>
              <button onClick={() => setShowAbonoModal(false)} className="w-8 h-8 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center">✕</button>
            </div>
            
            <form onSubmit={handleAbono} className="p-6">
              <div className="text-center mb-6">
                <p className="text-sm text-slate-500 mb-1">Adeudo actual</p>
                <p className="text-3xl font-black text-amber-500">${deuda.toFixed(2)}</p>
              </div>

              <label className="block text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Cantidad a abonar</label>
              <div className="relative mb-6">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 text-lg">$</span>
                <input 
                  type="number" 
                  step="0.01"
                  required
                  max={deuda}
                  value={abonoAmount}
                  onChange={e => setAbonoAmount(limpiarAlEscribir(e.target.value))}
                  className="w-full pl-9 pr-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xl font-bold focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex gap-3">
                <button type="button" onClick={() => setShowAbonoModal(false)} className="flex-1 py-3 rounded-xl border border-slate-200 text-slate-700 font-medium hover:bg-slate-50 transition-colors">Cancelar</button>
                <button type="submit" disabled={savingAbono} className="flex-1 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-bold shadow-lg shadow-emerald-500/20 disabled:opacity-50 transition-all active:scale-95">
                  {savingAbono ? "Guardando..." : "Guardar Pago"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* MODAL EDITAR FECHA DE VENCIMIENTO */}
      {showDueDateModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-slate-200 rounded-3xl w-full max-w-sm shadow-2xl animate-in fade-in zoom-in">
            <div className="p-5 border-b border-slate-200 flex justify-between items-center rounded-t-3xl">
              <h2 className="text-lg font-bold">Fecha de vencimiento</h2>
              <button onClick={() => setShowDueDateModal(false)} className="w-8 h-8 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center">✕</button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Nueva fecha límite de pago</label>
                <input
                  type="date"
                  value={newDueDate}
                  onChange={e => setNewDueDate(e.target.value)}
                  min={new Date().toISOString().split("T")[0]}
                  className="w-full px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 font-bold focus:outline-none focus:border-amber-500"
                />
              </div>
              <div className="flex gap-3 pt-1">
                <button onClick={() => setShowDueDateModal(false)} className="flex-1 py-3 rounded-xl border border-slate-200 text-slate-700 font-medium hover:bg-slate-50 transition-colors">Cancelar</button>
                <button onClick={handleSaveDueDate} disabled={savingAbono || !newDueDate} className="flex-1 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold shadow-lg shadow-amber-500/20 disabled:opacity-50 transition-all active:scale-95">
                  {savingAbono ? "Guardando..." : "Guardar"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL REVERTIR PENALIZACIÓN */}
      {showRevertModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-slate-200 rounded-3xl w-full max-w-sm shadow-2xl overflow-hidden animate-in fade-in zoom-in">
            <div className="p-6 text-center">
              <div className="w-16 h-16 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto mb-4 text-2xl">
                ↩️
              </div>
              <h2 className="text-xl font-bold text-slate-900 mb-2">¿Revertir Penalización?</h2>
              <p className="text-sm text-slate-500">
                La venta volverá a su estado anterior y los productos se descontarán del inventario de nuevo.
              </p>
            </div>
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex gap-3">
              <button onClick={() => setShowRevertModal(false)} className="flex-1 py-3 rounded-xl border border-slate-200 text-slate-700 font-medium hover:bg-slate-100 transition-colors">Cancelar</button>
              <button onClick={handleRevertCancel} disabled={savingAbono} className="flex-1 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-white font-bold shadow-lg shadow-amber-500/20 disabled:opacity-50 transition-all active:scale-95">
                {savingAbono ? "Procesando..." : "Sí, Revertir"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE PENALIZACIÓN */}
      {showCancelModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-slate-200 rounded-3xl w-full max-w-sm shadow-2xl overflow-hidden animate-in fade-in zoom-in">
            <div className="p-6 text-center">
              <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-4 text-2xl">
                ⚠️
              </div>
              <h2 className="text-xl font-bold text-slate-900 mb-2">¿Confirmar Penalización?</h2>
              <p className="text-sm text-slate-500">
                Los productos regresarán al inventario automáticamente. <br/>
                <strong>El dinero recibido se quedará como penalización por impago.</strong>
              </p>
            </div>
            
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex gap-3">
              <button onClick={() => setShowCancelModal(false)} className="flex-1 py-3 rounded-xl border border-slate-200 text-slate-700 font-medium hover:bg-slate-100 transition-colors">Cancelar</button>
              <button onClick={handleCancelForfeit} disabled={savingAbono} className="flex-1 py-3 rounded-xl bg-red-500 hover:bg-red-600 text-white font-bold shadow-lg shadow-red-500/20 disabled:opacity-50 transition-all active:scale-95">
                {savingAbono ? "Procesando..." : "Sí, Penalizar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {cajasTrasCancelar && (
        <CajasTrasCancelar
          cajas={cajasTrasCancelar}
          clientId={sale?.client_id}
          onCerrar={() => { setCajasTrasCancelar(null); fetchSaleDetail(); }}
        />
      )}
    </main>
  );
}
