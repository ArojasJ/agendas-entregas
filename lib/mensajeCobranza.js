// El recordatorio de pago que se le manda a la clienta desde Cobranza.
//
// Vive aquí y no dentro de la pantalla por lo mismo que `buildConfirmationMessage`: es la
// voz del negocio hablándole a la clienta, y además lleva adentro los números de cuenta.
// Un texto así, escrito a mano en cada pantalla, termina diciendo cosas distintas —o
// peor, mandando a depositar a una cuenta vieja— sin que nadie se entere.
//
// El texto es palabra por palabra el que ya se mandaba a mano. Lo único que cambia de una
// tarjeta a otra es la frase del plazo: la tarjeta YA sabe si vence hoy, mañana, en
// varios días o si ya venció, y decirle "el día de hoy vence" a quien vence mañana es
// mentirle a la clienta con el dinero de por medio.

// Con extensión a propósito, como lib/ruta/coordenadas.js: así este módulo también se
// puede importar desde un script de Node, que es lo que hace la prueba del botón.
import { formatDiaLargoMX } from "./mensajeConfirmacion.js";

// Las cuentas se cambian AQUÍ y en ningún otro lado. Si algún día son más de dos, o
// cambian seguido, esto se sube a `app_settings` para que no haga falta tocar el código.
export const CUENTAS = {
  titular: "Antonio Rojas",
  bbva: "4152 3144 4996 4900",
  banorte: "4189 1431 3101 3958",
};

// "$450" y "$1,310": los centavos solo salen cuando de verdad los hay. La configuración
// regional se pide explícita porque el mensaje se arma en el celular de quien atiende y
// el idioma de ese navegador no lo controlamos —el mismo motivo por el que los días y
// los meses están escritos a mano en mensajeConfirmacion.js.
export function pesos(n) {
  const v = Number(n) || 0;
  const cerrado = Math.round(v * 100) % 100 === 0;
  return (
    "$" +
    v.toLocaleString("en-US", {
      minimumFractionDigits: cerrado ? 0 : 2,
      maximumFractionDigits: 2,
    })
  );
}

// La tarjeta de Cobranza trae la fecha límite ya resuelta como Date (puede venir de
// `due_date` o de los 14 días después de la compra). Se pasa a "YYYY-MM-DD" local para
// reusar el formateador que ya existe en vez de escribir otro.
function comoFecha(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  const dos = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

function fraseDelPlazo(estado, dia) {
  if (estado === "overdue") {
    return `tu apartado venció${dia ? ` el ${dia}` : ""}, por favor realiza tu pago lo antes posible`;
  }
  if (estado === "today") {
    return "el día de hoy vence tu apartado, por favor realiza tu pago antes de las 5pm del mismo día";
  }
  if (estado === "tomorrow") {
    return "mañana vence tu apartado, por favor realiza tu pago antes de las 5pm";
  }
  return dia
    ? `tu apartado vence el ${dia}, por favor realiza tu pago antes de las 5pm de ese día`
    : "está por vencer tu apartado, por favor realiza tu pago antes de las 5pm";
}

// estado: "overdue" | "today" | "tomorrow" | cualquier otra cosa = todavía falta
// limite: Date de la fecha límite
// restante: lo que aún debe, el mismo número que la tarjeta enseña en grande
export function mensajeDeCobranza({ estado, limite, restante }) {
  const dia = formatDiaLargoMX(comoFecha(limite));
  return `Hola, buen día! Te escribimos para recordarte que ${fraseDelPlazo(estado, dia)}, aún restan ${pesos(restante)}

Por favor, asegúrate que en tu comprobante de pago aparezca la clave de rastreo o número de referencia.

Cuenta BBVA
${CUENTAS.bbva}
Cuenta Banorte
${CUENTAS.banorte}
Nombre: ${CUENTAS.titular}`;
}

// --- A dónde se manda ---------------------------------------------------------------

// Instagram NO acepta el mensaje ya escrito: Meta solo documenta `?ref=`, que ni se ve
// —le llega a un servidor, no a la caja de texto—. Por eso el botón copia el mensaje y
// abre el chat: se pega y se manda. El @ se guarda tal como lo teclea quien da de alta:
// a veces con arroba, a veces con el link del perfil pegado completo.
export function usuarioDeInstagram(valor) {
  if (!valor) return null;
  let t = String(valor).trim();
  const link = t.match(/instagram\.com\/([^/?#\s]+)/i);
  if (link) t = link[1];
  t = t.replace(/^@+/, "").replace(/\/+$/, "").trim();
  return /^[A-Za-z0-9._]{1,30}$/.test(t) ? t : null;
}

// A dónde se abre Instagram: AL PERFIL, no al chat.
//
// El atajo de Meta, `ig.me/m/<usuaria>`, lleva directo a la conversación... en la app del
// celular. En la computadora tumba a "Esta página no está disponible" aunque el usuario
// esté bien escrito y la clienta exista: su propia documentación lo dice con todas sus
// letras —"ig.me links are currently not supported on Instagram Web"—. Y en Cobranza se
// trabaja desde la compu.
//
// El perfil abre siempre: en la compu y en el celular, con cuenta personal o de negocio.
// De ahí el botón "Enviar mensaje" es un toque más, y ese toque es más barato que un
// callejón sin salida: quien llega a la página rota cree que ya mandó el recado y la
// clienta nunca se entera de que debe.
export function linkDeInstagram(usuario) {
  return usuario ? `https://www.instagram.com/${usuario}/` : null;
}

// WhatsApp sí abre con el mensaje ya escrito, de un solo toque. Pero solo una de cada
// cuatro clientas tiene teléfono guardado, así que ese botón aparece nada más cuando hay.
export function telefonoWhatsApp(valor) {
  const d = String(valor || "").replace(/\D/g, "");
  if (d.length === 10) return "52" + d;             // como se teclea aquí
  if (d.length === 12 && d.startsWith("52")) return d;
  if (d.length === 13 && d.startsWith("521")) return d;
  return null;
}
