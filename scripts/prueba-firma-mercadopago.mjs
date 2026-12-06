import crypto from "crypto";
import { readFileSync } from "fs";

// El 6 de diciembre, con todo configurado y la firma correcta en su lugar, un pago real
// de $15 se rechazó: la venta se quedó esperando pago mientras el dinero ya había salido.
//
// MercadoPago pasa el `data.id` a MINÚSCULAS para armar el texto que firma, cuando el id
// trae letras —los de Checkout Pro son del estilo ORDTST01M96...—. Su documentación no lo
// dice, y PEOR: su propio simulador de notificaciones firma con el id TAL CUAL. O sea que
// probar con el simulador contestaba "todo bien" mientras un pago de verdad se caía.
//
// Esta prueba fija que las dos formas se aceptan, y que una firma de otra clave no.

const BASE = process.env.BASE_URL || "https://www.norestecm.com";
const RUTA = "/api/mercadopago/webhook";

let SECRETO = process.env.MERCADOPAGO_WEBHOOK_SECRET || null;
if (!SECRETO) {
  for (const linea of readFileSync(".env.local", "utf8").split("\n")) {
    const m = linea.match(/^\s*MERCADOPAGO_WEBHOOK_SECRET\s*=\s*(.*?)\s*$/);
    if (m) SECRETO = m[1].replace(/^["']|["']$/g, "");
  }
}
if (!SECRETO) {
  console.error("Falta MERCADOPAGO_WEBHOOK_SECRET");
  process.exit(1);
}

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

// Un id con letras, como los que de verdad manda Checkout Pro.
const ID = "ORDTST01PRUEBA" + Date.now().toString(36).toUpperCase();

async function tocarPuerta({ idQueFirma, secreto }) {
  const requestId = "prueba-" + crypto.randomUUID();
  const ts = Math.floor(Date.now() / 1000);
  const manifiesto = `id:${idQueFirma};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac("sha256", secreto).update(manifiesto).digest("hex");

  const r = await fetch(`${BASE}${RUTA}?data.id=${ID}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-request-id": requestId,
      "x-signature": `ts=${ts},v1=${v1}`,
    },
    body: JSON.stringify({ type: "payment", data: { id: ID } }),
  });
  const d = await r.json().catch(() => ({}));
  return String(d.nota || "");
}

// 1. Firmado con el id TAL CUAL —así firma el simulador de MercadoPago—.
const talCual = await tocarPuerta({ idQueFirma: ID, secreto: SECRETO });
if (!/firma inválida/i.test(talCual)) ok(`se acepta la firma con el id tal cual ("${talCual}")`);
else fail("se rechazó la firma con el id tal cual, que es como firma el simulador");

// 2. Firmado con el id en MINÚSCULAS —así firma un pago de verdad—.
const minusculas = await tocarPuerta({ idQueFirma: ID.toLowerCase(), secreto: SECRETO });
if (!/firma inválida/i.test(minusculas)) ok(`se acepta la firma con el id en minúsculas ("${minusculas}")`);
else fail("SE RECHAZÓ la firma con el id en minúsculas: así firma MercadoPago un pago real");

// 3. Y una firma de otra clave sigue sin pasar. Si esto falla, el candado no sirve.
const ajena = await tocarPuerta({ idQueFirma: ID.toLowerCase(), secreto: "no-es-la-clave-buena" });
if (/firma inválida/i.test(ajena)) ok("una firma hecha con otra clave sí se rechaza");
else fail(`una firma de otra clave pasó el candado ("${ajena}")`);

console.log(`\nLa firma de MercadoPago (${BASE})\n` + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
