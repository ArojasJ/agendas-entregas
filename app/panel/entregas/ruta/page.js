"use client";
import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { geoAddress } from "@/lib/address";
import { decodePanelTokenUnsafe } from "@/lib/panelToken";
import { TIPO_PARADA_PAQUETERIA } from "@/lib/constants";
import CobroPendiente from "../../CobroPendiente";
import MapaDeLaRuta from "./MapaDeLaRuta";
import { cargarGoogleMaps } from "@/lib/ruta/googleMaps";
import { linkDeLaUbicacion } from "@/lib/ruta/coordenadas";
import { vibrar, mantenerPantallaEncendida, encolar, cuantasEsperan, vaciarCola } from "@/lib/ruta/telefono";

const ORIGIN = "25.5464865,-103.4497847";
const DESTINATION = "25.572988616868752,-103.51420759387985";
const ORIGIN_LABEL = "B";

// Las mismas de arriba, ya partidas, para el mapa. Se dejan como constantes del módulo
// a propósito: un objeto nuevo en cada render reconstruiría el mapa y le quitaría al
// repartidor el acercamiento que acaba de hacer.
const [oLat, oLng] = ORIGIN.split(",").map(Number);
const [dLat, dLng] = DESTINATION.split(",").map(Number);
const ORIGEN_PUNTO = { lat: oLat, lng: oLng };
const DESTINO_PUNTO = { lat: dLat, lng: dLng };

function getPanelToken() {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("panelToken") || "";
}

function getTodayInputDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function stopLabel(idx) {
  if (idx < 9) return String(idx + 1);
  return String.fromCharCode(65 + (idx - 9)); // A, B, C...
}


// El pin se SACA del campo: "Cto. https://maps.app.goo.gl/…" trae el link bueno, pero
// pedirle que empiece con http lo daba por inexistente y mandaba al repartidor a la
// dirección tecleada. Ver linkDeLaUbicacion() en lib/ruta/coordenadas.js.
function isValidUrl(url) {
  return linkDeLaUbicacion(url) !== null;
}

function isDone(bk) {
  return bk.delivery_status === "entregado" || bk.delivery_status === "no_entregado";
}

function buildNavUrl(booking) {
  return linkDeLaUbicacion(booking.location_url) || geoAddress(booking) || null;
}

function openNavigation(booking) {
  const pinUrl = linkDeLaUbicacion(booking.location_url);
  const parts = pinUrl ? null : geoAddress(booking);
  if (!pinUrl && !parts) return;

  // Navegar en la misma pestaña: abrir una nueva deja la ruta en segundo plano y el
  // navegador la descarta durante el trayecto. Así el botón "atrás" la recupera.
  const webUrl = pinUrl
    || `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(parts)}&travelmode=driving`;

  if (!parts || !/iPad|iPhone|iPod/.test(navigator.userAgent)) {
    window.location.href = webUrl;
    return;
  }

  // comgooglemaps:// abre la app de Maps directo. El respaldo web solo debe correr si
  // ese esquema no existe — si la app abrió, la página queda oculta y hay que cancelarlo.
  let timer;
  const onHide = () => {
    if (!document.hidden) return;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onHide);
  };
  document.addEventListener("visibilitychange", onHide);
  timer = setTimeout(() => {
    document.removeEventListener("visibilitychange", onHide);
    window.location.href = webUrl;
  }, 1500);

  window.location.href = `comgooglemaps://?daddr=${encodeURIComponent(parts)}&directionsmode=driving`;
}

function formatPhoneForWhatsApp(phone) {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return "52" + digits;
  if (digits.startsWith("52")) return digits;
  return "52" + digits;
}

function buildStaticMapUrl(sorted, apiKey) {
  if (!apiKey || sorted.length === 0) return null;
  const originMarker = `markers=color:green|label:${ORIGIN_LABEL}|${ORIGIN}`;
  const destMarker = `markers=color:blue|label:F|${DESTINATION}`;
  const stopMarkers = sorted.map((bk, idx) => {
    const addr = geoAddress(bk);
    if (!addr) return null;
    const color = bk.delivery_status === "entregado" ? "green"
      : bk.delivery_status === "no_entregado" ? "gray"
      : "red";
    return `markers=color:${color}|label:${stopLabel(idx)}|${encodeURIComponent(addr)}`;
  }).filter(Boolean);
  if (stopMarkers.length === 0) return null;
  return `https://maps.googleapis.com/maps/api/staticmap?size=640x320&scale=2&${originMarker}&${destMarker}&${stopMarkers.join("&")}&key=${apiKey}`;
}

// El latido repite la última lectura del GPS mientras siga valiendo; pasado esto se
// calla, para que el panel no enseñe un punto viejo como si fuera de ahorita. Son los
// mismos dos minutos que el panel ya usa para dejar de perseguir el punto en el mapa.
const EDAD_MAXIMA_PARA_REPETIR = 120000;

export default function RutaPage() {
  const router = useRouter();
  const [authChecked, setAuthChecked] = useState(false);

  const [bookings, setBookings] = useState([]);
  const [loadingBookings, setLoadingBookings] = useState(true);

  const [order, setOrder] = useState([]); // IDs en orden
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [mapUrl, setMapUrl] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);

  const [mode, setMode] = useState("review"); // 'review' | 'driving'
  const [currentIdx, setCurrentIdx] = useState(0);
  const [updatingId, setUpdatingId] = useState(null);
  const [sharingGps, setSharingGps] = useState(false);
  const gpsWatchRef = useRef(null);
  const gpsSendRef = useRef(null);
  const [pendingDelivery, setPendingDelivery] = useState(null); // { booking } — awaiting payment method
  const [pendingNoEntregado, setPendingNoEntregado] = useState(null); // { booking } — awaiting confirmation

  // Address editing state (review mode)
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ calle: "", numero: "", colonia: "", cp: "", city: "" });
  const [savingAddress, setSavingAddress] = useState(false);
  const acContainerRef = useRef(null);

  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  const today = getTodayInputDate();

  // ── Auth ──────────────────────────────────────────────
  useEffect(() => {
    const token = getPanelToken();
    if (!token) { router.push("/panel"); return; }
    if (!decodePanelTokenUnsafe(token)) { router.push("/panel"); return; }
    setAuthChecked(true);
  }, []);

  // ── Load today's domicilio bookings ───────────────────
  useEffect(() => {
    if (!authChecked) return;
    fetchBookings();
  }, [authChecked]);

  const fetchBookings = async () => {
    setLoadingBookings(true);
    try {
      const token = getPanelToken();
      // Solo las paradas de hoy. Antes esto pedía /api/bookings —todas las entregas de
      // la historia, 2.6 MB— y además /api/clients, que ya no se usa desde que se quitó
      // el saldo a favor. Eran 3 MB cada vez que el repartidor volvía de Google Maps.
      const res = await fetch(`/api/panel/ruta?fecha=${today}`, { headers: { "x-panel-token": token } });
      if (!res.ok) return;
      const data = { bookings: (await res.json()).paradas || [] };
      const saved = localStorage.getItem("rutaOrder");
      let savedIds = [];
      try { savedIds = saved ? JSON.parse(saved) : []; } catch {}

      const todayDom = (data.bookings || []).filter(
        (bk) =>
          (bk.type === "domicilio" || bk.type === TIPO_PARADA_PAQUETERIA) &&
          bk.date === today &&
          // Una ruta nueva arranca solo con pendientes, pero las ya entregadas se
          // conservan si forman parte de la ruta en curso para no recorrer los números.
          (bk.delivery_status !== "entregado" || savedIds.includes(bk.id))
      );
      setBookings(todayDom);
      // Resolver dónde queda cada parada, sin detener la pantalla: la lista se pinta
      // de inmediato y los pines caen en el mapa cuando lleguen.
      ubicarLasParadas(todayDom);
      // Restore saved order if it matches today's set
      if (savedIds.length > 0) {
        try {
          const ids = todayDom.map((b) => b.id);
          const valid = savedIds.filter((id) => ids.includes(id));
          if (valid.length === ids.length) {
            setOrder(valid);
            regenerateMap(todayDom, valid);
            // Restaurar mapa guardado mientras regenera
            const cachedMap = localStorage.getItem("rutaMapUrl");
            if (cachedMap) setMapUrl(cachedMap);
            // Restaurar modo y parada actual
            const savedMode = localStorage.getItem("rutaMode");
            const savedIdx = parseInt(localStorage.getItem("rutaIdx") || "0", 10);
            if (savedMode === "driving") setMode("driving");
            if (!isNaN(savedIdx) && savedIdx > 0 && savedIdx < valid.length) {
              setCurrentIdx(savedIdx);
            }
            const pendientes = todayDom.filter((b) => !isDone(b)).length;
            setStatusMsg({ text: `✓ Ruta restaurada — ${pendientes} de ${valid.length} paradas pendientes`, type: "success" });
            yaRestauro.current = true;
            return;
          }
        } catch {}
      }
      setOrder(todayDom.map((b) => b.id));
      yaRestauro.current = true;
    } catch (err) {
      console.error(err);
      yaRestauro.current = true;
    } finally {
      setLoadingBookings(false);
    }
  };

  const regenerateMap = (bks, ord) => {
    const sorted = ord.map((id) => bks.find((b) => b.id === id)).filter(Boolean);
    const url = buildStaticMapUrl(sorted, apiKey);
    setMapUrl(url);
    if (url) localStorage.setItem("rutaMapUrl", url);
    else localStorage.removeItem("rutaMapUrl");
  };

  const aplicarUbicaciones = useCallback((ubicaciones) => {
    const porId = new Map((ubicaciones || []).filter((u) => u.lat != null).map((u) => [u.id, u]));
    if (porId.size === 0) return;
    setBookings((previas) =>
      previas.map((b) => (porId.has(b.id) ? { ...b, lat: porId.get(b.id).lat, lng: porId.get(b.id).lng } : b))
    );
  }, []);

  // Dónde queda cada parada. El servidor sigue el pin que mandó la clienta, lo guarda en
  // la entrega y lo devuelve; la siguiente vez ya viene con la ruta y esto ni se llama.
  // Antes nadie preguntaba esto: el mapa le mandaba a Google el texto de la dirección y
  // Google adivinaba, y por eso la ruta salía a escala de todo el país.
  const ubicarLasParadas = useCallback(async (bks) => {
    const faltan = bks.filter((b) => b.lat == null || b.lng == null).map((b) => b.id);
    if (faltan.length === 0) return;
    try {
      const res = await fetch("/api/panel/ruta", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-panel-token": getPanelToken() },
        body: JSON.stringify({ ids: faltan }),
      });
      if (!res.ok) return;
      const { ubicaciones } = await res.json();
      aplicarUbicaciones(ubicaciones);
    } catch {
      // Sin señal el mapa se queda sin pines, pero la lista de paradas sigue completa
      // y el botón de navegar usa la dirección: la ruta no se detiene por esto.
    }
  }, [aplicarUbicaciones]);

  // Persist order, mode y posición actual
  // IMPORTANTE: solo guardar cuando hay orden real, nunca borrar aquí
  // (el borrado ocurre en markStop cuando se completa la ruta)
  useEffect(() => {
    if (order.length > 0) {
      localStorage.setItem("rutaOrder", JSON.stringify(order));
    }
  }, [order]);

  // El mismo orden, pero también en la base, para que el panel vea lo que ve él.
  //
  // localStorage sigue siendo la fuente de aquí: en la calle se abre esta pantalla sin
  // señal y el orden tiene que estar al instante. Lo de la base es una COPIA para que
  // Ruta en vivo numere igual. Si falla, la ruta del repartidor no se entera.
  //
  // Va con retraso porque mover tres paradas seguidas con las flechas son tres cambios
  // en dos segundos, y no hay por qué escribir la base tres veces.
  const ultimoOrdenMandado = useRef("");
  useEffect(() => {
    if (order.length === 0) return;
    const comoQuedo = order.join(",");
    if (comoQuedo === ultimoOrdenMandado.current) return;

    const cuandoSeCalme = setTimeout(() => {
      ultimoOrdenMandado.current = comoQuedo;
      fetch("/api/panel/ruta", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": getPanelToken() },
        body: JSON.stringify({ fecha: today, ids: order }),
      }).catch(() => {
        // Sin señal no se reintenta solo: el siguiente movimiento vuelve a mandarlo
        // entero, y un orden a medias sería peor que uno viejo.
        ultimoOrdenMandado.current = "";
      });
    }, 1200);
    return () => clearTimeout(cuandoSeCalme);
  }, [order, today]);

  // Guardar el modo y la parada, pero NO en el primer pintado.
  //
  // Estos dos efectos corrían al montar con los valores iniciales —"review" y 0— y
  // pisaban lo guardado ANTES de que fetchBookings alcanzara a leerlo. El del orden
  // estaba protegido con un if; estos no. Por eso el repartidor volvía de Google Maps
  // y aterrizaba en la lista de revisión, en la parada 1, aunque iba en la 6.
  const yaRestauro = useRef(false);
  useEffect(() => {
    if (!yaRestauro.current) return;
    localStorage.setItem("rutaMode", mode);
  }, [mode]);

  useEffect(() => {
    if (!yaRestauro.current) return;
    localStorage.setItem("rutaIdx", String(currentIdx));
  }, [currentIdx]);

  // ── Sorted bookings ───────────────────────────────────
  const sorted = useMemo(() => {
    if (order.length === 0) return bookings;
    return order.map((id) => bookings.find((b) => b.id === id)).filter(Boolean);
  }, [order, bookings]);

  const currentStop = sorted[currentIdx] || null;

  // ── Optimize ──────────────────────────────────────────
  const handleOptimize = async () => {
    if (bookings.length < 2) {
      setStatusMsg({ text: "Se necesitan al menos 2 entregas para optimizar.", type: "error" });
      return;
    }
    setIsOptimizing(true);
    setStatusMsg({ text: "Calculando ruta óptima…", type: "info" });
    try {
      const locations = bookings.map((bk) => ({
        id: bk.id,
        url: bk.location_url || null,
        addressText: geoAddress(bk),
      }));
      const token = getPanelToken();
      const res = await fetch("/api/optimize-route", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({ locations, origin: ORIGIN, destination: DESTINATION }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg({ text: data.message || "Error al optimizar", type: "error" });
      } else {
        const newOrder = data.order || bookings.map((b) => b.id);
        localStorage.setItem("rutaOrder", JSON.stringify(newOrder));
        setOrder(newOrder);
        // Optimizar ya resolvió dónde queda cada parada para poder pedir la ruta.
        // Antes ese trabajo se tiraba; ahora alimenta el mapa.
        aplicarUbicaciones(data.ubicaciones);
        regenerateMap(bookings, newOrder);
        setStatusMsg({ text: `Ruta optimizada — ${newOrder.length} paradas`, type: "success" });
      }
    } catch {
      setStatusMsg({ text: "Error de conexión", type: "error" });
    } finally {
      setIsOptimizing(false);
    }
  };

  // ── Reorder arrows ────────────────────────────────────
  const moveStop = (idx, dir) => {
    const newOrder = [...order];
    const newIdx = idx + dir;
    if (newIdx < 0 || newIdx >= newOrder.length) return;
    [newOrder[idx], newOrder[newIdx]] = [newOrder[newIdx], newOrder[idx]];
    setOrder(newOrder);
    regenerateMap(bookings, newOrder);
  };

  // ── Mark delivery status ──────────────────────────────
  const [cobrosPendientes, setCobrosPendientes] = useState([]);
  const [sinMandar, setSinMandar] = useState(0);

  // Mandar una marca al servidor. Separado de markStop para que la cola pueda
  // reintentar exactamente lo mismo cuando vuelva la señal.
  const mandarMarca = useCallback(async (envio) => {
    const res = await fetch("/api/bookings/update-delivery", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-panel-token": getPanelToken() },
      body: JSON.stringify(envio),
    });
    if (!res.ok) return false;
    const d = await res.json().catch(() => ({}));
    if (d.porCobrar?.length > 0) setCobrosPendientes((p) => [...p, ...d.porCobrar]);
    return true;
  }, []);

  const markStop = async (booking, status, paymentMethod = "efectivo") => {
    setUpdatingId(booking.id);
    // El golpecito sale de inmediato, no al responder el servidor: es el acuse de que
    // el toque se registró, y en la calle eso es lo que el repartidor necesita saber.
    vibrar();
    const envio = {
      id: booking.id,
      deliveryStatus: status,
      paymentMethod,
      products: booking.products || "",
      amountDue: booking.amount_due || 0,
    };
    try {
      let llego = false;
      try {
        llego = await mandarMarca(envio);
      } catch {
        llego = false;
      }

      if (!llego) {
        // Sin señal la marca NO se pierde: se guarda y se reintenta sola. La pantalla
        // sigue como si hubiera salido, porque para el repartidor ya quedó: la entrega
        // la hizo, lo que falta es que el servidor se entere.
        const esperando = encolar(envio);
        setSinMandar(esperando);
        setStatusMsg({
          text: `Sin señal — guardada en el teléfono. Se manda sola al volver la conexión (${esperando} esperando).`,
          type: "info",
        });
      }

      setPendingDelivery(null);
      setPendingNoEntregado(null);

      // La parada se marca en su lugar en vez de quitarla de la lista: sacarla recorría
      // los índices (la 2 pasaba a ser la 1), borraba su marcador del mapa y dejaba sin
      // forma de volver a ella. El orden no cambia, así que la numeración es estable.
      const newBookings = bookings.map((b) =>
        b.id === booking.id ? { ...b, delivery_status: status } : b
      );
      setBookings(newBookings);
      regenerateMap(newBookings, order);

      const remaining = order.filter((id) => {
        const b = newBookings.find((x) => x.id === id);
        return b && !isDone(b);
      });

      if (remaining.length === 0) {
        localStorage.removeItem("rutaOrder");
        localStorage.removeItem("rutaMode");
        localStorage.removeItem("rutaIdx");
        localStorage.removeItem("rutaMapUrl");
        return;
      }

      // Al reabrir una parada hay que quedarse en ella; solo se avanza al completarla
      if (status === "pendiente") return;

      const nextIdx = order.findIndex(
        (id, i) => i > currentIdx && remaining.includes(id)
      );
      const prevIdx = order.reduce(
        (acc, id, i) => (i < currentIdx && remaining.includes(id) ? i : acc),
        -1
      );
      if (nextIdx !== -1) setCurrentIdx(nextIdx);
      else if (prevIdx !== -1) setCurrentIdx(prevIdx);
    } catch (err) {
      console.error(err);
      setStatusMsg({ text: "Algo falló al guardar. La marca quedó en el teléfono.", type: "error" });
    } finally {
      setUpdatingId(null);
    }
  };

  // ── Reintentar lo que quedó sin mandar ────────────────
  // Se intenta al volver la señal, al regresar a la pantalla y al abrirla. Son tres
  // momentos distintos porque el teléfono no siempre avisa: en la calle el navegador
  // puede decir que hay conexión cuando todavía no sirve.
  useEffect(() => {
    if (!authChecked) return;
    setSinMandar(cuantasEsperan());

    let corriendo = false;
    const intentar = async () => {
      if (corriendo || cuantasEsperan() === 0) return;
      corriendo = true;
      try {
        const { enviadas, pendientes } = await vaciarCola(mandarMarca);
        setSinMandar(pendientes);
        if (enviadas > 0) {
          setStatusMsg({
            text: `✓ Se ${enviadas === 1 ? "mandó 1 entrega" : `mandaron ${enviadas} entregas`} que ${enviadas === 1 ? "estaba" : "estaban"} esperando señal.`,
            type: "success",
          });
          fetchBookings();
        }
      } finally { corriendo = false; }
    };

    const alVolverAPantalla = () => { if (document.visibilityState === "visible") intentar(); };
    window.addEventListener("online", intentar);
    document.addEventListener("visibilitychange", alVolverAPantalla);
    intentar();

    return () => {
      window.removeEventListener("online", intentar);
      document.removeEventListener("visibilitychange", alVolverAPantalla);
    };
  }, [authChecked, mandarMarca]);

  // Con un modal abierto, el fondo no se mueve. En el navegador se scrollea la página
  // de atrás mientras el modal está encima, y eso no pasa en ninguna app.
  useEffect(() => {
    const abierto = !!pendingDelivery || !!pendingNoEntregado;
    if (!abierto) return;
    const antes = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = antes; };
  }, [pendingDelivery, pendingNoEntregado]);

  // ── Deslizar entre paradas ────────────────────────────
  // Con una mano, en la calle. Los botones de Anterior/Siguiente se quedan: el gesto
  // es un atajo, no la única forma, porque un gesto que nadie te enseñó no existe.
  const tocoRef = useRef(null);
  const alEmpezarGesto = (e) => {
    const t = e.touches?.[0];
    if (!t) return;
    tocoRef.current = { x: t.clientX, y: t.clientY, cuando: Date.now() };
  };
  const alSoltarGesto = (e) => {
    const inicio = tocoRef.current;
    tocoRef.current = null;
    const t = e.changedTouches?.[0];
    if (!inicio || !t) return;
    const dx = t.clientX - inicio.x;
    const dy = t.clientY - inicio.y;
    // Horizontal de verdad y con intención: si no, cualquier scroll cambiaría de parada.
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
    if (Date.now() - inicio.cuando > 600) return;
    if (pendingDelivery || pendingNoEntregado) return;
    if (dx < 0 && currentIdx < sorted.length - 1) { vibrar(10); setCurrentIdx((i) => i + 1); }
    if (dx > 0 && currentIdx > 0) { vibrar(10); setCurrentIdx((i) => i - 1); }
  };

  // ── Que no se apague la pantalla manejando ────────────
  useEffect(() => {
    if (mode !== "driving") return;
    return mantenerPantallaEncendida();
  }, [mode]);

  // ── Pantalla completa mientras maneja ─────────────────
  // Se esconden el encabezado del panel y la barra de abajo. Esa barra le tapaba los
  // botones de "No estaba" y "Entregado": se asomaban apenas por debajo y había que
  // adivinar dónde picar. Al volver a revisión, el panel reaparece.
  useEffect(() => {
    if (mode !== "driving") return;
    document.body.dataset.pantallaCompleta = "1";
    return () => { delete document.body.dataset.pantallaCompleta; };
  }, [mode]);

  // ── Google Autocomplete (classic — más confiable en iOS) ─
  // Se carga SOLO cuando el repartidor abre el editor de dirección
  useEffect(() => {
    if (!editingId) {
      if (acContainerRef.current) acContainerRef.current.innerHTML = "";
      return;
    }
    if (!apiKey) return;

    const mountAC = () => {
      if (!acContainerRef.current) return;
      if (!window.google?.maps?.places?.Autocomplete) return;
      acContainerRef.current.innerHTML = "";

      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = "Buscar dirección en La Laguna...";
      input.style.cssText = [
        "width:100%", "box-sizing:border-box", "padding:12px 16px",
        "background:#1e293b", "color:white", "border:1px solid #334155",
        "border-radius:12px", "outline:none", "font-size:14px",
        "font-family:inherit",
      ].join(";");
      acContainerRef.current.appendChild(input);

      const laBounds = new window.google.maps.LatLngBounds(
        { lat: 25.45, lng: -103.62 },
        { lat: 25.65, lng: -103.30 }
      );

      const ac = new window.google.maps.places.Autocomplete(input, {
        componentRestrictions: { country: "mx" },
        bounds: laBounds,
        strictBounds: true,
        fields: ["address_components", "formatted_address"],
      });

      ac.addListener("place_changed", () => {
        const place = ac.getPlace();
        let calle = "", numero = "", colonia = "", cp = "", city = "";
        for (const comp of place.address_components || []) {
          if (comp.types.includes("route")) calle = comp.long_name;
          else if (comp.types.includes("street_number")) numero = comp.long_name;
          else if (comp.types.includes("sublocality_level_1") || comp.types.includes("sublocality") || comp.types.includes("neighborhood")) colonia = comp.long_name;
          else if (comp.types.includes("postal_code")) cp = comp.long_name;
          else if (comp.types.includes("locality")) city = comp.long_name;
        }
        // Si no encontró calle en los componentes, usa la dirección formateada completa
        if (!calle) calle = place.formatted_address || input.value;
        setEditForm(f => ({ ...f, calle, numero, colonia: colonia || f.colonia, cp: cp || f.cp, city: city || f.city }));
      });
    };

    // Un solo cargador para toda la pantalla. Antes esto tenía el suyo propio, con su
    // callback global; ahora que el mapa también necesita Google, dos cargadores sobre
    // la misma etiqueta <script> se pisan y el segundo usa `window.google` antes de que
    // exista. Ver lib/ruta/googleMaps.js.
    let vivo = true;
    cargarGoogleMaps(apiKey).then(() => { if (vivo) mountAC(); }).catch(() => {});

    return () => {
      vivo = false;
      if (acContainerRef.current) acContainerRef.current.innerHTML = "";
    };
  }, [editingId, apiKey]);

  // ── Save address edit ─────────────────────────────────
  const saveAddress = async (bookingId) => {
    setSavingAddress(true);
    try {
      const token = getPanelToken();
      const addressStr = [
        editForm.calle,
        editForm.numero ? `Num: ${editForm.numero}` : null,
        editForm.colonia ? `Col: ${editForm.colonia}` : null,
      ].filter(Boolean).join(", ");
      const res = await fetch("/api/bookings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-panel-token": token },
        body: JSON.stringify({
          action: "update-address",
          id: bookingId,
          address: addressStr,
          city: editForm.city,
          postalCode: editForm.cp,
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        const updatedBookings = bookings.map((b) =>
          b.id === bookingId ? { ...b, ...updated.booking } : b
        );
        setBookings(updatedBookings);
        regenerateMap(updatedBookings, order);
        setEditingId(null);
      } else {
        setStatusMsg({ text: "Error al guardar la dirección. Intenta de nuevo.", type: "error" });
      }
    } catch (err) {
      console.error(err);
      setStatusMsg({ text: "Sin conexión. Intenta de nuevo.", type: "error" });
    } finally {
      setSavingAddress(false);
    }
  };

  // ── Compartir ubicación ───────────────────────────────
  //
  // Esto estaba apagándose solo y nadie se enteraba. Al abrir Google Maps y volver, la
  // pantalla se recarga entera —por eso existe todo lo de restaurar la ruta— y el
  // botón del GPS volvía apagado, porque era lo único que no se guardaba. Se apagaba
  // en la primera parada del día.
  //
  // Un límite que no se puede quitar desde una página web: mientras está DENTRO de
  // Google Maps, el navegador congela esta pantalla y no hay forma de mandar nada. Lo
  // que sí se puede es retomar al instante al volver y no mentir sobre la antigüedad
  // del dato, que es lo que hacía el letrero de "activo".

  const ultimoEnvioRef = useRef({ lat: null, lng: null, cuando: 0 });
  // La última lectura BUENA del GPS, con su hora.
  const ultimaLecturaRef = useRef(null);

  // La precisión no se manda: no hay columna donde guardarla. Se usa aquí para tirar
  // las lecturas malas antes de que salgan, que es donde de verdad sirve.
  const sendLocation = useCallback(async (lat, lng) => {
    ultimoEnvioRef.current = { lat, lng, cuando: Date.now() };
    try {
      await fetch("/api/driver-location", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-panel-token": getPanelToken() },
        body: JSON.stringify({ lat, lng, is_active: true }),
      });
    } catch {
      // Sin señal no hay nada que hacer: la próxima lectura lo reintenta. La posición
      // no se encola como las entregas porque una posición vieja no sirve de nada.
    }
  }, []);

  // Cuántos metros hay entre dos coordenadas, para no mandar lo mismo una y otra vez.
  const metrosEntre = (aLat, aLng, bLat, bLng) => {
    const R = 6371000;
    const rad = (g) => (g * Math.PI) / 180;
    const dLat = rad(bLat - aLat);
    const dLng = rad(bLng - aLng);
    const x = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  };

  const startGps = useCallback(() => {
    if (!navigator.geolocation) return;
    if (gpsWatchRef.current !== null) return; // ya está prendido
    setSharingGps(true);
    localStorage.setItem("rutaGps", "on");

    gpsWatchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude: lat, longitude: lng, accuracy } = pos.coords;
        // Una lectura de más de 150 metros de error no dice dónde está: dice en qué
        // colonia anda. Mandarla hace que el punto salte por el mapa.
        if (accuracy != null && accuracy > 150) return;
        ultimaLecturaRef.current = { lat, lng, accuracy, cuando: Date.now() };

        const previo = ultimoEnvioRef.current;
        const movido = previo.lat === null ? Infinity : metrosEntre(previo.lat, previo.lng, lat, lng);
        const desde = Date.now() - previo.cuando;
        // Se manda si se movió de verdad, o cada 20 segundos para que se sepa que
        // sigue vivo. Antes mandaba cada 5 segundos estuviera parado o no: 720
        // peticiones por hora, con la batería y los datos de su plan.
        if (movido > 25 || desde > 20000) sendLocation(lat, lng);
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );

    // Latido: si lleva rato sin moverse, igual se avisa que sigue ahí.
    //
    // Pero SOLO si la lectura todavía vale. El latido repetía la última lectura
    // tuviera la edad que tuviera, así que si el GPS se callaba —adentro de una
    // bodega, en un túnel— y la pantalla seguía despierta, el panel marcaba
    // "hace 5 s" sobre una esquina donde el repartidor ya no estaba. Mentir
    // diciendo que es reciente es peor que decir que no se sabe: el dueño te
    // manda a buscarlo a donde no está. Que el dato esté viejo tiene que verse.
    gpsSendRef.current = setInterval(() => {
      const ultima = ultimaLecturaRef.current;
      if (!ultima) return;
      if (Date.now() - ultima.cuando > EDAD_MAXIMA_PARA_REPETIR) return;
      if (Date.now() - ultimoEnvioRef.current.cuando > 25000) {
        sendLocation(ultima.lat, ultima.lng);
      }
    }, 10000);
  }, [sendLocation]);

  // Al volver de Google Maps, preguntar de una vez en vez de esperar al GPS.
  //
  // Mientras él navega, el teléfono CONGELA esta pantalla: no corre el reloj ni llega
  // ninguna lectura, y por eso el panel llega a decir "hace 5 minutos". Eso no lo
  // arregla ningún código —es el teléfono, no nosotros—, pero el regreso sí: antes
  // había que esperar a que el GPS consiguiera un amarre nuevo, porque el vigilante
  // no acepta lecturas de más de 5 segundos. Adentro del carro eso tarda. Aquí se
  // pide una con manga ancha, que el teléfono contesta de inmediato con la que ya
  // tiene, y el punto se pone al día en cuanto él mira la pantalla.
  useEffect(() => {
    const alVolver = () => {
      if (document.visibilityState !== "visible") return;
      if (gpsWatchRef.current === null) return; // no está compartiendo: no se le pide nada
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude: lat, longitude: lng, accuracy } = pos.coords;
          if (accuracy != null && accuracy > 150) return;
          ultimaLecturaRef.current = { lat, lng, accuracy, cuando: Date.now() };
          sendLocation(lat, lng);
        },
        () => {},
        { enableHighAccuracy: false, maximumAge: 30000, timeout: 8000 }
      );
    };
    document.addEventListener("visibilitychange", alVolver);
    return () => document.removeEventListener("visibilitychange", alVolver);
  }, [sendLocation]);

  const apagarWatch = useCallback(() => {
    if (gpsWatchRef.current !== null) {
      navigator.geolocation.clearWatch(gpsWatchRef.current);
      gpsWatchRef.current = null;
    }
    clearInterval(gpsSendRef.current);
    gpsSendRef.current = null;
  }, []);

  const stopGps = useCallback(async () => {
    apagarWatch();
    setSharingGps(false);
    // "off" a propósito: si él lo apagó, no se lo vuelvo a prender solo. Prenderlo
    // contra su voluntad en cada parada sería peor que no tenerlo.
    localStorage.setItem("rutaGps", "off");
    try {
      await fetch("/api/driver-location", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-panel-token": getPanelToken() },
        body: JSON.stringify({ lat: 0, lng: 0, is_active: false }),
      });
    } catch {}
  }, [apagarWatch]);

  // Al salir de la pantalla se suelta el GPS del teléfono, pero NO se le dice al
  // servidor que se apagó: irse a Google Maps hace exactamente esto, y marcarlo
  // apagado en cada parada sería el problema contrario. Que el dato esté viejo lo
  // dice la hora, no una bandera.
  useEffect(() => apagarWatch, [apagarWatch]);

  // Prenderlo solo al entrar en modo conducción. Está trabajando: no hay razón para
  // pedirle que se acuerde de picar un botón todos los días, ni de volver a picarlo
  // después de cada parada.
  useEffect(() => {
    if (mode !== "driving") return;
    if (localStorage.getItem("rutaGps") === "off") return;
    startGps();
  }, [mode, startGps]);

  // ── UI helpers ────────────────────────────────────────
  const statusClasses = {
    success: "bg-emerald-50 border border-emerald-200 text-emerald-700",
    error: "bg-red-50 border border-red-200 text-red-700",
    info: "bg-sky-50 border border-sky-200 text-sky-700",
  };

  if (!authChecked || loadingBookings) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-sky-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════
  // MODO CONDUCCIÓN — una parada a la vez
  // ═══════════════════════════════════════════════════════
  if (mode === "driving") {
    const doneCount = sorted.filter(isDone).length;
    const allDone = sorted.length > 0 && doneCount === sorted.length;
    const progress = sorted.length > 0 ? (doneCount / sorted.length) * 100 : 0;
    const totalToCobrar = sorted.reduce((sum, bk) => sum + (Number(bk.amount_due) || 0), 0);
    const cobradoHasta = sorted
      .filter((bk) => bk.delivery_status === "entregado")
      .reduce((sum, bk) => sum + (Number(bk.amount_due) || 0), 0);

    return (
      <div className="app-chrome min-h-[100dvh] bg-slate-950 text-white flex flex-col">
        {/* Header */}
        <div className="safe-top bg-slate-900 border-b border-slate-800 px-4 py-3 flex items-center justify-between">
          <button onClick={() => { setMode("review"); stopGps(); }} className="text-slate-400 hover:text-white text-sm font-bold flex items-center gap-2">
            ← Revisión
          </button>
          <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">
            Parada {currentIdx + 1} de {sorted.length}
          </span>
          <button
            onClick={sharingGps ? stopGps : startGps}
            className={`flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-xl border transition-all active:scale-95 ${
              sharingGps
                ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-400"
                : "bg-slate-800 border-slate-700 text-slate-400 hover:border-sky-500/40 hover:text-sky-400"
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${sharingGps ? "bg-emerald-400 animate-pulse" : "bg-slate-600"}`} />
            {sharingGps ? "GPS ON" : "GPS"}
          </button>
        </div>

        {/* Barra de progreso */}
        <div className="h-1 bg-slate-800">
          <div className="h-full bg-sky-500 transition-all duration-500" style={{ width: `${progress}%` }} />
        </div>

        {/* Lo que se marcó sin señal y todavía no sale */}
        {sinMandar > 0 && (
          <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-2 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
            <span className="text-xs text-amber-300 font-bold">
              {sinMandar === 1 ? "1 entrega guardada" : `${sinMandar} entregas guardadas`} en el teléfono — se {sinMandar === 1 ? "manda" : "mandan"} al volver la señal
            </span>
          </div>
        )}

        {/* Total a cobrar en ruta */}
        {totalToCobrar > 0 && (
          <div className="bg-rose-500/10 border-b border-rose-500/20 px-4 py-2 flex items-center justify-between">
            <span className="text-xs text-rose-400 font-bold uppercase tracking-widest">Total a cobrar en ruta</span>
            <div className="flex items-center gap-3">
              {cobradoHasta > 0 && (
                <span className="text-xs text-emerald-400 font-bold">✓ ${cobradoHasta.toFixed(2)} cobrado</span>
              )}
              <span className="text-rose-400 font-black text-base">${totalToCobrar.toFixed(2)}</span>
            </div>
          </div>
        )}

        {sorted.length === 0 || allDone ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="text-6xl">🎉</div>
            <h2 className="text-2xl font-black">¡Ruta completada!</h2>
            <p className="text-slate-400">Todas las paradas del día han sido procesadas.</p>
            <div className="flex flex-col gap-3 mt-4 w-full max-w-xs">
              <button onClick={() => { setMode("review"); stopGps(); }} className="bg-sky-500 text-white px-6 py-3 rounded-2xl font-black">
                Ver resumen
              </button>
              <button onClick={() => { stopGps(); router.push("/panel/entregas"); }} className="bg-slate-800 border border-slate-700 text-slate-300 px-6 py-3 rounded-2xl font-black hover:bg-slate-700 transition-colors">
                ← Volver a Entregas
              </button>
            </div>
          </div>
        ) : !currentStop ? null : (
          <div
            data-parada
            onTouchStart={alEmpezarGesto}
            onTouchEnd={alSoltarGesto}
            className="flex-1 flex flex-col p-4 gap-4 max-w-lg mx-auto w-full"
          >
            {/* Número de parada */}
            <div className="flex items-center gap-3 pt-2">
              <div className={`w-12 h-12 rounded-2xl flex items-center justify-center text-xl font-black text-white shadow-lg ${
                currentStop.delivery_status === "entregado"
                  ? "bg-emerald-500 shadow-emerald-500/30"
                  : currentStop.delivery_status === "no_entregado"
                  ? "bg-slate-600 shadow-slate-600/30"
                  : "bg-sky-500 shadow-sky-500/30"
              }`}>
                {stopLabel(currentIdx)}
              </div>
              <div>
                <p className="text-xs text-slate-500 uppercase tracking-widest font-bold">
                  {currentStop.delivery_status === "entregado"
                    ? "✓ Entregada"
                    : currentStop.delivery_status === "no_entregado"
                    ? "✗ Intento fallido"
                    : "Parada actual"}
                </p>
                <p className="font-black text-lg leading-tight">{currentStop.instagram ? `@${currentStop.instagram.replace(/^@/, "")}` : currentStop.fullName}</p>
                {currentStop.instagram && <p className="text-xs text-slate-400 leading-tight">{currentStop.fullName}</p>}
              </div>
            </div>

            {/* Dirección */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
              <p className="text-xs text-slate-500 uppercase tracking-widest font-bold">Dirección</p>
              <p className="text-white font-semibold leading-relaxed">
                {currentStop.address || "—"}<br />
                <span className="text-slate-300">{currentStop.city}{currentStop.state ? `, ${currentStop.state}` : ""}</span>
              </p>
              {currentStop.notes && (
                <p className="text-xs text-amber-400 font-medium pt-1">📝 {currentStop.notes}</p>
              )}
            </div>

            {/* Productos y adeudo */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div>
                <p className="text-xs text-slate-500 uppercase tracking-widest font-bold mb-1">Productos</p>
                <p className="text-slate-200 text-sm whitespace-pre-line leading-relaxed">
                  {currentStop.products || "— sin detalle"}
                </p>
              </div>
              {currentStop.amount_due > 0 && (
                <div className="border-t border-slate-800 pt-3 flex items-center justify-between">
                  <p className="text-xs text-slate-500 uppercase tracking-widest font-bold">Adeudo</p>
                  <p className="text-rose-400 font-black text-lg">${Number(currentStop.amount_due).toFixed(2)}</p>
                </div>
              )}
              {currentStop.phone && (
                <div className="border-t border-slate-800 pt-3 space-y-2">
                  <p className="text-xs text-slate-500 uppercase tracking-widest font-bold">Contacto rápido</p>
                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={`tel:${currentStop.phone}`}
                      className="flex items-center justify-center gap-2 py-3.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-400 font-black text-sm active:scale-95 transition-all"
                    >
                      <span>📞</span> Llamar
                    </a>
                    <a
                      href={`https://wa.me/${formatPhoneForWhatsApp(currentStop.phone)}?text=${encodeURIComponent("Hola! Soy tu repartidor de Noreste:")}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-2 py-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-black text-sm active:scale-95 transition-all"
                    >
                      <span>💬</span> WhatsApp
                    </a>
                  </div>
                  {currentStop.instagram && (
                    <a
                      href={`https://instagram.com/${currentStop.instagram.replace(/^@/, "")}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-2 py-3.5 rounded-xl bg-fuchsia-500/10 border border-fuchsia-500/30 text-fuchsia-400 font-black text-sm active:scale-95 transition-all w-full"
                    >
                      <span>📸</span> Ver Instagram
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Botón navegar */}
            {buildNavUrl(currentStop) && (
              <button
                onClick={() => openNavigation(currentStop)}
                className="flex items-center justify-center gap-3 bg-slate-900 border-2 border-sky-500/40 hover:border-sky-500 text-sky-400 font-black py-4 rounded-2xl transition-all hover:bg-sky-500/10 active:scale-95 w-full"
              >
                <span className="text-xl">📍</span>
                {currentStop.location_url ? "Navegar al pin exacto" : "Navegar a esta dirección"}
              </button>
            )}

            {/* Acciones */}
            {isDone(currentStop) ? (
              <div className="mt-auto rounded-2xl bg-slate-900 border border-slate-800 p-4 text-center space-y-3">
                <p className="text-sm font-black text-slate-300">
                  {currentStop.delivery_status === "entregado"
                    ? "Esta parada ya está entregada"
                    : "Esta parada quedó como intento fallido"}
                </p>
                <button
                  disabled={!!updatingId}
                  onClick={() => markStop(currentStop, "pendiente", "efectivo")}
                  className="text-xs font-black text-amber-400 bg-amber-500/10 border border-amber-500/30 px-4 py-2 rounded-xl hover:bg-amber-500/20 transition-colors disabled:opacity-50"
                >
                  {updatingId === currentStop.id ? "..." : "↺ Reabrir parada"}
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 mt-auto">
                <button
                  disabled={!!updatingId || !!pendingDelivery || !!pendingNoEntregado}
                  onClick={() => setPendingNoEntregado({ booking: currentStop })}
                  className="py-4 rounded-2xl bg-slate-800 border border-slate-700 text-slate-300 font-black hover:bg-red-500/10 hover:border-red-500/40 hover:text-red-400 transition-all active:scale-95 disabled:opacity-50"
                >
                  ✗ No estaba
                </button>
                <button
                  disabled={!!updatingId || !!pendingDelivery}
                  onClick={() => {
                    if (Number(currentStop.amount_due) > 0) {
                      setPendingDelivery({ booking: currentStop });
                    } else {
                      markStop(currentStop, "entregado", "efectivo");
                    }
                  }}
                  className="py-4 rounded-2xl bg-sky-500 text-white font-black shadow-lg shadow-sky-500/30 hover:bg-sky-400 transition-all active:scale-95 disabled:opacity-50"
                >
                  {updatingId === currentStop.id ? "..." : "✓ Entregado"}
                </button>
              </div>
            )}

            {/* Selector de método de pago */}
            {pendingDelivery && pendingDelivery.booking.id === currentStop.id && (
              <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60 backdrop-blur-sm">
                <div className="safe-bottom bg-slate-900 border-t border-slate-700 rounded-t-3xl p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs text-slate-500 uppercase tracking-widest font-bold">Forma de pago</p>
                      <p className="font-black text-white text-base mt-0.5">{currentStop.instagram ? `@${currentStop.instagram.replace(/^@/, "")}` : currentStop.fullName}</p>
                      {currentStop.instagram && <p className="text-xs text-slate-400">{currentStop.fullName}</p>}
                    </div>
                    <button
                      onClick={() => setPendingDelivery(null)}
                      className="w-9 h-9 rounded-xl bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center text-lg font-bold"
                    >
                      ✕
                    </button>
                  </div>
                  {currentStop.amount_due > 0 && (
                    <p className="text-sm text-slate-400">
                      Adeudo cobrado: <span className="text-rose-400 font-black">${Number(currentStop.amount_due).toFixed(2)}</span>
                    </p>
                  )}
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <button
                      disabled={!!updatingId}
                      onClick={() => markStop(pendingDelivery.booking, "entregado", "efectivo")}
                      className="flex flex-col items-center justify-center gap-2 py-5 rounded-2xl bg-emerald-500/10 border-2 border-emerald-500/40 hover:border-emerald-500 hover:bg-emerald-500/20 text-emerald-400 font-black transition-all active:scale-95 disabled:opacity-50"
                    >
                      <span className="text-3xl">💵</span>
                      <span className="text-sm uppercase tracking-wide">Efectivo</span>
                    </button>
                    <button
                      disabled={!!updatingId}
                      onClick={() => markStop(pendingDelivery.booking, "entregado", "transferencia")}
                      className="flex flex-col items-center justify-center gap-2 py-5 rounded-2xl bg-sky-500/10 border-2 border-sky-500/40 hover:border-sky-500 hover:bg-sky-500/20 text-sky-400 font-black transition-all active:scale-95 disabled:opacity-50"
                    >
                      <span className="text-3xl">📲</span>
                      <span className="text-sm uppercase tracking-wide">Transferencia</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Confirmación No entregado */}
            {pendingNoEntregado && pendingNoEntregado.booking.id === currentStop.id && (
              <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60 backdrop-blur-sm">
                <div className="safe-bottom bg-slate-900 border-t border-slate-700 rounded-t-3xl p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs text-slate-500 uppercase tracking-widest font-bold">¿Confirmar intento fallido?</p>
                      <p className="font-black text-white text-base mt-0.5">{currentStop.instagram ? `@${currentStop.instagram.replace(/^@/, "")}` : currentStop.fullName}</p>
                      {currentStop.instagram && <p className="text-xs text-slate-400">{currentStop.fullName}</p>}
                    </div>
                    <button
                      onClick={() => setPendingNoEntregado(null)}
                      className="w-9 h-9 rounded-xl bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center text-lg font-bold"
                    >
                      ✕
                    </button>
                  </div>
                  <p className="text-sm text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                    ⚠ El siguiente envío de este cliente tendrá costo doble ($90).
                  </p>
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <button
                      onClick={() => setPendingNoEntregado(null)}
                      className="py-4 rounded-2xl bg-slate-800 border border-slate-700 text-slate-300 font-black hover:bg-slate-700 transition-all active:scale-95"
                    >
                      Cancelar
                    </button>
                    <button
                      disabled={!!updatingId}
                      onClick={() => markStop(pendingNoEntregado.booking, "no_entregado", "efectivo")}
                      className="py-4 rounded-2xl bg-red-500/20 border-2 border-red-500/40 hover:border-red-500 hover:bg-red-500/30 text-red-400 font-black transition-all active:scale-95 disabled:opacity-50"
                    >
                      {updatingId ? "..." : "✗ Confirmar"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Anterior / Siguiente manual */}
            <div className="safe-bottom flex gap-3 pb-4">
              <button
                disabled={currentIdx === 0}
                onClick={() => setCurrentIdx((i) => i - 1)}
                className="flex-1 py-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 font-bold text-sm disabled:opacity-30 hover:bg-slate-800 transition-colors"
              >
                ← Anterior
              </button>
              <button
                disabled={currentIdx >= sorted.length - 1}
                onClick={() => setCurrentIdx((i) => i + 1)}
                className="flex-1 py-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 font-bold text-sm disabled:opacity-30 hover:bg-slate-800 transition-colors"
              >
                Siguiente →
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════
  // MODO REVISIÓN — lista completa con mapa
  // ═══════════════════════════════════════════════════════
  return (
    <div className="min-h-screen bg-slate-950 text-white pb-10">
      {/* Header */}
      <div className="bg-slate-900 border-b border-slate-800 sticky top-0 z-20">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between">
          <Link href="/panel/entregas" className="text-slate-400 hover:text-white text-sm font-bold flex items-center gap-2">
            ← Entregas
          </Link>
          <h1 className="font-black text-sm uppercase tracking-widest text-slate-200">Ruta del Día</h1>
          <span className="text-xs font-bold text-slate-500">
            {sorted.filter((b) => !isDone(b)).length} de {sorted.length} pendientes
          </span>
        </div>
      </div>

      <div className="max-w-2xl mx-auto px-4 pt-5 space-y-4">

        {/* Mensaje de estado */}
        {statusMsg && (
          <div className={`rounded-xl px-4 py-3 text-sm font-semibold ${statusClasses[statusMsg.type]}`}>
            {statusMsg.text}
          </div>
        )}

        {/* Sin entregas */}
        {bookings.length === 0 && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-3">
            <p className="text-3xl">📭</p>
            <p className="text-slate-300 font-bold">Sin entregas a domicilio pendientes para hoy</p>
            <Link href="/panel/entregas" className="inline-block mt-2 text-sky-400 font-bold text-sm">
              ← Volver a Entregas
            </Link>
          </div>
        )}

        {bookings.length > 0 && (
          <>
            {/* Acciones */}
            <div className="flex gap-3">
              <button
                onClick={handleOptimize}
                disabled={isOptimizing || bookings.length < 2}
                className="flex-1 flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-black py-3 rounded-2xl transition-all disabled:opacity-50 active:scale-95 shadow-lg shadow-indigo-500/20"
              >
                {isOptimizing ? (
                  <><div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> Optimizando…</>
                ) : (
                  <><span>🗺️</span> Optimizar Ruta</>
                )}
              </button>
              <button
                onClick={() => { setMode("driving"); setCurrentIdx(0); startGps(); }}
                disabled={sorted.length === 0}
                className="flex-1 flex items-center justify-center gap-2 bg-sky-500 hover:bg-sky-400 text-white font-black py-3 rounded-2xl transition-all disabled:opacity-50 active:scale-95 shadow-lg shadow-sky-500/20"
              >
                <span>🚛</span> Iniciar Ruta
              </button>
            </div>

            {/* El mapa de la ruta. Esto era un <img> con una foto de maps/api/staticmap:
                no se podía acercar ni mover, y se armaba con el texto de cada dirección,
                así que Google adivinaba dónde poner los pines. La foto queda nada más de
                respaldo para cuando no cargue Google en la calle. */}
            {sorted.length > 0 && (
              <MapaDeLaRuta
                paradas={sorted}
                etiquetaDe={stopLabel}
                origen={ORIGEN_PUNTO}
                destino={DESTINO_PUNTO}
                apiKey={apiKey}
                respaldoUrl={mapUrl}
                alTocarParada={openNavigation}
              />
            )}

            {/* Lista de paradas */}
            <div className="space-y-2">
              <p className="text-xs text-slate-500 uppercase tracking-widest font-bold px-1">
                Paradas en orden — usa las flechas para ajustar
              </p>
              {sorted.map((bk, idx) => (
                <div key={bk.id} className={`border rounded-2xl overflow-hidden transition-opacity ${
                  isDone(bk)
                    ? "bg-slate-900/50 border-slate-800/60 opacity-60"
                    : "bg-slate-900 border-slate-800"
                }`}>
                  <div className="p-4 flex items-start gap-3">
                    {/* Número */}
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-black text-sm shrink-0 mt-0.5 ${
                      bk.delivery_status === "entregado"
                        ? "bg-emerald-500/20 text-emerald-400"
                        : bk.delivery_status === "no_entregado"
                        ? "bg-slate-700 text-slate-400"
                        : "bg-slate-800 text-sky-400"
                    }`}>
                      {stopLabel(idx)}
                    </div>

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-white text-sm leading-tight truncate">{bk.instagram ? `@${bk.instagram.replace(/^@/, "")}` : bk.fullName}</p>
                      {bk.instagram && <p className="text-xs text-slate-400 leading-tight truncate">{bk.fullName}</p>}
                      <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                        {bk.address || "—"}{bk.city ? `, ${bk.city}` : ""}
                      </p>
                      {bk.products && (
                        <p className="text-xs text-slate-500 mt-1 line-clamp-2">{bk.products}</p>
                      )}
                      <div className="flex items-center gap-3 mt-2 flex-wrap">
                        {bk.delivery_status === "entregado" && (
                          <span className="text-[10px] font-black text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-md">
                            ✓ Entregada
                          </span>
                        )}
                        {bk.delivery_status === "no_entregado" && (
                          <span className="text-[10px] font-black text-slate-400 bg-slate-700/40 px-2 py-0.5 rounded-md">
                            ✗ Intento fallido
                          </span>
                        )}
                        {bk.amount_due > 0 && (
                          <span className="text-[10px] font-black text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded-md">
                            Adeudo: ${Number(bk.amount_due).toFixed(2)}
                          </span>
                        )}
                        {buildNavUrl(bk) && (
                          <button
                            onClick={() => openNavigation(bk)}
                            className="text-[10px] font-black text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded-md hover:bg-sky-500/20 transition-colors"
                          >
                            📍 Ver en Maps
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setEditForm({ calle: "", numero: "", colonia: "", cp: "", city: "" });
                            setEditingId(bk.id);
                          }}
                          className="text-[10px] font-black text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-md hover:bg-amber-500/20 transition-colors"
                        >
                          ✏️ Editar dirección
                        </button>
                      </div>
                    </div>

                    {/* Flechas */}
                    <div className="flex flex-col gap-1 shrink-0">
                      <button
                        disabled={idx === 0}
                        onClick={() => moveStop(idx, -1)}
                        className="w-8 h-8 rounded-xl bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-20 flex items-center justify-center font-bold text-sm transition-colors"
                      >
                        ↑
                      </button>
                      <button
                        disabled={idx === sorted.length - 1}
                        onClick={() => moveStop(idx, 1)}
                        className="w-8 h-8 rounded-xl bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-20 flex items-center justify-center font-bold text-sm transition-colors"
                      >
                        ↓
                      </button>
                    </div>
                  </div>

                  {/* Inline address editor — Circuit style */}
                  {editingId === bk.id && (
                    <div className="border-t border-slate-800 p-4 space-y-3 bg-slate-950">
                      <p className="text-xs text-amber-400 font-black uppercase tracking-widest">Corregir dirección</p>

                      {/* Google Places search — única entrada */}
                      {apiKey && (
                        <div ref={acContainerRef} className="rounded-xl overflow-hidden min-h-[44px]" />
                      )}

                      {/* Vista previa de la dirección seleccionada */}
                      {editForm.calle && (
                        <div className="bg-slate-800 border border-amber-500/30 rounded-xl px-3 py-2.5">
                          <p className="text-[10px] text-amber-400 font-bold uppercase tracking-wide mb-1">Dirección seleccionada</p>
                          <p className="text-white text-sm leading-relaxed">
                            {[editForm.calle, editForm.numero, editForm.colonia && `Col. ${editForm.colonia}`, editForm.cp, editForm.city].filter(Boolean).join(", ")}
                          </p>
                        </div>
                      )}

                      <div className="flex gap-2 pt-1">
                        <button
                          onClick={() => setEditingId(null)}
                          className="flex-1 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-300 font-bold text-sm hover:bg-slate-700 transition-colors"
                        >
                          Cancelar
                        </button>
                        <button
                          disabled={savingAddress || !editForm.calle}
                          onClick={() => saveAddress(bk.id)}
                          className="flex-1 py-2.5 rounded-xl bg-amber-500 text-slate-900 font-black text-sm hover:bg-amber-400 transition-colors disabled:opacity-40 active:scale-95"
                        >
                          {savingAddress ? "Guardando…" : "Guardar"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {cobrosPendientes.length > 0 && (
        <CobroPendiente pendientes={cobrosPendientes} onCerrar={() => setCobrosPendientes([])} />
      )}
    </div>
  );
}
