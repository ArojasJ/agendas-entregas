"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { cajasDeTexto, etiquetaDeLugar } from "@/lib/constants";
import { leerCifra, limpiarAlEscribir } from "@/lib/cifras";
import {
  loQueDebeLaVenta, loQuePagaron, resumenDelCliente, ordenarHistorial,
  faltaEntregarle, esCompraDeVerdad, repartirTodo, revisarReparto,
} from "@/lib/deuda";

// El expediente de una clienta, como pantalla propia y no como ventana.
//
// Antes era un modal encima de la lista, y tenía un agujero que lo volvía inservible:
// cada compra te mandaba a /panel/ventas/[id], y al regresar caías en la LISTA de
// clientas, no en la clienta. Había que volver a buscarla cada vez. Con dirección
// propia, `router.back()` del detalle de venta regresa aquí solo, y el botón de atrás
// del celular —que es desde donde se trabaja— por fin sirve.
//
// Y enseñaba las compras sueltas sin una sola suma: para contestar "¿cuánto debo?"
// había que abrir una por una y sumar de cabeza.

const pesos = (n) => "$" + Number(n || 0).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const soloFecha = (d) => new Date(d).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });

export default function ExpedienteClientePage() {
  const router = useRouter();
  const { id } = useParams();

  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [abierta, setAbierta] = useState(null);
  const [toast, setToast] = useState(null);

  const [cobrando, setCobrando] = useState(false);
  const [reparto, setReparto] = useState({});
  const [guardandoAbono, setGuardandoAbono] = useState(false);

  const [editando, setEditando] = useState(false);
  const [form, setForm] = useState(null);
  const [guardandoDatos, setGuardandoDatos] = useState(false);
  const [choqueDeCaja, setChoqueDeCaja] = useState("");

  const avisar = (mensaje, tipo = "success") => {
    setToast({ mensaje, tipo });
    setTimeout(() => setToast(null), 3500);
  };

  const cargar = useCallback(async () => {
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(`/api/panel/cliente/${id}`, { headers: { "x-panel-token": token } });
      if (!res.ok) {
        setError((await res.json().catch(() => ({}))).message || "No se pudo abrir el expediente");
        return;
      }
      setDatos(await res.json());
      setError(null);
    } catch {
      setError("Error de conexión");
    } finally {
      setCargando(false);
    }
  }, [id]);

  useEffect(() => { cargar(); }, [cargar]);

  // En su propio useMemo: `datos?.ventas || []` crea un arreglo nuevo en cada pintada,
  // así que los useMemo de abajo se recalcularían siempre y no servirían de nada.
  const ventas = useMemo(() => datos?.ventas || [], [datos]);
  const resumen = useMemo(() => resumenDelCliente(ventas), [ventas]);
  const historial = useMemo(() => ordenarHistorial(ventas), [ventas]);
  const conDeuda = useMemo(
    () => ordenarHistorial(ventas.filter((v) => loQueDebeLaVenta(v) > 0)),
    [ventas]
  );

  // Cuándo empezó a comprar y cuándo fue la última vez. Lo cancelado no cuenta: una
  // clienta cuya única compra se canceló no es clienta desde entonces.
  const fechas = useMemo(() => {
    const reales = ventas.filter(esCompraDeVerdad).map((v) => new Date(v.created_at)).sort((a, b) => a - b);
    return reales.length ? { desde: reales[0], ultima: reales[reales.length - 1] } : null;
  }, [ventas]);

  const entregasAbiertas = (datos?.entregas || []).filter(
    (e) => !["entregado", "cancelado", "no_entregado"].includes(e.delivery_status)
  );

  // ── El abono global ──
  const repartoLimpio = useMemo(
    () => Object.entries(reparto)
      .map(([sale_id, texto]) => ({ sale_id, amount: leerCifra(texto) }))
      .filter((r) => r.amount !== null && r.amount > 0),
    [reparto]
  );
  const sumaRepartida = repartoLimpio.reduce((s, r) => s + r.amount, 0);
  const problemaDelReparto = repartoLimpio.length > 0 ? revisarReparto(repartoLimpio, ventas) : null;
  // Una cifra que no se entiende no es cero: se detiene el guardado en vez de tragársela.
  const hayCifraIlegible = Object.values(reparto).some((t) => String(t).trim() !== "" && leerCifra(t) === null);

  const abrirCobro = () => {
    setReparto({});
    setCobrando(true);
  };

  const llenarTodo = () => {
    const todo = {};
    for (const r of repartirTodo(conDeuda)) todo[r.sale_id] = String(r.amount);
    setReparto(todo);
  };

  const guardarAbono = async () => {
    if (guardandoAbono || repartoLimpio.length === 0 || problemaDelReparto || hayCifraIlegible) return;
    setGuardandoAbono(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch("/api/panel/abono-global", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ reparto: repartoLimpio }),
      });
      const data = await res.json();
      if (res.ok) {
        setCobrando(false);
        setReparto({});
        avisar(
          data.liquidadas > 0
            ? `Se abonaron ${pesos(data.total)} y se liquidaron ${data.liquidadas} ${data.liquidadas === 1 ? "compra" : "compras"}`
            : `Se abonaron ${pesos(data.total)}`
        );
        cargar();
      } else {
        avisar(data.message || "No se pudo registrar el abono", "error");
        cargar();
      }
    } catch {
      avisar("Error de conexión", "error");
    }
    setGuardandoAbono(false);
  };

  // ── Editar sus datos ──
  const abrirEdicion = () => {
    const c = datos.cliente;
    setForm({
      id: c.id,
      name: c.name || "",
      instagram: (c.instagram || "").replace(/^@/, ""),
      phone: c.phone || "",
      // El campo de cajas es uno solo: hay que traerle las de los dos campos viejos
      // juntas, o al guardar se perderían las que viven en el segundo.
      box_1: cajasDeTexto(c.box_1, c.box_2).join(", "),
      box_2: "",
    });
    setChoqueDeCaja("");
    setEditando(true);
  };

  // El aviso de cajas ocupadas está hecho para que lo lea un humano: avisa, no detiene.
  const revisarCajas = async (valor) => {
    setChoqueDeCaja("");
    if (!valor.trim()) return;
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch(
        `/api/clients?checkBox=${encodeURIComponent(valor.trim())}&excludeId=${id}`,
        { headers: { "x-panel-token": token } }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (data.conflicts?.length > 0) {
        setChoqueDeCaja(
          data.conflicts.map((c) => `Caja ${c.caja}: ${c.instagram || c.name}`).join(" · ")
        );
      }
    } catch { /* el aviso es ayuda, no un candado: si no carga, no estorba */ }
  };

  const guardarDatos = async (e) => {
    e.preventDefault();
    if (guardandoDatos) return;
    setGuardandoDatos(true);
    try {
      const token = localStorage.getItem("panelToken") || "";
      const res = await fetch("/api/clients", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (res.ok) {
        setEditando(false);
        avisar("Datos actualizados");
        cargar();
      } else {
        avisar(data.message || "No se pudo guardar", "error");
      }
    } catch {
      avisar("Error de conexión", "error");
    }
    setGuardandoDatos(false);
  };

  if (cargando) {
    return (
      <main className="max-w-3xl mx-auto px-4 md:px-8 py-20 flex flex-col items-center gap-4">
        <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em]">Abriendo expediente…</p>
      </main>
    );
  }

  if (error || !datos) {
    return (
      <main className="max-w-3xl mx-auto px-4 md:px-8 py-20 text-center space-y-4">
        <p className="text-sm font-bold text-slate-500">{error || "No se encontró la clienta"}</p>
        <Link href="/panel/clientes" className="inline-block px-4 py-2 bg-slate-900 text-white text-xs font-black rounded-xl">
          ← Volver a Clientes
        </Link>
      </main>
    );
  }

  const c = datos.cliente;
  const sinNombre = (c.name || "").trim() || c.instagram || "Sin nombre";

  return (
    <main className="max-w-3xl mx-auto px-4 md:px-8 py-6 space-y-5 relative">
      {toast && (
        <div className={`fixed top-5 right-5 z-[90] px-5 py-3 rounded-2xl shadow-xl text-sm font-bold ${
          toast.tipo === "error" ? "bg-rose-500 text-white" : "bg-emerald-500 text-white"
        }`}>
          {toast.mensaje}
        </div>
      )}

      <Link href="/panel/clientes" className="inline-flex items-center gap-2 text-sm font-bold text-slate-400 hover:text-slate-900">
        <span>←</span> Clientes
      </Link>

      {/* ── Quién es ── */}
      <div className="bg-white border border-slate-200 rounded-3xl p-5 flex items-start justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-14 h-14 shrink-0 rounded-2xl bg-emerald-500 text-white flex items-center justify-center text-2xl font-black">
            {sinNombre.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-black text-slate-900 leading-tight truncate">{sinNombre}</h1>
            <p className="text-sm text-slate-500 font-bold truncate">
              {c.instagram ? (c.instagram.startsWith("@") ? c.instagram : "@" + c.instagram) : "Sin Instagram"}
              {c.phone && <span className="text-slate-400"> · {c.phone}</span>}
            </p>
            {fechas && (
              <p className="text-[11px] text-slate-400 mt-0.5">
                Clienta desde {soloFecha(fechas.desde)} · última compra {soloFecha(fechas.ultima)}
              </p>
            )}
          </div>
        </div>
        <button
          onClick={abrirEdicion}
          className="shrink-0 px-3 py-2 bg-slate-900 hover:bg-slate-700 text-white text-xs font-black rounded-xl transition-all active:scale-95"
        >
          ✏️ Editar
        </button>
      </div>

      {/* ── Los números, de un vistazo ── */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Compras</p>
          <p className="text-2xl font-black text-slate-900 tabular-nums">{resumen.cuantas}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Ha comprado</p>
          <p className="text-2xl font-black text-slate-900 tabular-nums">{pesos(resumen.comprado)}</p>
        </div>
        <div className={`rounded-2xl p-4 border ${resumen.deuda > 0 ? "bg-amber-50 border-amber-200" : "bg-white border-slate-200"}`}>
          <p className={`text-[10px] font-black uppercase tracking-widest ${resumen.deuda > 0 ? "text-amber-600" : "text-slate-400"}`}>Debe</p>
          <p className={`text-2xl font-black tabular-nums ${resumen.deuda > 0 ? "text-amber-900" : "text-slate-300"}`}>
            {pesos(resumen.deuda)}
          </p>
          {resumen.conDeuda > 0 && (
            <p className="text-[11px] font-bold text-amber-600 mt-0.5">
              en {resumen.conDeuda} {resumen.conDeuda === 1 ? "compra" : "compras"}
            </p>
          )}
        </div>
      </div>

      {resumen.deuda > 0 && (
        <button
          onClick={abrirCobro}
          className="w-full py-3.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-white font-black shadow-lg shadow-emerald-500/20 active:scale-[0.98] transition-all"
        >
          💵 Abonar a su deuda · {pesos(resumen.deuda)}
        </button>
      )}

      {/* ── Dónde está su mercancía ── */}
      {datos.guardado?.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-3xl overflow-hidden">
          <h2 className="px-5 py-3 text-[10px] font-black text-slate-400 uppercase tracking-widest border-b border-slate-100">
            En la bodega
          </h2>
          <div className="divide-y divide-slate-100">
            {datos.guardado.map((g, i) => (
              <div key={`${g.saleId || "ficha"}-${g.ubicacion}-${g.caja ?? ""}-${i}`} className="px-5 py-3 flex items-baseline gap-3 flex-wrap">
                <span className={`text-[10px] font-black uppercase px-2 py-1 rounded tabular-nums ${etiquetaDeLugar(g.ubicacion, g.caja).clase}`}>
                  {etiquetaDeLugar(g.ubicacion, g.caja).texto}
                </span>
                <span className="text-xs text-slate-500 leading-snug min-w-0">
                  {g.sinDetalle
                    ? "sin detalle de contenido"
                    : g.productos.map((p) => p.nombre).join(", ")}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Lo que trae agendado ── */}
      {entregasAbiertas.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-3xl overflow-hidden">
          <h2 className="px-5 py-3 text-[10px] font-black text-slate-400 uppercase tracking-widest border-b border-slate-100">
            Entregas agendadas
          </h2>
          <div className="divide-y divide-slate-100">
            {entregasAbiertas.map((e) => (
              <div key={e.id} className="px-5 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-800">
                    {new Date(e.date + "T12:00:00").toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "long" })}
                  </p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {e.type === "domicilio" ? "🏠 A domicilio" : e.type === "paqueteria" ? "📦 Paquetería" : "🏬 Bodega"}
                    {e.address && ` · ${e.address}${e.city ? ", " + e.city : ""}`}
                  </p>
                  {e.products && (
                    <p className="text-[11px] text-slate-500 truncate">Lleva: {e.products}</p>
                  )}
                </div>
                <span className="shrink-0 text-[10px] font-black uppercase px-2 py-1 rounded bg-sky-100 text-sky-700">
                  Pendiente
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── El historial ── */}
      <section className="bg-white border border-slate-200 rounded-3xl overflow-hidden">
        <h2 className="px-5 py-3 text-[10px] font-black text-slate-400 uppercase tracking-widest border-b border-slate-100 flex items-center justify-between">
          <span>Historial de compras</span>
          <span className="tabular-nums text-slate-300">{historial.length}</span>
        </h2>

        {historial.length === 0 ? (
          <div className="py-14 text-center">
            <span className="text-4xl block mb-3">🛍️</span>
            <p className="text-sm font-bold text-slate-400">Aún no tiene compras registradas</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {historial.map((v) => {
              const debe = loQueDebeLaVenta(v);
              const pendiente = esCompraDeVerdad(v) && faltaEntregarle(v);
              const cancelada = v.status === "cancelled";
              const estaAbierta = abierta === v.id;
              return (
                <div key={v.id} className={debe > 0 ? "bg-amber-50/40" : ""}>
                  <button
                    onClick={() => setAbierta(estaAbierta ? null : v.id)}
                    className="w-full px-5 py-3.5 flex items-center gap-3 text-left hover:bg-slate-50 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <span className="text-sm font-black text-slate-900 tabular-nums">{pesos(v.total)}</span>
                        <span className="text-[11px] text-slate-400">{soloFecha(v.created_at)}</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                        {cancelada ? (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-rose-100 text-rose-600">Cancelada</span>
                        ) : debe > 0 ? (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 tabular-nums">
                            Debe {pesos(debe)}
                          </span>
                        ) : (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">Pagada</span>
                        )}
                        {pendiente && !cancelada && (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">
                            Falta entregar
                          </span>
                        )}
                      </div>
                    </div>
                    <span className={`shrink-0 text-slate-300 transition-transform ${estaAbierta ? "rotate-180" : ""}`}>▾</span>
                  </button>

                  {estaAbierta && (
                    <div className="px-5 pb-4 space-y-3">
                      <div className="rounded-2xl bg-slate-50 border border-slate-200 divide-y divide-slate-200">
                        {(v.sale_items || []).map((it) => (
                          <div key={it.id} className="px-3 py-2 flex items-center justify-between gap-3">
                            <p className="text-xs font-bold text-slate-600 min-w-0">
                              <span className="text-emerald-500 mr-1.5">{it.quantity}×</span>
                              {it.products?.name || "Producto borrado"}
                              {it.product_variants?.name && (
                                <span className="text-indigo-500 font-semibold"> · {it.product_variants.name}</span>
                              )}
                            </p>
                            <span className="shrink-0 flex items-center gap-2">
                              {it.delivery_status === "delivered" ? (
                                <span className="text-[9px] font-black uppercase text-emerald-600">✓ Entregado</span>
                              ) : it.paquete_booking_id ? (
                                <span className="text-[9px] font-black uppercase text-indigo-500">🎁 En paquete</span>
                              ) : (
                                <span className="text-[9px] font-black uppercase text-amber-500">⌛ Pendiente</span>
                              )}
                              <span className="text-[10px] font-mono text-slate-400 tabular-nums">{pesos(it.unit_price)}</span>
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="flex items-center justify-between gap-3 text-[11px] flex-wrap">
                        <span className="text-slate-500 tabular-nums">
                          Pagado {pesos(loQuePagaron(v))} de {pesos(v.total)}
                          {(v.payments || []).length > 0 && ` · ${v.payments.length} ${v.payments.length === 1 ? "abono" : "abonos"}`}
                        </span>
                        <Link
                          href={`/panel/ventas/${v.id}`}
                          className="font-bold text-slate-500 hover:text-slate-900 underline underline-offset-2"
                        >
                          Ver venta completa →
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Abonar a toda la deuda ── */}
      {cobrando && (
        <div className="fixed inset-0 z-[80] bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
          <div className="bg-white w-full sm:max-w-lg sm:rounded-3xl rounded-t-3xl shadow-2xl flex flex-col max-h-[92vh]">
            <div className="shrink-0 p-5 border-b border-slate-200 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-black text-slate-900 leading-tight">Abonar a su deuda</h2>
                <p className="text-sm text-slate-500 font-bold mt-0.5 tabular-nums">
                  Debe {pesos(resumen.deuda)} en {conDeuda.length} {conDeuda.length === 1 ? "compra" : "compras"}
                </p>
              </div>
              <button onClick={() => setCobrando(false)}
                className="shrink-0 w-9 h-9 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500">✕</button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              <button
                onClick={llenarTodo}
                className="w-full py-3 rounded-2xl bg-slate-900 hover:bg-slate-700 text-white font-black text-sm active:scale-[0.98] transition-all"
              >
                Pagó todo · {pesos(resumen.deuda)}
              </button>
              <p className="text-[11px] text-slate-400 text-center leading-snug">
                O escribe cuánto le abonas a cada compra. Las que queden cubiertas se liquidan solas.
              </p>

              {conDeuda.map((v) => {
                const debe = loQueDebeLaVenta(v);
                const escrito = reparto[v.id] ?? "";
                const leido = leerCifra(escrito);
                const ilegible = String(escrito).trim() !== "" && leido === null;
                const pasado = leido !== null && leido > debe;
                return (
                  <div key={v.id} className="rounded-2xl border border-slate-200 p-3 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-700">{soloFecha(v.created_at)}</p>
                      <p className="text-[11px] text-amber-700 font-bold tabular-nums">debe {pesos(debe)}</p>
                    </div>
                    <div className="shrink-0 relative w-32">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Abono a la compra del ${soloFecha(v.created_at)}`}
                        value={escrito}
                        onChange={(e) => setReparto({ ...reparto, [v.id]: limpiarAlEscribir(e.target.value) })}
                        placeholder="0"
                        className={`w-full pl-7 pr-3 py-2 rounded-xl border text-sm font-bold text-right tabular-nums focus:outline-none ${
                          ilegible || pasado ? "border-rose-400 bg-rose-50" : "border-slate-200 bg-slate-50 focus:border-emerald-500"
                        }`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="shrink-0 p-5 border-t border-slate-200 space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-bold text-slate-500">Vas a abonar</span>
                <span className="font-black text-slate-900 tabular-nums">{pesos(sumaRepartida)}</span>
              </div>
              {(problemaDelReparto || hayCifraIlegible) && (
                <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                  {hayCifraIlegible ? "Hay una cantidad que no se entiende" : problemaDelReparto}
                </p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <button onClick={() => setCobrando(false)}
                  className="py-3 rounded-2xl border border-slate-200 text-slate-700 font-bold hover:bg-slate-50">
                  Cancelar
                </button>
                <button
                  onClick={guardarAbono}
                  disabled={repartoLimpio.length === 0 || !!problemaDelReparto || hayCifraIlegible || guardandoAbono}
                  className="py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-white font-black disabled:opacity-40"
                >
                  {guardandoAbono ? "Guardando…" : "Registrar abono"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Editar sus datos ── */}
      {editando && form && (
        <div className="fixed inset-0 z-[80] bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
          <form onSubmit={guardarDatos} className="bg-white w-full sm:max-w-md sm:rounded-3xl rounded-t-3xl shadow-2xl flex flex-col max-h-[92vh]">
            <div className="shrink-0 p-5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-lg font-black text-slate-900">Editar datos</h2>
              <button type="button" onClick={() => setEditando(false)}
                className="w-9 h-9 rounded-xl bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500">✕</button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              <input
                type="text" placeholder="Nombre completo" value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm focus:border-emerald-500 focus:outline-none"
              />
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-medium">@</span>
                <input
                  type="text" placeholder="usuario_ig" value={form.instagram}
                  onChange={(e) => setForm({ ...form, instagram: e.target.value.replace(/^@/, "") })}
                  className="w-full pl-8 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <input
                type="tel" placeholder="Teléfono" value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm focus:border-emerald-500 focus:outline-none"
              />
              <div>
                <label htmlFor="cajas" className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
                  Cajas
                </label>
                <input
                  id="cajas" type="text" placeholder="54, 7" value={form.box_1}
                  onChange={(e) => setForm({ ...form, box_1: e.target.value })}
                  onBlur={(e) => revisarCajas(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm tabular-nums focus:border-emerald-500 focus:outline-none"
                />
                {choqueDeCaja && (
                  <p className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 mt-2">
                    ⚠️ Ya hay mercancía de alguien más ahí — {choqueDeCaja}
                  </p>
                )}
              </div>
            </div>
            <div className="shrink-0 p-5 border-t border-slate-200 grid grid-cols-2 gap-3">
              <button type="button" onClick={() => setEditando(false)}
                className="py-3 rounded-2xl border border-slate-200 text-slate-700 font-bold hover:bg-slate-50">
                Cancelar
              </button>
              <button type="submit" disabled={guardandoDatos}
                className="py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-white font-black disabled:opacity-50">
                {guardandoDatos ? "Guardando…" : "Guardar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
