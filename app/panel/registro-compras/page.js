"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  costoEnPesos, costoEnDolares, comoSeCalculo,
  totalesDeLaVuelta, cotejarContraTickets, TAX,
} from "@/lib/registroCompras";
import { leerCifra, leerPiezas, limpiarAlEscribir, cifraIlegible } from "@/lib/cifras";

// Registro de compras: la vuelta a Estados Unidos, de abrirla a cuadrarla.
//
// Lo que se hacía antes: regresaban con las cajas y capturaban producto por producto
// directo en Inventario —buscar, abrir el modal, cambiar el costo, cambiar el stock,
// guardar, cerrar, repetir—, sacando el costo con una calculadora aparte. Al terminar no
// quedaba nada contra qué comparar los tickets.
//
// Aquí la captura no sale de esta pantalla: se escanea o se escribe, se teclean tres
// campos y Enter guarda y deja todo listo para el siguiente. La cuenta del dólar se
// enseña mientras se escribe, porque un "Guardado" encima de un cero es exactamente
// como se perdieron ocho muñequeras Coach. Ver lib/registroCompras.js.

const pesos = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dolares = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " USD";

async function api(ruta, opciones = {}) {
  const res = await fetch(ruta, {
    ...opciones,
    headers: {
      "Content-Type": "application/json",
      "x-panel-token": localStorage.getItem("panelToken") || "",
      ...(opciones.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Algo salió mal");
  return data;
}

export default function RegistroDeComprasPage() {
  const [cargando, setCargando] = useState(true);
  const [vuelta, setVuelta] = useState(null);
  const [historial, setHistorial] = useState([]);
  const [aviso, setAviso] = useState(null);
  const [esAdmin, setEsAdmin] = useState(false);

  useEffect(() => {
    setEsAdmin(localStorage.getItem("panelRole") === "admin");
    cargar();
  }, []);

  const cargar = async () => {
    try {
      const d = await api("/api/panel/registro-compras");
      setVuelta(d.vuelta);
      setHistorial(d.historial || []);
    } catch (e) {
      setAviso({ tipo: "error", texto: e.message });
    } finally {
      setCargando(false);
    }
  };

  // Capturan tres personas en tres computadoras. Hasta aquí cada pantalla solo se
  // enteraba de lo que capturaba ELLA: los totales de arriba se quedaban viejos en cuanto
  // alguien más guardaba algo, y un total que no cuenta a los otros dos no sirve para
  // cuadrar nada —que es para lo único que existe esta pantalla—.
  //
  // También resuelve lo de quien ya tenía la pantalla abierta antes de que se iniciara la
  // vuelta: su botón de "Iniciar registro" se convierte solo en la captura, sin recargar.
  useEffect(() => {
    const refrescar = () => {
      if (document.visibilityState === "visible") cargar();
    };
    const cada = setInterval(refrescar, 10000);
    // Al volver a la pestaña no se esperan los 10 segundos: lo primero que hace quien
    // regresa es mirar el total.
    document.addEventListener("visibilitychange", refrescar);
    return () => {
      clearInterval(cada);
      document.removeEventListener("visibilitychange", refrescar);
    };
  }, []);

  if (cargando) {
    return <div className="p-8 text-center text-slate-400">Cargando…</div>;
  }

  return (
    <div className="p-4 md:p-8 max-w-5xl mx-auto">
      <header className="mb-6">
        <h1 className="text-2xl md:text-3xl font-black text-slate-900">Registro de compras</h1>
        <p className="text-sm text-slate-500 mt-1">
          Lo que se trajo de la vuelta, y cuánto fue en dinero para cuadrarlo con los tickets.
        </p>
      </header>

      {aviso && (
        <div className={`mb-5 px-4 py-3 rounded-2xl text-sm font-semibold ${
          aviso.tipo === "error"
            ? "bg-rose-50 text-rose-700 border border-rose-200"
            : "bg-emerald-50 text-emerald-700 border border-emerald-200"
        }`}>
          {aviso.texto}
        </div>
      )}

      {vuelta
        ? <Capturando vuelta={vuelta} setVuelta={setVuelta} esAdmin={esAdmin} onCerrar={cargar} avisar={setAviso} />
        : <Abrir onAbierta={(v) => setVuelta(v)} avisar={setAviso} />}

      {historial.length > 0 && <Historial vueltas={historial} />}
    </div>
  );
}

/* ── Abrir la vuelta ─────────────────────────────────────────────────────────────── */

function Abrir({ onAbierta, avisar }) {
  const hoy = new Date();
  const meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
    "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const sugerido = `${meses[hoy.getMonth()][0].toUpperCase()}${meses[hoy.getMonth()].slice(1)} ${hoy.getFullYear()}`;

  const [nombre, setNombre] = useState(sugerido);
  const [dolar, setDolar] = useState("");
  const [tax, setTax] = useState(String(TAX * 100));
  const [guardando, setGuardando] = useState(false);

  const tipoCambio = leerCifra(dolar);
  const taxLeido = leerCifra(tax);
  const listo = tipoCambio !== null && tipoCambio > 0 && taxLeido !== null && taxLeido >= 0;

  const abrir = async () => {
    if (!listo) return;
    setGuardando(true);
    try {
      const d = await api("/api/panel/registro-compras", {
        method: "POST",
        body: JSON.stringify({ accion: "abrir", nombre, tipo_cambio: tipoCambio, tax: taxLeido / 100 }),
      });
      if (d.message) avisar({ tipo: "ok", texto: d.message });
      onAbierta(d.vuelta);
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-3xl p-6 md:p-8">
      <h2 className="text-lg font-black text-slate-900">Empezar una vuelta</h2>
      <p className="text-sm text-slate-500 mt-1 mb-6">
        El dólar se pregunta una sola vez y ya no se mueve: con él se saca el costo de todo
        lo que captures hoy.
      </p>

      <div className="space-y-4">
        <Campo etiqueta="¿Cómo le llamamos?">
          <input
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            className="w-full px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-semibold"
            placeholder="Diciembre 2026"
          />
        </Campo>

        <div className="grid grid-cols-2 gap-4">
          <Campo etiqueta="¿A cuánto salió el dólar?">
            <input
              value={dolar}
              onChange={(e) => setDolar(limpiarAlEscribir(e.target.value))}
              inputMode="decimal"
              autoFocus
              className="w-full px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-black text-lg"
              placeholder="19.50"
            />
          </Campo>
          <Campo etiqueta="Tax">
            <div className="relative">
              <input
                value={tax}
                onChange={(e) => setTax(limpiarAlEscribir(e.target.value))}
                inputMode="decimal"
                className="w-full px-4 py-3 pr-10 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-black text-lg"
              />
              <span className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 font-bold">%</span>
            </div>
          </Campo>
        </div>

        {listo && (
          <p className="text-sm text-slate-500 bg-slate-50 rounded-2xl px-4 py-3">
            Un producto de <strong>$20 USD</strong> de etiqueta te va a quedar en{" "}
            <strong className="text-slate-900">
              {pesos(costoEnPesos({ usd: 20, tipoCambio, tax: taxLeido / 100 }))}
            </strong>
          </p>
        )}

        <button
          onClick={abrir}
          disabled={!listo || guardando}
          className="w-full bg-slate-900 text-white font-black py-4 rounded-2xl disabled:opacity-30 active:scale-[0.99] transition-transform"
        >
          {guardando ? "Abriendo…" : "Iniciar registro"}
        </button>
      </div>
    </div>
  );
}

/* ── Capturando ──────────────────────────────────────────────────────────────────── */

function Capturando({ vuelta, setVuelta, esAdmin, onCerrar, avisar }) {
  const [cerrando, setCerrando] = useState(false);
  const [descartando, setDescartando] = useState(false);
  const totales = useMemo(() => totalesDeLaVuelta(vuelta.items), [vuelta.items]);

  return (
    <>
      <div className="bg-slate-900 text-white rounded-3xl p-5 md:p-6 mb-5">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-400">Vuelta abierta</p>
            <h2 className="text-xl font-black">{vuelta.nombre}</h2>
            <p className="text-xs text-slate-400 mt-1">
              Dólar a {Number(vuelta.tipo_cambio).toFixed(2)} · tax {Math.round(Number(vuelta.tax) * 100)}%
              {vuelta.abierta_por ? ` · la abrió ${vuelta.abierta_por}` : ""}
            </p>
            {/* Que se vea que el total NO es solo lo tuyo: si alguien cree que está
                contando aparte, va a volver a capturar lo que otro ya capturó. */}
            <p className="text-xs text-emerald-400/80 mt-1.5 font-semibold">
              Cuenta lo que capturan todos · se actualiza solo
            </p>
          </div>
          {esAdmin && (
            <div className="shrink-0 flex gap-2">
              <button
                onClick={() => setDescartando(true)}
                className="bg-white/5 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 text-xs font-black px-3 py-2.5 rounded-xl transition-colors"
              >
                Descartar
              </button>
              <button
                onClick={() => setCerrando(true)}
                className="bg-white/10 hover:bg-white/20 text-white text-xs font-black px-4 py-2.5 rounded-xl transition-colors"
              >
                Terminar registro
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Total etiqueta="Productos" valor={totales.productos} />
          <Total etiqueta="Piezas" valor={totales.piezas} />
          <Total etiqueta="En pesos" valor={pesos(totales.mxn)} />
          <Total etiqueta="En dólares" valor={dolares(totales.usd)} resaltado />
        </div>
      </div>

      {descartando && (
        <Descartar
          vuelta={vuelta}
          onListo={() => { setDescartando(false); onCerrar(); }}
          onCancelar={() => setDescartando(false)}
          avisar={avisar}
        />
      )}

      {cerrando
        ? <Cerrar vuelta={vuelta} setVuelta={setVuelta} onListo={() => { setCerrando(false); onCerrar(); }}
                  onCancelar={() => setCerrando(false)} avisar={avisar} />
        : <Captura vuelta={vuelta} setVuelta={setVuelta} avisar={avisar} />}

      <Capturado vuelta={vuelta} setVuelta={setVuelta} avisar={avisar} />
    </>
  );
}

function Total({ etiqueta, valor, resaltado }) {
  return (
    <div className={`rounded-2xl px-4 py-3 ${resaltado ? "bg-emerald-500/20 border border-emerald-400/30" : "bg-white/5"}`}>
      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{etiqueta}</p>
      <p className={`font-black text-lg leading-tight mt-0.5 ${resaltado ? "text-emerald-300" : "text-white"}`}>{valor}</p>
    </div>
  );
}

/* ── Descartar la vuelta ─────────────────────────────────────────────────────────── */

// Capturar NO es inocuo: cada renglón le sumó stock de verdad a un producto de verdad y
// le reescribió el costo. Por eso esto no dice "borrar": dice qué se va a DESHACER, con
// los números delante, y obliga a escribirlo. Un botón de borrar sin esa cuenta deja
// mercancía fantasma en el inventario que nadie va a poder explicar después.
function Descartar({ vuelta, onListo, onCancelar, avisar }) {
  const [texto, setTexto] = useState("");
  const [yendo, setYendo] = useState(false);
  const t = totalesDeLaVuelta(vuelta.items);
  const nuevos = (vuelta.items || []).filter((i) => i.es_nuevo).length;

  const descartar = async () => {
    setYendo(true);
    try {
      const d = await api("/api/panel/registro-compras", {
        method: "PUT",
        body: JSON.stringify({ accion: "descartar", id: vuelta.id }),
      });
      const r = d.resumen || {};
      avisar({
        tipo: "ok",
        texto: `Se descartó "${r.nombre}": se devolvieron ${r.piezas} piezas en ${r.renglones} renglones`
          + (r.productos_borrados ? ` y se quitaron ${r.productos_borrados} productos nuevos.` : "."),
      });
      onListo();
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
      setYendo(false);
    }
  };

  return (
    <div className="bg-white border-2 border-rose-300 rounded-3xl p-5 md:p-6 mb-5">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h3 className="font-black text-rose-700 text-lg">Descartar esta vuelta</h3>
          <p className="text-sm text-slate-600 mt-1">
            No solo se borra el registro: se deshace todo lo que le hizo a tu inventario.
          </p>
        </div>
        <button onClick={onCancelar} className="shrink-0 text-slate-400 hover:text-slate-700 text-2xl leading-none">×</button>
      </div>

      <div className="bg-rose-50 rounded-2xl px-4 py-4 mb-4 space-y-1.5">
        <p className="text-sm font-bold text-rose-900">Se van a deshacer:</p>
        <ul className="text-sm text-rose-800 space-y-1 list-disc pl-5">
          <li><strong>{t.piezas} {t.piezas === 1 ? "pieza" : "piezas"}</strong> que se le quitarán a los productos</li>
          <li>El costo de <strong>{t.productos} {t.productos === 1 ? "renglón" : "renglones"}</strong> vuelve a como estaba antes</li>
          {nuevos > 0 && (
            <li><strong>{nuevos} {nuevos === 1 ? "producto nuevo" : "productos nuevos"}</strong> se {nuevos === 1 ? "borra" : "borran"}, si nadie alcanzó a venderlos</li>
          )}
          <li>Los tickets y la vuelta completa desaparecen</li>
        </ul>
      </div>

      <label className="block text-xs font-black uppercase tracking-widest text-slate-400 mb-1.5">
        Escribe DESCARTAR para confirmar
      </label>
      <input
        value={texto}
        onChange={(e) => setTexto(e.target.value.toUpperCase())}
        className="w-full px-4 py-3 rounded-2xl border border-slate-200 focus:border-rose-500 focus:outline-none font-black tracking-widest mb-4"
        placeholder="DESCARTAR"
      />

      <button
        onClick={descartar}
        disabled={texto !== "DESCARTAR" || yendo}
        className="w-full bg-rose-600 text-white font-black py-4 rounded-2xl disabled:opacity-30 active:scale-[0.99] transition-transform"
      >
        {yendo ? "Deshaciendo…" : "Sí, descartar y devolver todo"}
      </button>
    </div>
  );
}

/* ── El renglón que se está capturando ───────────────────────────────────────────── */

function Captura({ vuelta, setVuelta, avisar }) {
  const [busqueda, setBusqueda] = useState("");
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [elegido, setElegido] = useState(null);     // { producto, variante }
  const [nuevo, setNuevo] = useState(null);         // { nombre } cuando se da de alta
  const [categorias, setCategorias] = useState([]);
  const cajaBusqueda = useRef(null);

  // Campos del renglón
  const [usd, setUsd] = useState("");
  const [precio, setPrecio] = useState("");
  const [piezas, setPiezas] = useState("");
  const [categoria, setCategoria] = useState("");
  const [codigo, setCodigo] = useState("");
  const [guardando, setGuardando] = useState(false);
  const campoUsd = useRef(null);

  useEffect(() => {
    api("/api/panel/registro-compras/buscar?categorias=1")
      .then((d) => setCategorias(d.categorias || []))
      .catch(() => {});
  }, []);

  // Se busca sola mientras se escribe. Un escáner teclea el código completo de un golpe,
  // así que si lo que llegó ES un código, se salta directo a los campos.
  useEffect(() => {
    const q = busqueda.trim();
    if (q.length < 2 || elegido || nuevo) { setResultados([]); return; }
    let vivo = true;
    setBuscando(true);
    const t = setTimeout(async () => {
      try {
        const d = await api(`/api/panel/registro-compras/buscar?q=${encodeURIComponent(q)}`);
        if (!vivo) return;
        setResultados(d.productos || []);
        if (d.porCodigo) {
          const p = (d.productos || []).find((x) => x.id === d.porCodigo.producto);
          if (p) escoger(p, d.porCodigo.variante
            ? (p.product_variants || []).find((v) => v.id === d.porCodigo.variante) || null
            : null);
        }
      } catch { /* se ve en la lista vacía */ }
      finally { if (vivo) setBuscando(false); }
    }, 250);
    return () => { vivo = false; clearTimeout(t); };
  }, [busqueda, elegido, nuevo]);

  const escoger = (producto, variante) => {
    setElegido({ producto, variante: variante || null });
    setResultados([]);
    // El precio se prellena con el que ya tiene: normalmente se deja igual, a veces cambia.
    const fuente = variante || producto;
    setPrecio(fuente.price ? String(fuente.price) : "");
    setUsd("");
    setPiezas("");
    setTimeout(() => campoUsd.current?.focus(), 50);
  };

  const limpiar = () => {
    setElegido(null); setNuevo(null); setBusqueda("");
    setUsd(""); setPrecio(""); setPiezas(""); setCategoria(""); setCodigo("");
    setTimeout(() => cajaBusqueda.current?.focus(), 50);
  };

  const darDeAlta = () => {
    setNuevo({ nombre: busqueda.trim() });
    setResultados([]);
    setUsd(""); setPrecio(""); setPiezas(""); setCategoria(categorias[0] || "General");
    setTimeout(() => campoUsd.current?.focus(), 50);
  };

  // La cuenta en vivo, para que se vea que quedó bien ANTES de guardar.
  const tipoCambio = Number(vuelta.tipo_cambio);
  const tax = Number(vuelta.tax);
  const explicacion = usd.trim() ? comoSeCalculo({ usd, tipoCambio, tax }) : null;
  const unitario = costoEnPesos({ usd, tipoCambio, tax });
  const nPiezas = leerPiezas(piezas);
  const totalRenglon = unitario !== null && nPiezas ? unitario * nPiezas : null;

  const puedeGuardar = !guardando && (elegido || nuevo)
    && unitario !== null && nPiezas !== null && nPiezas > 0
    && !cifraIlegible(precio)
    && (!nuevo || (nuevo.nombre && categoria));

  const guardar = async () => {
    if (!puedeGuardar) return;
    setGuardando(true);
    try {
      const cuerpo = nuevo
        ? { nombre: nuevo.nombre, category: categoria, barcode: codigo.trim() || null, es_nuevo: true }
        : {
            product_id: elegido.producto.id,
            variant_id: elegido.variante?.id || null,
            nombre: elegido.variante
              ? `${elegido.producto.name} · ${elegido.variante.name}`
              : elegido.producto.name,
          };
      const d = await api("/api/panel/registro-compras", {
        method: "POST",
        body: JSON.stringify({
          accion: "capturar", compra_id: vuelta.id,
          cantidad: piezas, costo_usd: usd, precio: precio || null, ...cuerpo,
        }),
      });
      setVuelta(d.vuelta);
      avisar(null);
      limpiar();
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
    } finally {
      setGuardando(false);
    }
  };

  const alTeclear = (e) => {
    // Enter avanza; en el último campo, guarda. Así la captura no toca el ratón.
    if (e.key === "Enter") { e.preventDefault(); guardar(); }
    if (e.key === "Escape") limpiar();
  };

  /* Buscando */
  if (!elegido && !nuevo) {
    return (
      <div className="bg-white border border-slate-200 rounded-3xl p-5 md:p-6 mb-5">
        <label className="block text-xs font-black uppercase tracking-widest text-slate-400 mb-2">
          ¿Qué producto traes en la mano?
        </label>
        <input
          ref={cajaBusqueda}
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
          autoFocus
          className="w-full px-4 py-4 rounded-2xl border-2 border-slate-200 focus:border-emerald-500 focus:outline-none font-semibold text-lg"
          placeholder="Escanea el código o escribe el nombre…"
        />

        {buscando && <p className="mt-3 text-sm text-slate-400">Buscando…</p>}

        {resultados.length > 0 && (
          <div className="mt-3 space-y-2 max-h-80 overflow-y-auto">
            {resultados.map((p) => (
              <Resultado key={p.id} producto={p} onEscoger={escoger} />
            ))}
          </div>
        )}

        {!buscando && busqueda.trim().length >= 2 && resultados.length === 0 && (
          <div className="mt-4 bg-amber-50 border border-amber-200 rounded-2xl p-4">
            <p className="text-sm font-bold text-amber-900">No hay nada que se llame así.</p>
            <p className="text-xs text-amber-700 mt-1 mb-3">
              Si es producto nuevo, se da de alta aquí mismo sin salirte de la pantalla.
            </p>
            <button
              onClick={darDeAlta}
              className="bg-amber-500 text-white font-black text-sm px-4 py-2.5 rounded-xl active:scale-[0.98] transition-transform"
            >
              + Dar de alta &ldquo;{busqueda.trim()}&rdquo;
            </button>
          </div>
        )}
      </div>
    );
  }

  /* Capturando el renglón */
  const titulo = nuevo ? nuevo.nombre
    : elegido.variante ? `${elegido.producto.name} · ${elegido.variante.name}` : elegido.producto.name;
  const actual = nuevo ? null : (elegido.variante || elegido.producto);

  return (
    <div className="bg-white border-2 border-emerald-500 rounded-3xl p-5 md:p-6 mb-5">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          {nuevo && (
            <span className="inline-block bg-amber-100 text-amber-800 text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg mb-1.5">
              Producto nuevo
            </span>
          )}
          <h3 className="font-black text-slate-900 text-lg leading-tight">{titulo}</h3>
          {actual && (
            <p className="text-xs text-slate-500 mt-1">
              Tiene {actual.stock ?? 0} en existencia · costaba {pesos(actual.cost)}
            </p>
          )}
        </div>
        <button onClick={limpiar} className="shrink-0 text-slate-400 hover:text-slate-700 text-2xl leading-none">×</button>
      </div>

      {/* Variantes: si el producto tiene colores o tallas, hay que decir cuál */}
      {!nuevo && (elegido.producto.product_variants || []).length > 0 && (
        <div className="mb-4">
          <p className="text-xs font-black uppercase tracking-widest text-slate-400 mb-2">
            {elegido.producto.product_variants[0].option_type || "Variante"}
          </p>
          <div className="flex flex-wrap gap-2">
            {elegido.producto.product_variants.map((v) => (
              <button
                key={v.id}
                onClick={() => escoger(elegido.producto, v)}
                className={`px-3 py-2 rounded-xl text-sm font-bold border transition-colors ${
                  elegido.variante?.id === v.id
                    ? "bg-emerald-500 text-white border-emerald-500"
                    : "bg-white text-slate-700 border-slate-200 hover:border-slate-400"
                }`}
              >
                {v.name} <span className="opacity-60 font-medium">({v.stock ?? 0})</span>
              </button>
            ))}
          </div>
          {!elegido.variante && (
            <p className="text-xs text-rose-600 font-semibold mt-2">
              Escoge cuál, para que el costo y las piezas le toquen a la correcta.
            </p>
          )}
        </div>
      )}

      {nuevo && (
        <div className="grid md:grid-cols-2 gap-4 mb-4">
          <Campo etiqueta="Categoría">
            <select
              value={categoria}
              onChange={(e) => setCategoria(e.target.value)}
              className="w-full px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-semibold bg-white"
            >
              {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Campo>
          <Campo etiqueta="Código de barras (opcional)">
            <input
              value={codigo}
              onChange={(e) => setCodigo(e.target.value)}
              className="w-full px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-semibold"
              placeholder="Escanéalo"
            />
          </Campo>
        </div>
      )}

      <div className="grid grid-cols-3 gap-3">
        <Campo etiqueta="Costo USD">
          <input
            ref={campoUsd}
            value={usd}
            onChange={(e) => setUsd(limpiarAlEscribir(e.target.value))}
            onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
            inputMode="decimal"
            className="w-full px-3 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-black text-lg"
            placeholder="20.00"
          />
        </Campo>
        <Campo etiqueta="Precio venta">
          <input
            value={precio}
            onChange={(e) => setPrecio(limpiarAlEscribir(e.target.value))}
            onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
            inputMode="decimal"
            className="w-full px-3 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-black text-lg"
            placeholder="0.00"
          />
        </Campo>
        <Campo etiqueta="Piezas">
          <input
            value={piezas}
            onChange={(e) => setPiezas(limpiarAlEscribir(e.target.value))}
            onKeyDown={alTeclear}
            inputMode="numeric"
            className="w-full px-3 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-black text-lg"
            placeholder="1"
          />
        </Campo>
      </div>

      {/* La cuenta, a la vista. Un "Guardado" encima de un cero no se nota nunca. */}
      {explicacion && (
        <div className="mt-4 bg-slate-50 rounded-2xl px-4 py-3">
          <p className="text-sm text-slate-600 font-mono">{explicacion}</p>
          {totalRenglon !== null && (
            <p className="text-sm font-black text-slate-900 mt-1">
              {nPiezas} {nPiezas === 1 ? "pieza" : "piezas"} = {pesos(totalRenglon)}
              <span className="text-slate-400 font-bold ml-2">
                ({dolares(costoEnDolares({ usd, tax }) * nPiezas)})
              </span>
            </p>
          )}
        </div>
      )}

      {cifraIlegible(usd) && (
        <p className="mt-3 text-sm font-bold text-rose-600">El costo no se entendió. Escríbelo otra vez.</p>
      )}

      <button
        onClick={guardar}
        disabled={!puedeGuardar}
        className="mt-4 w-full bg-emerald-500 text-white font-black py-4 rounded-2xl disabled:opacity-30 active:scale-[0.99] transition-transform"
      >
        {guardando ? "Guardando…" : "Guardar y seguir"}
      </button>
      <p className="text-center text-xs text-slate-400 mt-2">
        Enter en Piezas guarda. Esc cancela.
      </p>
    </div>
  );
}

function Resultado({ producto, onEscoger }) {
  const variantes = producto.product_variants || [];
  return (
    <button
      onClick={() => onEscoger(producto, null)}
      className="w-full text-left px-4 py-3 rounded-2xl border border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 transition-colors"
    >
      <p className="font-bold text-slate-900 text-sm leading-tight">{producto.name}</p>
      <p className="text-xs text-slate-500 mt-0.5">
        {producto.category || "Sin categoría"} · {producto.stock ?? 0} en existencia
        {variantes.length > 0
          ? ` · ${variantes.length} variantes`
          : ` · costaba ${pesos(producto.cost)}`}
      </p>
    </button>
  );
}

/* ── Lo que ya se capturó ────────────────────────────────────────────────────────── */

function Capturado({ vuelta, setVuelta, avisar }) {
  const [deshaciendo, setDeshaciendo] = useState(null);
  if (!vuelta.items.length) return null;

  const deshacer = async (item) => {
    setDeshaciendo(item.id);
    try {
      await api(`/api/panel/registro-compras?item=${item.id}`, { method: "DELETE" });
      const d = await api(`/api/panel/registro-compras?id=${vuelta.id}`);
      setVuelta(d.vuelta);
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
    } finally {
      setDeshaciendo(null);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-3xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-100">
        <h3 className="font-black text-slate-900">Capturado en esta vuelta</h3>
      </div>
      <div className="divide-y divide-slate-100 max-h-[32rem] overflow-y-auto">
        {vuelta.items.map((i) => (
          <div key={i.id} className="px-5 py-3 flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-bold text-sm text-slate-900 leading-tight truncate">
                {i.nombre}
                {i.es_nuevo && <span className="ml-2 text-[10px] font-black uppercase text-amber-600">nuevo</span>}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                {i.cantidad} × {pesos(i.costo_mxn)} · ${Number(i.costo_usd).toFixed(2)} USD de etiqueta
                {i.capturado_por ? ` · ${i.capturado_por}` : ""}
              </p>
            </div>
            <p className="shrink-0 font-black text-sm text-slate-900">
              {pesos(Number(i.costo_mxn) * Number(i.cantidad))}
            </p>
            {vuelta.estado === "abierta" && (
              <button
                onClick={() => deshacer(i)}
                disabled={deshaciendo === i.id}
                className="shrink-0 text-xs font-bold text-slate-400 hover:text-rose-600 disabled:opacity-40"
                title="Deshacer: le devuelve las piezas al inventario"
              >
                {deshaciendo === i.id ? "…" : "deshacer"}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Cerrar y cuadrar contra los tickets ─────────────────────────────────────────── */

function Cerrar({ vuelta, setVuelta, onListo, onCancelar, avisar }) {
  const [tienda, setTienda] = useState("");
  const [monto, setMonto] = useState("");
  const [motivo, setMotivo] = useState("");
  const [notas, setNotas] = useState("");
  const [guardando, setGuardando] = useState(false);

  const cuenta = useMemo(
    () => cotejarContraTickets({ items: vuelta.items, tickets: vuelta.tickets, tipoCambio: vuelta.tipo_cambio }),
    [vuelta]
  );

  const agregarTicket = async () => {
    const m = leerCifra(monto);
    if (m === null || m <= 0) return;
    try {
      const d = await api("/api/panel/registro-compras", {
        method: "POST",
        body: JSON.stringify({ accion: "ticket", compra_id: vuelta.id, tienda, monto_usd: m }),
      });
      setVuelta(d.vuelta);
      setTienda(""); setMonto("");
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
    }
  };

  const quitarTicket = async (id) => {
    try {
      await api(`/api/panel/registro-compras?ticket=${id}`, { method: "DELETE" });
      const d = await api(`/api/panel/registro-compras?id=${vuelta.id}`);
      setVuelta(d.vuelta);
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
    }
  };

  const cerrar = async () => {
    setGuardando(true);
    try {
      await api("/api/panel/registro-compras", {
        method: "PATCH",
        body: JSON.stringify({ id: vuelta.id, motivo, notas }),
      });
      onListo();
    } catch (e) {
      avisar({ tipo: "error", texto: e.message });
      setGuardando(false);
    }
  };

  const falta = cuenta.diferencia.usd;
  const hayTickets = cuenta.tickets.cuantos > 0;

  return (
    <div className="bg-white border border-slate-200 rounded-3xl p-5 md:p-6 mb-5">
      <div className="flex items-start justify-between gap-3 mb-5">
        <div>
          <h3 className="font-black text-slate-900 text-lg">Cuadrar contra los tickets</h3>
          <p className="text-sm text-slate-500 mt-1">
            Solo el total de cada ticket. No hace falta decir qué producto salió de cuál.
          </p>
        </div>
        <button onClick={onCancelar} className="shrink-0 text-slate-400 hover:text-slate-700 text-2xl leading-none">×</button>
      </div>

      <div className="flex gap-2 mb-4">
        <input
          value={tienda}
          onChange={(e) => setTienda(e.target.value)}
          className="flex-1 px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-semibold"
          placeholder="Tienda (Ross, Marshalls…)"
        />
        <input
          value={monto}
          onChange={(e) => setMonto(limpiarAlEscribir(e.target.value))}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); agregarTicket(); } }}
          inputMode="decimal"
          className="w-36 px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none font-black"
          placeholder="USD"
        />
        <button
          onClick={agregarTicket}
          className="bg-slate-900 text-white font-black px-5 rounded-2xl active:scale-[0.98] transition-transform"
        >
          +
        </button>
      </div>

      {vuelta.tickets.length > 0 && (
        <div className="mb-5 space-y-1.5">
          {vuelta.tickets.map((t) => (
            <div key={t.id} className="flex items-center gap-3 px-4 py-2 bg-slate-50 rounded-xl">
              <span className="flex-1 text-sm font-semibold text-slate-700">{t.tienda || "Ticket"}</span>
              <span className="font-black text-sm text-slate-900">${Number(t.monto_usd).toFixed(2)}</span>
              <button onClick={() => quitarTicket(t.id)} className="text-slate-300 hover:text-rose-500 text-lg leading-none">×</button>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 overflow-hidden mb-5">
        <Renglon etiqueta="Producto registrado"
                 usd={cuenta.registrado.usd} mxn={cuenta.registrado.mxn}
                 nota={`${cuenta.registrado.piezas} piezas en ${cuenta.registrado.productos} renglones`} />
        <Renglon etiqueta="Lo que dicen los tickets"
                 usd={cuenta.tickets.usd} mxn={cuenta.tickets.mxn}
                 nota={hayTickets ? `${cuenta.tickets.cuantos} tickets` : "todavía no capturas ninguno"} />
        <div className={`px-4 py-4 ${
          !hayTickets ? "bg-slate-50"
            : Math.abs(falta) < 0.01 ? "bg-emerald-50"
            : falta > 0 ? "bg-rose-50" : "bg-amber-50"
        }`}>
          <div className="flex items-baseline justify-between gap-3">
            <p className="font-black text-slate-900">
              {!hayTickets ? "Diferencia"
                : Math.abs(falta) < 0.01 ? "Cuadra exacto"
                : falta > 0 ? "Falta por explicar" : "Registraste de más"}
            </p>
            <div className="text-right">
              <p className={`font-black text-xl ${
                !hayTickets ? "text-slate-400"
                  : Math.abs(falta) < 0.01 ? "text-emerald-600"
                  : falta > 0 ? "text-rose-600" : "text-amber-600"
              }`}>
                {dolares(Math.abs(falta))}
              </p>
              <p className="text-xs text-slate-500 font-bold">
                {pesos(Math.abs(cuenta.diferencia.mxn))}
                {hayTickets && ` · ${Math.abs(cuenta.diferencia.porcentaje)}%`}
              </p>
            </div>
          </div>
        </div>
      </div>

      {hayTickets && Math.abs(falta) >= 0.01 && (
        <div className="space-y-3 mb-5">
          <p className="text-sm text-slate-600">
            Una diferencia no siempre es un faltante. Dinos qué fue, para que el número
            signifique algo cuando lo vuelvas a ver.
          </p>
          <div className="flex flex-wrap gap-2">
            {["Faltante o robo", "Mercancía sin registrar", "No es inventario", "Error de captura", "No sé"].map((m) => (
              <button
                key={m}
                onClick={() => setMotivo(m)}
                className={`px-3 py-2 rounded-xl text-sm font-bold border transition-colors ${
                  motivo === m ? "bg-slate-900 text-white border-slate-900"
                    : "bg-white text-slate-700 border-slate-200 hover:border-slate-400"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <textarea
            value={notas}
            onChange={(e) => setNotas(e.target.value)}
            rows={2}
            className="w-full px-4 py-3 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:outline-none text-sm"
            placeholder="Nota (opcional)"
          />
        </div>
      )}

      <button
        onClick={cerrar}
        disabled={guardando}
        className="w-full bg-slate-900 text-white font-black py-4 rounded-2xl disabled:opacity-40 active:scale-[0.99] transition-transform"
      >
        {guardando ? "Cerrando…" : "Cerrar la vuelta"}
      </button>
      <p className="text-center text-xs text-slate-400 mt-2">
        Una vez cerrada ya no se le pueden agregar productos.
      </p>
    </div>
  );
}

function Renglon({ etiqueta, usd, mxn, nota }) {
  return (
    <div className="px-4 py-3 border-b border-slate-100 flex items-baseline justify-between gap-3">
      <div>
        <p className="font-bold text-slate-800 text-sm">{etiqueta}</p>
        <p className="text-xs text-slate-400">{nota}</p>
      </div>
      <div className="text-right">
        <p className="font-black text-slate-900">{dolares(usd)}</p>
        <p className="text-xs text-slate-500 font-bold">{pesos(mxn)}</p>
      </div>
    </div>
  );
}

/* ── Historial ───────────────────────────────────────────────────────────────────── */

function Historial({ vueltas }) {
  return (
    <div className="mt-8">
      <h3 className="font-black text-slate-900 mb-3">Vueltas anteriores</h3>
      <div className="space-y-2">
        {vueltas.map((v) => (
          <div key={v.id} className="bg-white border border-slate-200 rounded-2xl px-5 py-4">
            <div className="flex items-baseline justify-between gap-3">
              <div>
                <p className="font-black text-slate-900">{v.nombre}</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Dólar a {Number(v.tipo_cambio).toFixed(2)} · tax {Math.round(Number(v.tax) * 100)}%
                  {v.cerrada_at && ` · cerrada el ${new Date(v.cerrada_at).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" })}`}
                </p>
              </div>
              {v.motivo && (
                <span className="shrink-0 text-xs font-bold text-slate-500 bg-slate-100 px-3 py-1.5 rounded-lg">
                  {v.motivo}
                </span>
              )}
            </div>
            {v.notas && <p className="text-sm text-slate-600 mt-2">{v.notas}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

function Campo({ etiqueta, children }) {
  return (
    <div>
      <label className="block text-xs font-black uppercase tracking-widest text-slate-400 mb-1.5">{etiqueta}</label>
      {children}
    </div>
  );
}
