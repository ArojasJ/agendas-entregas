# Reglas de la casa

Cosas que ya se rompieron una vez y no deberían romperse otra. No es documentación
del proyecto: es la lista corta de trampas conocidas.

## El "dónde está" se le pregunta al PRODUCTO, nunca a la venta

El lugar de la mercancía vive en el producto:

| Dato | Dónde vive |
|---|---|
| Caja / Estante | `sale_items.ubicacion` + `sale_items.caja` |
| Paquete armado | `sale_items.paquete_booking_id` |
| Guardado aparte | `sale_items.lugar_propio` |

`sales.ubicacion` sigue existiendo y sigue siendo lo que escribe la aplicación —hay
seis lugares que lo hacen—, pero ya no es de donde se lee: es el lugar **por default**
de la compra, el que heredan sus productos mientras nadie mueva ninguno. Dos
disparadores lo bajan al producto: `trg_bajar_lugar_a_los_productos` cuando cambia la
venta, y `trg_heredar_lugar_de_la_compra` cuando se agrega un producto. Ver las
migraciones `2026-11-14-lugar-por-producto.sql` y
`2026-12-15-el-lugar-de-cada-producto.sql`.

**Un producto puede guardarse aparte, y entonces el disparador lo deja en paz.** Esa
migración de noviembre avisaba que el día que una pantalla guardara el lugar de UN
producto habría que quitar el disparador; ese día llegó —un espejo grande no cabe en la
caja donde sí caben las tres blusas— y en vez de quitarlo se le enseñó a respetar
`lugar_propio`. Lo escribe `guardarLugarDelProducto()`, con `tipo: "venta"` para volver
a juntarlo. Lo normal no cambió: vendes y todo hereda el lugar de la compra.

**Lo que de verdad se rompió al hacerlo, y es lo que hay que cuidar:** `cajasLibres()` y
`duenosDeCajas()` son lo único que impide meter mercancía de dos clientas en la misma
caja, y le preguntaban a la VENTA (`sales.ubicacion = 'caja'`, `sales.caja`). Una caja
ocupada por un solo producto movido a mano **no aparece ahí**: con la compra en estante,
`sales.caja` es null y esa caja se ve LIBRE. Es la caja 29 de Michelle Ac otra vez, que
ya acabó con cosas de dos personas revueltas. Las dos le preguntan ahora a `sale_items`.
Medido al cambiarlas: las dos consultas ven **las mismas 112 cajas ocupadas**, cero
diferencias — el cambio no movió nada de lo de hoy, solo abrió lo que antes era ciego.

**Mover mercancía de lugar NO es editar la venta.** El candado del corte de caja protege
dinero ya contado; dónde está guardada una blusa no es dinero. Una venta cobrada hoy se
entrega la semana que viene: sus cosas siguen en una caja y esa caja tiene que poder
corregirse. El botón de cambiar lugar colgaba de `puedeEditar`, que incluye `!yaCortada`,
así que toda venta ya cortada tenía la dirección de su mercancía congelada — y desde la
ficha de la clienta sí se podía mover, o sea que el candado ni siquiera estaba cerrado:
solo escondido. Va por `puedeMoverLugar`.

**Y una compra repartida tiene que DECIR que está repartida.** El encabezado "Dónde está"
leía `sales.ubicacion`, que es un solo lugar: con el espejo en el estante habría seguido
diciendo "Caja 54" y mandando a alguien en balde. Ahora agrupa por lugar real y enseña
los dos con cuántas cosas hay en cada uno. Ver `scripts/prueba-guardar-aparte.mjs` y
`scripts/e2e-lugar-por-producto.mjs`.

Ya se equivocaron tres pantallas preguntándole el lugar a la venta, y las tres se
arreglaron por separado:

1. **Clientes** — mostraba en su caja cosas que ya estaban en un paquete
2. **Punto de venta** — lo mismo al sugerir dónde guardar
3. **Chequeo** — pedía ubicar la bufanda de una clienta que ya estaba empacada
4. **Pedidos Web** — "Falta decir dónde se guardan" pedía acomodar **64 pedidos** y solo
   UNO tenía mercancía en la bodega; los otros 63 estaban entregados o dentro de un
   paquete, algunos desde mayo. Esta se escondió distinto y vale la pena saber cómo: el
   filtro de "ya entregado" **sí estaba escrito**, pero `/api/sales` nunca pedía
   `delivery_status`, y `undefined !== "delivered"` es `true` para todo. Un filtro que no
   filtra nada se ve igual que uno que funciona. **Si vas a filtrar por un campo,
   asegúrate de que la consulta lo pida** — `faltaGuardarElProducto()` en
   `lib/faltaGuardar.js` avisa a gritos cuando el renglón llega sin él, y
   `scripts/prueba-pedidos-web-por-guardar.mjs` revisa que `/api/sales` lo siga pidiendo.
   Vive en su propio archivo, sin tocar la base, porque lo usa una pantalla del navegador:
   meterlo en `lib/ubicaciones.js` arrastraría la llave de servicio de Supabase al paquete
   que descarga el cliente. **Una lista con 63 renglones de más no se limpia: se deja de
   abrir**, y el día que caiga ahí un pedido de verdad se queda tirado.

El filtro correcto, como quedó en `app/api/panel/chequeo/route.js`:

```js
.is("sales.ubicacion", null)
.is("paquete_booking_id", null)   // lo que ya está en un paquete SÍ tiene lugar
```

Y para leer, usa `loQueTieneGuardado()` en `lib/ubicaciones.js` en vez de mirar
`sales.ubicacion` a pelo: devuelve `ubicacion: "paquete"` para lo empacado, agrupa por
lugar real y ya sabe enseñar una compra repartida en dos cajas.

La única excepción es `pendientes_sacar`, que guarda caja y ubicación **congeladas**:
ahí el producto ya dejó de pertenecer a la venta, así que preguntarle a la venta
mandaría a la bodega a la caja donde esa compra esté hoy y no a donde quedó la
mercancía. Ver `migrations/2026-11-24-sacar-de-la-bodega.sql`.

**Una venta con todo entregado no tiene lugar: tiene "Entregado".** `sales.ubicacion` se
escribe al vender y solo se borra cuando la clienta ya no tiene NADA en la bodega
(`liberarSiYaNoQuedaNada`), así que una venta entregada de una clienta que sigue
teniendo otras cosas conserva su caja para siempre. El detalle de venta enseñaba
"📦 Caja 54 · También tiene caja 7" debajo de un renglón que decía ENTREGADO: esa caja
lleva vacía desde que la clienta se llevó su vestido, y la 54 ni siquiera estaba ya en
su ficha. Había 93 ventas así —55 con caja y 38 con estante—. **Antes de enseñar un
lugar hay que preguntar si queda algo por entregar**, igual que hace
`loQueTieneGuardado()`. Ver `scripts/prueba-donde-esta-entregado.mjs`.

## Otras reglas que ya costaron caro

- **Quitar un producto de una venta no lo saca de la caja.** El renglón se borra y el
  producto vuelve a existencias, pero la mercancía sigue guardada: apartada a nombre de
  quien ya no la compró y, como el sistema la da por disponible, vendible por error.
  Quien quita el producto casi nunca es quien va por él, ni el mismo día ni desde el
  mismo aparato, así que el recado se escribe en `pendientes_sacar` y sale en la
  Bitácora hasta que alguien lo palomee. Vive en `editarVenta()`.

- **Entregar no es cobrar.** Marcar entregado el último producto de una venta a crédito
  no la liquida. Solo se cierra si el dinero ya estaba registrado; si sigue debiendo, se
  pregunta. El código viejo subía `down_payment` al total y borraba la deuda sin que
  nadie se enterara: 56 ventas quedaron así, y el enganche original ya no se puede
  recuperar. Vive en `liquidarSiYaSalioTodo()`.

- **La fecha de entrega la pone la base, no la aplicación.** Hay demasiados lugares que
  marcan entregado como para confiar en que todos se acuerden; el disparador
  `trg_marcar_cuando_se_entrego` lo resuelve. **Ojo: solo corre al ACTUALIZAR.** En un
  alta hay que poner la fecha a mano — ver `comoNaceElProducto()`.

- **Una venta sin clienta nace entregada.** En el mostrador la venta y la entrega son el
  mismo acto. Si nace pendiente, nadie la va a marcar nunca.

- **El doble cobro de envío solo lo dispara un domicilio fallido.** Es el viaje perdido
  lo que se vuelve a cobrar. Antes contaba todos los tipos y le cobraba $90 a quien no
  había pasado a recoger a bodega. Vive en `lib/penalizacionEnvio.js`.

- **El envío se guarda; la deuda se pregunta.** `bookings.amount_due` es UN número
  —deuda + envío— congelado al armar el paquete. Nadie puede volver a separarlo, y la
  deuda se mueve después porque la clienta abona. Restarlo para sacar el envío falla
  siempre: a Monica Luna le salieron $900 de envío (era el precio de su ropa) y a
  Katia $1,145 (era su deuda, ya pagada). El envío vive en `bookings.envio`, que es el
  único dato del cobro que no sale de ninguna venta; la deuda se le pide a la venta
  cada vez, con `resumenDeCobro()`. **El envío NO entra a las finanzas ni al corte:**
  entregar no genera ningún pago, y así se queda. Ver
  `migrations/2026-11-25-el-envio-se-guarda.sql`.

- **`amount_due` de un paquete armado es una foto vieja.** Se escribe al armar y nadie
  la refresca: si la clienta paga entre que se arma y se entrega, la tarjeta del
  repartidor la sigue mandando a cobrar. Solo se actualiza volviendo a armar el
  paquete. Mientras siga así, lo que se enseñe en pantalla se calcula en vivo, no se
  lee de ahí.

- **Un modal no ve el estado de la pantalla que lo abre.** `CashboxHistoryModal` es un
  componente aparte, y adentro traía `{cobrosPendientes.length > 0 && <CobroPendiente/>}`,
  que es estado de la pantalla de Entregas. Dos daños de un solo renglón mal puesto:
  abrir "Ver historial de cortes" tumbaba la página con *cobrosPendientes is not
  defined*, y la pregunta "¿ya te pagó?" no podía salir nunca al entregar, porque solo
  se dibujaba dentro de un modal que ni se abría. Lo segundo es peor: sin preguntar,
  entregar se parece a cobrar. Los diálogos del negocio van en la pantalla, no dentro
  de otro modal.

- **Nunca borres una entrega que tenga productos adentro**
  (`sale_items.paquete_booking_id`): desarma el paquete sin que nadie se entere.

- **Las ventas que ya entraron a un corte de caja no se editan.** Ese dinero ya se contó.

- **No existe el saldo a favor.** Cancelar sigue penalizando el 15% y ese dinero se lo
  queda el negocio y entra al corte, igual que siempre. Lo que la clienta pagó de más
  se le devuelve EN EFECTIVO y no se apunta en ningún lado. El sistema lo acreditaba y
  nadie lo usaba nunca —ni una sola venta se pagó con saldo— mientras le prometía a la
  clienta un dinero que en la práctica se le entregaba a mano. La columna
  `clients.saldo_favor` quedó en cero para todas; no la vuelvas a llenar.

- **El lugar de una entrega se guarda, no se adivina cada vez.** `bookings.lat/lng`
  existían desde siempre y estaban vacías en las 318 entregas desde octubre, mientras el
  mapa del repartidor le mandaba a Google el TEXTO de la dirección —"Cto bosque de
  leopardo, Parajes del bosque 1"— para que adivinara. El 26 de noviembre la ruta se
  abrió de Los Ángeles a Cuba con los pines encimados: cuando Google no entiende,
  contesta el centro del país, y ese solo punto desencuadra el mapa entero. Lo resuelve
  `lib/ruta/coordenadas.js`, que prefiere el pin que mandó la clienta (`location_url`),
  lo sigue si es corto, y solo entonces pregunta por el texto acotado a La Laguna.
  **Lo que caiga fuera de la caja se descarta: es la respuesta de relleno de Google, no
  una dirección.** Se guarda una vez y `geoAddress()` en `lib/address.js` ya lo prefiere.
  Quien agregue otra pantalla con mapa usa ese módulo; no vuelve a geocodificar por su
  cuenta ni manda direcciones de texto a Maps.

- **Un link de Maps sin coordenadas NO es un link sin lugar.** Cuando la clienta
  comparte un NEGOCIO en vez de soltar un pin, el link largo queda
  `/maps/place/Alumitec,+Av+Mina+746,+Zona+Centro,+35000+Gómez+Palacio/data=!4m2!…`:
  ni `!3d!4d` ni `@lat,lng`, solo el nombre. Caer de ahí al texto que tecleó la clienta
  es lo que mandó a @Ferisra30 a 5.5 km de su taller, a una calle del mismo nombre en
  **otra ciudad**, y con ese punto falso se armó la ruta del 30 de noviembre: Torreón
  primero y luego de regreso a Gómez. Ese nombre es la dirección **canónica de Google**
  y le gana siempre al texto tecleado — `nombreDelLink()` lo saca. **Un lugar mal
  guardado no se arregla solo:** `scripts/guardar-lugar-de-entregas.mjs --revisar`
  vuelve a preguntarle al pin y avisa de los que no coinciden.

- **El campo del pin es texto libre, no una URL.** La gente pega lo que Maps le dio y a
  veces le escribe algo alrededor. Pedirle que empiece con `http` daba el pin por
  inexistente, y `fetch()` con basura adelante no falla suave: truena con *Failed to
  parse URL*, el `catch` contestaba null y el lugar terminaba saliendo del texto que
  tecleó la clienta. Paloma García tenía `"Cto. https://maps.app.goo.gl/…"` —el link
  estaba perfecto— y acabó en **Ejido el Águila, a 7.3 km de su casa**, porque Google
  agarró la palabra "Paloma" de `Col: Paloma Maribel`. De 1,327 entregas con pin, 123
  traen algo que no es una URL limpia. **El link se SACA del campo con
  `linkDeLaUbicacion()`; nadie vuelve a preguntar si empieza con `http`.** Y lo que no
  es link tampoco es basura: coordenadas pegadas a pelo (`coordsEnElTexto()`, decimal o
  en grados) y lo que Maps ESCRIBIÓ —código plus, o dirección con CP y estado
  (`textoDeMaps()`)— le ganan al texto tecleado, porque los redactó Google. Una
  referencia a mano como "Frente a secundaria" NO cuenta: geocodificarla manda al
  repartidor a cualquier secundaria de Torreón. Ver `scripts/prueba-pin-sucio.mjs`.

- **Dos paradas en el mismo punto se tapan.** El mapa dibuja los pines encimados y solo
  se ve el de arriba, así que el repartidor reportó que "la parada 1 no sale". Pasa de
  verdad: la misma clienta agendada dos veces en el mismo domicilio. `agruparEncimadas()`
  junta lo que esté a menos de 60 m en un solo pin con los dos números ("1·2"), que es
  lo honesto porque es una sola parada física. **Ninguna parada puede quedar invisible
  en el mapa.**

- **El mapa de la ruta es un mapa, no una foto.** Era un `<img>` con
  `maps/api/staticmap`: el repartidor nunca lo pudo mover ni acercar y nadie se enteró
  hasta que lo dijo él. Vive en `app/panel/entregas/ruta/MapaDeLaRuta.js`. La foto quedó
  solo como respaldo para cuando no cargue Google en la calle. **Google Maps se carga con
  `lib/ruta/googleMaps.js` y nada más:** dos cargadores sobre la misma etiqueta `<script>`
  se pisan, y el segundo usa `window.google` antes de que exista.

- **Instagram no abre el chat con el mensaje ya escrito.** Meta solo documenta `?ref=` en
  `ig.me/m/<usuaria>`, y ese parámetro ni se ve: le llega a un servidor, no a la caja de
  texto. Hay blogs que juran que `?text=` funciona; no está documentado y se contradicen
  entre ellos. Por eso el botón **copia y luego abre**, en ese orden y sin esperar: el
  permiso del portapapeles pide que la pestaña esté enfocada, y en cuanto abre Instagram
  deja de estarlo —al revés, el navegador rechaza la copia y el recado se manda vacío.
  WhatsApp sí acepta `?text=`, pero solo una de cada cuatro clientas tiene teléfono
  guardado. Vive en `lib/mensajeCobranza.js`.

- **`ig.me` en la computadora solo alcanza las conversaciones que YA existen.** Con una
  clienta a la que nunca se le ha escrito tumba a **"Esta página no está disponible"**,
  aunque el @ esté perfecto y la cuenta exista — por eso funcionaba con unas clientas y
  con otras no. En el celular abre la app justo en su chat y no falla. **Se queda así a
  propósito**, decisión del dueño: *"aunque no funcione en web, desde el celular me es
  igual de fácil"*. Por eso el modal avisa con todas sus letras que el @ no está mal,
  para que nadie se ponga a corregir una ficha que está bien.

  **Mandar al perfil en vez del chat salió peor y ya se intentó:** el botón "Enviar
  mensaje" solo aparece en el perfil de quien TÚ sigues, y el negocio no sigue a sus
  clientas —a @jauregui2039 solo le salía "Seguir también"—. Se llegaba al perfil sin
  manera de escribirle. El único camino que sirve siempre en la compu es buscarla en la
  bandeja de Mensajes. Lo decide `linkDeInstagram()`; ninguna pantalla arma el link a mano.

- **Los textos que lee la clienta viven en `lib/`, no en la pantalla.** `mensajeConfirmacion.js`
  y `mensajeCobranza.js` son la voz del negocio y llevan adentro los números de cuenta.
  Copiados en cada pantalla terminan diciendo cosas distintas —o mandando a depositar a
  una cuenta vieja— sin que nadie se entere. **Y el plazo lo dice la tarjeta, no el
  texto fijo:** decirle "el día de hoy vence" a quien vence mañana es mentirle a la
  clienta con el dinero de por medio.

- **`Number(x) || 0` convierte un dedazo en un CERO silencioso.** `Number("$615.61")` no
  es 615.61: es `NaN`, y ese `|| 0` lo vuelve cero. El dueño copiaba el costo de su
  calculadora —que lo da con signo de pesos—, lo pegaba en la variante y la pantalla le
  contestaba **"Producto actualizado"** mientras guardaba 0. Pasó ocho veces con las
  muñequeras Coach y también en un producto recién creado; esas piezas entraban al
  inventario contadas como **ganancia completa**. Se vio poniendo un vigía sobre la base
  que mira `xmin`, el número de transacción de cada renglón: cambia aunque se reescriba
  el mismo valor, y así se supo que el guardado SÍ llegaba y lo que traía era un cero.
  En los abonos era peor: `NaN <= 0` es **falso** y `NaN > deuda` también, así que
  "$500" se colaba por los dos filtros y llegaba al servidor como `null`.
  **Toda cantidad que escriba una persona se lee con `leerCifra()` de `lib/cifras.js`**,
  que entiende `$`, millares y la coma decimal, y devuelve **`null` —nunca cero—** cuando
  no se puede leer. Los campos se limpian al teclear con `limpiarAlEscribir()`, para que
  se vea que el pegado quedó bien, y `cifraIlegible()` detiene el guardado en vez de
  tragarse un cero. Ver `scripts/prueba-cifras.mjs` y `scripts/e2e-costo-pegado.mjs`.

- **Las variantes salen barajadas cada vez que guardas.** La consulta las pide sin decir
  en qué orden, y Postgres las entrega en el orden físico del disco, que cambia cada vez
  que se actualiza una fila —y guardar actualiza TODAS—. Medido: NEGRA se movió del lugar
  3 al 5 con un solo guardado. Quien edite un producto de ocho colores no encuentra dos
  veces el mismo en el mismo lugar.

- **Paquetería no se corta por el día de hoy.** Las demás pestañas de Entregas enseñan
  de hoy en adelante, y está bien: lo de ayer ya se entregó. Un paquete no: se agenda un
  día y se cotiza, se arma y se manda otro. La tarjeta se iba de la pantalla al día
  siguiente sin estar cerrada, y para prepararla o darla por entregada había que
  acordarse de la fecha en que se agendó e ir a buscarla con el filtro. Mientras siga
  pendiente se queda, por vieja que sea. **Cerrada es "Entregado" o "Intento fallido"**
  —en paquetería ese segundo estado lo pone el dueño a mano cuando el envío ya no va a
  salir: las 43 así no tienen producto adentro ni se prepararon nunca—. Y como la lista
  ya no es de un solo día, **la tarjeta tiene que decir de qué día es** y su liga de
  preparar lleva SU fecha, no la de hoy. Ver `scripts/prueba-paqueteria-pendiente.mjs`.

- **El simulador de MercadoPago firma distinto que un pago de verdad.** Para armar el
  texto que firma, MercadoPago pasa el `data.id` a **minúsculas** cuando trae letras —los
  de Checkout Pro son del estilo `ORDTST01M96DNW4…`—, y eso no lo dice en ninguna parte
  de su documentación. **Su propio simulador de notificaciones lo firma TAL CUAL**, así
  que probar con el simulador contestaba que todo estaba bien mientras un pago real se
  rechazaba por firma inválida. Así se escondió desde el 19 de octubre. El 6 de diciembre
  se vio con dinero de por medio: $15 cobrados, aviso recibido, firma rechazada y la
  venta quedada en `pending_payment` —en producción eso es una clienta que paga y pierde
  su pedido a los 30 minutos, con el inventario devuelto a la tienda—. Se aceptan **las
  dos formas**, porque las dos las manda MercadoPago. **Una integración de cobro no se da
  por buena con el simulador: se prueba con un pago real.** Ver
  `scripts/prueba-firma-mercadopago.mjs`.

- **El catálogo en línea tiene SU precio, y la venta se registra con el otro.** El precio
  del sistema es el de Instagram: ahí la clienta transfiere y llega completo. En la web
  MercadoPago se queda 3.49% + $4 + IVA, así que el catálogo enseña el precio con la
  comisión ya adentro —$390 sale en $413— para que al banco llegue el precio de lista.
  Lo calcula `precioWeb()` en `lib/precioWeb.js` y **ahí está la tarifa: se cambia en un
  solo lugar**. La que se usa es la **más cara del checkout, no la más común**: casi todo
  cobra 3.49%, pero el efectivo (OXXO y depósitos) cobra **3.79%**, y calculando con
  3.49% una clienta que pagara en OXXO dejaba 75 centavos menos que el precio de lista.
  Un peso de más en el catálogo cubre todas las formas de pago. Nadie captura ese precio a mano ni se guarda en la base: se calcula.
  **La venta se REGISTRA al precio del sistema**, no al que cobró MercadoPago: apuntar
  los $413 inventaría $23 de ingreso que nunca entraron a la cuenta. Por eso
  `checkout-pago` lleva dos totales y el webhook escribe `venta.total`, no lo que pagó
  la clienta. Ver `scripts/prueba-precio-web.mjs`.

  **Es precio por CANAL, no recargo por forma de pago.** En la web ese es EL precio y lo
  paga igual quien use crédito, débito o transferencia. Cobrar de más en el checkout por
  pagar con tarjeta **es ilegal en México** (PROFECO, art. 7 Bis de la LFPC, multas desde
  $733). El día que alguien ofrezca "pásame transferencia y te lo dejo más barato" DENTRO
  del checkout web, deja de ser precio de canal y se vuelve justo eso.

  Y **lo que se enseña tiene que ser exactamente lo que se cobra**: `/compra/[id]` es la
  pantalla de la clienta y ahí van los precios de la web —un recibo que dice $390 cuando
  su banco dice $413 es un reclamo seguro—, mientras el panel enseña el del sistema.
  `sales.expires_at` es la marca de que se cobró en línea: solo lo escribe `checkout-pago`.
  En modo **apartado** se enseña el del sistema, porque ahí no hay comisión que cubrir.

- **El cargo tiene que decirle a la clienta quién se lo hizo.** Sin
  `config.statement_descriptor` en la orden, en su estado de cuenta aparece un cobro que
  no reconoce, y lo que hace entonces no es hablarle al negocio: le reclama al banco. Un
  contracargo cuesta muchísimo más que la comisión de la venta. Son **13 caracteres** y
  MercadoPago no avisa si te pasas: lo corta, y un nombre cortado a la mitad se reconoce
  igual de mal que ninguno. Vive en `DESCRIPCION_EN_LA_TARJETA`, en `lib/mercadopago.js`.
  **Ojo con dónde va:** el ejemplo de la documentación enseña `config` con ese campo solo,
  pero nosotros ahí dentro ya mandamos `config.online` con las URLs de retorno —se
  verificó contra la API real que los dos conviven—.

- **Entre menos le cuentes a MercadoPago, más pagos buenos te rechaza.** Su antifraude
  decide con lo que le mandas, y un pago rechazado es una venta perdida de una clienta que
  SÍ tenía dinero, de la que nadie se entera nunca. Por eso la orden lleva quién compra
  (`payer.first_name`, `payer.last_name`, `payer.phone`) y qué compra
  (`items[].description`, `category_id`, `picture_url`). **Nada de esto está documentado:
  se probó contra la API real.** Lo que contestó: esos seis se aceptan, y
  **`additional_info` existe pero no admite NADA adentro** —se probaron `payer`,
  `registration_date`, `ip_address`, `platform_id`, `marketplace`, `items` y `shipments`,
  las siete devolvieron `additionalProperties not allowed`—, así que la fecha de registro
  de la clienta no se puede mandar por esta API por más que el panel la pida.
  **Un campo vacío no es "sin dato":** MercadoPago lo valida igual y un `picture_url: ""`
  tumba la orden entera, o sea que nadie puede pagar; lo que no hay, no se manda.
  La categoría **no la valida** —se le mandó "ropa" y la aceptó—, así que mandar las
  nuestras tal cual sería ruido: `industriaDe()` las traduce a las suyas. Y como solo 44
  de 429 productos traen descripción capturada, `describirProducto()` arma una con el
  nombre, la variante y la categoría antes que mandar el campo vacío. Todo vive en
  `lib/mercadopago.js`. Ver `scripts/prueba-orden-completa.mjs`.

- **La clienta regresa del pago ANTES de que llegue el aviso que lo registra.** Con
  `config.online.auto_return: "approved"` MercadoPago la manda de vuelta en el instante en
  que aprueba el cobro, pero quien marca la venta pagada es su aviso al servidor, y eso
  tarda —medido: **medio minuto**—. En ese hueco el recibo enseñaba "¡Pago recibido!" en
  verde y debajo `Total pagado $0.00` con el total completo como **saldo pendiente**: a
  alguien que acaba de pagar se le decía que seguía debiendo. Y el estado salía **en
  crudo** —`pending_payment`, en la cara de la clienta—, porque el último `else` pintaba
  `sale.status` tal cual. Ahora `/compra/[id]` vuelve a preguntar cada 2 segundos mientras
  no entre el aviso, enseña "Confirmando tu pago…" en vez de números que mienten, y
  **se rinde a los 20 segundos**: si para entonces no llegó, algo falló de verdad y ella
  tiene que ver su estado real, no quedarse con "Confirmando…" para siempre ni mañana al
  volver a abrir el mismo link. Antes casi no pasaba porque había que ver un link en letra
  chica y darle clic; con el regreso automático el hueco es seguro.
  **El regreso NUNCA decide si se pagó** —`?pago=ok` lo puede teclear cualquiera—: eso lo
  sigue decidiendo el webhook, que le vuelve a preguntar a MercadoPago.
  **Y es `"approved"`, no `"all"`:** pagando en OXXO el resultado es *pendiente*, y esa
  pantalla es la que trae el código de barras para ir a pagar.

- **Lo de adentro de un `.select(\`…\`)` de Supabase NO es código: es texto que viaja a la
  base.** Un comentario `//` ahí dentro se manda tal cual, PostgREST no lo entiende y la
  consulta entera deja de parsear. Pasó en `app/api/public/sale/[id]`: cuatro renglones de
  explicación junto a `clients ( name, instagram, phone )` dejaron el recibo contestando
  **404 a una clienta que acababa de pagar**. Y no lo caza nada: el archivo es JavaScript
  válido, `next build` compila feliz, y el error solo aparece cuando alguien abre la
  pantalla. Lo cachó `scripts/prueba-agendar-desde-el-recibo.mjs`, que le pega a la API de
  verdad. **La explicación va ARRIBA de la llamada, nunca adentro del texto.**

  **Y una columna que no existe tampoco deja un hueco: se lleva la consulta entera.** El
  expediente de la clienta pedía `time` en `bookings` —columna que nunca existió; la hora
  no se guarda ahí— y PostgREST rechazaba la consulta completa. `data` llegaba null, el
  `|| []` lo volvía una lista vacía, y **una clienta con entrega agendada se veía igual
  que una sin ninguna**. Pasó inadvertido hasta que una prueba buscó la entrega que
  acababa de crear. Dos cosas: **no te tragues el `error`** de Supabase aunque tengas un
  valor de respaldo —un `console.error` habría contado la historia completa—, y cuando
  una lista salga vacía sin explicación, lo primero que hay que dudar es si alguna
  columna del `.select()` existe de verdad.

- **Quien paga en línea no sabe que falta agendar.** Nadie le habló por teléfono para
  decirle cómo le va a llegar su producto: pagó, cerró y se quedó esperando un paquete que
  no va a salir, porque del otro lado no hay a dónde mandarlo. Por eso `/compra/[id]` le
  dice el paso que falta con todas sus letras y la manda a `/agendar?compra=<venta>`, que
  le llena nombre, teléfono e Instagram con lo que ella misma tecleó al comprar —volver a
  pedirle los tres datos que acaba de dar es justo donde se abandona—. **El autollenado de
  `/agendar` que ya existía NO le sirve: depende de tener sesión, y ella no se registró.**
  Si llegó con `?compra=`, esos datos le ganan al perfil, que contesta después y se los
  pisaría. Y la entrega se agenda **diciendo qué lleva**: sin sesión no hay productos de
  dónde escoger, así que antes se guardaba en blanco y quien la preparaba se quedaba con
  un día y una dirección pero sin saber qué meterle — lo arma `textoDeProductos()`.
  **Las formas de entrega no se enumeran en el recibo:** la bodega se abre y se cierra, y
  una lista ahí se queda vieja prometiendo algo que al llegar a `/agendar` no existe.

- **Lo pagado es `down_payment` MÁS los abonos, nunca las dos cosas por el mismo dinero.**
  Así lo leen `loQueDebe()`, el corte de caja y la ficha de la clienta. El webhook de
  MercadoPago escribía el pago en los dos lados: una venta de $450 aparecía con $900
  pagados y $450 a favor, y el corte salía inflado. Una venta pagada de contado solo
  escribe `down_payment`, igual que el punto de venta.

- **Un pedido web pagado en línea no tiene a nadie enfrente.** Antes el pedido web era
  un recado: la clienta pedía, alguien le hablaba, cobraba y al cobrar le elegía caja o
  estante con la pantalla delante. Pagando en línea esa persona ya no existe —la venta
  puede caer el sábado a las once de la noche, con la tienda cerrada hasta el lunes—,
  así que las dos cosas que hacía tienen que pasar solas: darle lugar y dejar el recado
  de ir a guardarlo. Sin eso el producto sale del inventario y se queda tirado sin que
  nadie sepa que hay que guardarlo. Lo hace `acomodarPedidoWebPagado()` en
  `lib/ubicaciones.js`, con las MISMAS reglas del mostrador (`proponerUbicacion()`).
  **Corre al confirmarse el pago, no al apartar:** una reserva de 30 minutos que nadie
  paga dejaría una caja apartada a nombre de nadie. **Y el recado va SIEMPRE**, a
  diferencia del punto de venta, que solo lo deja cuando el admin vende fuera de la
  bodega: ahí la trabajadora tiene el producto en la mano y guardarlo es parte del mismo
  acto; aquí no hay nadie. El único camino que marca pagada una venta web es el webhook
  de MercadoPago; si algún día hay otro, también tiene que acomodar.

- **Dos pedidos web pagados a la vez pueden pedir la misma caja.** Las cajas libres se
  consultan y se escriben en dos pasos, y en el mostrador eso nunca falló porque cobra
  una persona a la vez; el aviso de `duenosDeCajas()` está hecho para que lo lea un
  humano. Pagando solos no hay nadie leyendo. Por eso, después de escribir la caja se
  vuelve a preguntar quién la tiene, y si ya salió otra dueña ese pedido se va al
  **estante**, que no es de nadie: quedan dos recados de "Estante" y los acomoda una
  persona. Revolver la mercancía de dos clientas en una caja cuesta mucho más que un
  estante de más. Ver `scripts/prueba-pedido-web-acomodado.mjs`.

- **El aviso de pago nunca se toma como verdad.** El simulador mandó uno diciendo
  `total_paid_amount: 100000` y `accredited` sobre una orden que no se había pagado; el
  sistema no se lo tragó porque vuelve a preguntarle a MercadoPago por la orden con
  nuestro propio token, y solo esa respuesta decide. Por eso aceptar las dos formas de la
  firma no afloja nada: el candado que de verdad detiene un pago falso es el segundo.

- **No crees entregas de prueba con la fecha de hoy.** Le mueven la ruta al repartidor
  que está trabajando. Usa `scripts/fechaDePrueba.mjs`, que las manda 400 días adelante.

- **El orden de la ruta se guarda en la base, no en el celular.** Vivía en
  `localStorage.setItem("rutaOrder", …)`, o sea en la memoria de ESE teléfono: el panel
  nunca pudo verlo. El dueño veía la parada 1 en Gómez Palacio mientras el repartidor
  llevaba esa misma como la 7, y si él movía una con las flechas, menos. Ahora se copia
  a `bookings.orden_ruta` con `PATCH /api/panel/ruta`. **localStorage sigue mandando en
  el celular** —en la calle la ruta tiene que abrir sin señal—; la base es la copia para
  que el panel numere igual. **Quien no tenga `orden_ruta` sale con un punto, no con un
  número inventado:** dos pantallas numerando distinto no sirven ninguna de las dos. Ver
  `migrations/2026-12-01-el-orden-de-la-ruta-se-guarda.sql`.

- **Ruta en vivo también es un mapa de la casa.** Se quedó un mes con el código viejo
  mientras el del repartidor se arreglaba: geocodificaba el TEXTO de cada dirección cada
  vez que se abría, y cuando Google no entendía una hacía `return` — **esa parada
  desaparecía sin avisar**, y un mapa con 6 pines de 7 entregas se ve igual de bien que
  uno completo. Ahora lee `lat/lng` y dice en pantalla cuántas no pudo ubicar. También
  filtraba `type === "domicilio"` a secas, así que las paradas de paquetería nunca
  salían. **Si arreglas un mapa, arregla los dos.**

- **El costo de una venta es el que tenía el producto EL DÍA que se vendió.** `sale_items`
  guardaba a cuánto se vendió pero no a cuánto costó, así que el Dashboard le preguntaba
  el costo al producto al abrir el reporte. Dos daños, los dos invisibles. El primero:
  cambiar un costo le mueve la ganancia a las ventas viejas —una bolsa comprada en julio
  a $200 y vendida en $600 dejó $400; si en diciembre se vuelve a comprar y el dólar la
  subió a $260, el reporte de JULIO pasa a decir $340—. Pasaba de uno en uno al corregir
  un costo a mano; el **Registro de compras cambia 200 a 300 costos en una tarde, cada
  mes**. El segundo: los **267 productos con variante guardan el costo en la variante y
  dejan el del producto en CERO** —los 267, sin una sola excepción—, y como el reporte
  leía el del producto, esos 1,182 renglones contaban como **ganancia completa**:
  $144,105 de costo invisible en cinco meses, creciendo de $12,284 en julio a $36,093 en
  noviembre. Lo congela `trg_congelar_el_costo` en `sale_items.costo_unitario`, y lo pone
  la BASE porque hay **cuatro lugares** que crean renglones de venta —punto de venta,
  apartado web, pago en línea y `editarVenta()`— y confiar en que los cuatro se acuerden
  es como nació `trg_marcar_cuando_se_entrego`. **Ojo: solo corre al INSERTAR.** Para leer
  se usa `costoDelRenglon()` de `lib/costos.js`, que **avisa a gritos** cuando la consulta
  no pidió la columna: un margen calculado con el costo de hoy se ve idéntico a uno bueno.
  Vive en su propio archivo, sin tocar la base, porque lo usa una pantalla del navegador.
  El pasado real ya se perdió —no hay registro de lo que valía un producto en julio—, así
  que la migración congeló el de hoy: el error que ya traen se queda, pero deja de crecer.
  Ver `migrations/2026-12-07-el-costo-se-congela.sql` y `scripts/prueba-costo-congelado.mjs`.

- **La vuelta de compra se abre una vez y la captura no sale de su pantalla.** Antes
  regresaban de Estados Unidos y capturaban producto por producto en Inventario —buscar,
  abrir el modal, cambiar costo, cambiar stock, guardar, cerrar, repetir— sacando el costo
  con una calculadora aparte: etiqueta en dólares × 1.08 de tax × lo que costó el dólar.
  Al terminar no quedaba NADA contra qué comparar los tickets, así que un faltante en el
  camino no se enteraba nadie. Ahora el dólar se pregunta **una sola vez al abrir** y ya no
  se mueve: cambiarlo a media captura dejaría la mitad de los renglones con otro número.
  La cuenta vive en `lib/registroCompras.js` —la hacen el navegador y el servidor, y dos
  copias de una fórmula de dinero acaban dando números distintos— y **se enseña en pantalla
  mientras se teclea**, porque un "Guardado" encima de un cero no se nota nunca. El costo en
  pesos se **congela en el renglón**: el mes que entra el dólar vale otra cosa y esa vuelta
  tiene que seguir diciendo lo que dijo. Ver `migrations/2026-12-07-registro-de-compras.sql`.

- **Capturan tres personas en tres computadoras, así que el stock se SUMA en la base.**
  Leer el stock aquí y escribirlo después pierde capturas sin avisar: los tres leen 5, uno
  guarda 8, otro guarda 7, y las piezas del primero se borran sin dejar rastro. Lo hace
  `registrar_compra_item()` de un solo golpe —renglón, costo, precio y `stock = stock + n`—,
  y además **la base solo deja UNA vuelta abierta a la vez**: si cada quien abre la suya,
  los totales se parten en tres y el coteje contra los tickets deja de servir. Si alguien
  intenta abrir una segunda, se le mete a la que ya está. Misma familia que las dos clientas
  que piden la misma caja. **Y la pantalla se refresca sola cada 10 segundos**, porque sin
  eso cada una solo se enteraba de lo que capturaba ELLA: el total de Gaby ignoraba lo de
  Dennis, y ese total es lo único que se compara contra los tickets. De paso resuelve que a
  quien ya tenía la pantalla abierta antes de iniciarse la vuelta se le convierta el botón
  solo, sin recargar. Ver `scripts/prueba-captura-en-varias-compus.mjs`.

- **Descartar una vuelta no es borrarla: es deshacer lo que le hizo al inventario.**
  Capturar le suma stock de VERDAD a productos de verdad y les reescribe el costo, así que
  borrar la fila de `compras` dejaría las piezas inventadas dentro del inventario y el
  costo viejo perdido para siempre — mercancía fantasma que nadie podría explicar después.
  Hace falta por dos razones, y la segunda es la grave: ensayar el módulo sin ensuciar nada,
  y **el dólar mal tecleado**. Se pregunta UNA vez y ya no se mueve, así que un 1.95 en
  lugar de 19.50 deja los 50 renglones diez veces abajo y la única salida era darle
  "deshacer" cincuenta veces. Para poder deshacerlo de verdad, cada renglón guarda
  `costo_anterior` y `precio_anterior`, leídos con `FOR UPDATE` porque capturan tres
  personas a la vez y entre leer y escribir no puede colarse nadie. **`descartar_compra()`
  va del renglón más NUEVO al más viejo**: si el mismo producto se capturó dos veces, su
  costo anterior solo es el bueno al revés — al derecho, el segundo dejaría el costo del
  primero. Los productos que nacieron en la vuelta se van con ella, **salvo los que ya
  tengan una venta o variantes encima**: borrar algo con historia sería mucho peor que
  dejarlo. Ver `migrations/2026-12-07-descartar-la-vuelta.sql` y
  `scripts/prueba-descartar-la-vuelta.mjs`.

- **El coteje contra los tickets manda en DÓLARES, no en pesos.** El ticket americano ya
  trae el tax adentro y la etiqueta no, así que se compara `usd × 1.08` contra el total
  impreso. En pesos no sirve: un tipo de cambio mal tecleado —un número que se captura una
  sola vez y afecta toda la vuelta— se ve **exactamente igual que un robo**. En dólares la
  diferencia es mercancía. Se enseñan los dos, pero el que decide es el de dólares. Y
  **una diferencia no es un faltante**: puede ser mercancía sin registrar, cosas que no son
  inventario o un dedazo, por eso al cerrar se clasifica. Si todo lo que falta se llama
  "robo", el número deja de significar algo y se acaba ignorando. De los tickets solo se
  captura el TOTAL de cada uno: los productos vienen revueltos en las cajas y emparejarlos
  con su ticket tardaría más que la captura entera. Ver `scripts/prueba-registro-de-compras.mjs`
  y `scripts/e2e-registro-de-compras.mjs`.

- **El punto del repartidor tiene que ganarle a todo lo demás.** Era una flecha de
  tamaño 6 contra paradas de tamaño 14, y como él siempre está parado JUNTO a la entrega
  que va a hacer, quedaba debajo del pin rojo: el dueño lo reportó como "en ningún lugar
  me sale el puntito". Es lo único que se mueve en esa pantalla y hay que encontrarlo de
  un vistazo — punto grande, halo y `zIndex` por encima de todo.

- **Una pantalla que se baja todo y filtra en el navegador se pone lenta sola.** El
  Dashboard pedía las ventas de TODA la historia del negocio y tiraba el 86% adentro,
  porque su filtro viene en "Últimos 30 días": **3,372 ventas, 2.92 MB y 9.4 segundos
  para enseñar 469**. Nadie lo escribió mal; nació bien con 200 ventas y se fue pudriendo
  a 400 ventas al mes, que es lo peligroso —el día que se note ya lleva meses—. El
  periodo se recorta en la BASE (`?desde=`) y las columnas se nombran: con `*` viajaban
  las 18 de `sales` para usar cinco. Medido después: **0.96 s y 0.25 MB, 10.8× más
  rápido**. Dos trampas al hacerlo: la tabla de 7 días lee `sales`, no lo que la pantalla
  filtró, así que **nunca se le piden a la base menos de 7 días** por corto que esté el
  filtro —con "Ayer" saldría en ceros y una tabla de ceros se ve igual de bien que una
  llena—, y se piden dos días de más porque la base guarda UTC y la pantalla compara en
  hora local. **No hizo falta ningún índice:** `sales` pesa 880 kB y la consulta pelada
  tarda 0.7 ms; lo que pesaba eran los joins y los megas de regreso. Medir antes de
  tocar la base. Ver `scripts/medir-analytics.mjs`,
  `scripts/prueba-dashboard-por-periodo.mjs` y `scripts/e2e-dashboard-periodo.mjs`.

- **El Punto de venta no enseña nada hasta que tecleas dos letras, y aun así se bajaba el
  catálogo entero.** 2,398 productos y 1.17 MB en cada apertura para una lista que arranca
  vacía; **1,952 estaban agotados** y solo salían grisados estorbando. Ahora pide
  `?conStock=1` —226 productos, 0.16 MB— y lo agotado se le pregunta a la base al
  buscarlo (`?q=`), que es lo que decidió el dueño: lo agotado tiene que seguir
  encontrándose, porque a veces solo se quiere ver el precio. **Inventario sigue
  pidiéndolos TODOS** y no se le toca: ahí es donde se recapturan en cada vuelta a
  Estados Unidos. Tres trampas, las tres ya cazadas: el stock de un producto con
  variantes **vive en la variante** y el del padre se quedó viejo en 206 —filtrar por
  `products.stock` deja fuera los colores y mete agotados, el mismo error que costó
  $144,105 con el costo—; la búsqueda tiene que mirar **nombre y código de la VARIANTE**,
  porque en el mostrador se escanea el código de un color; y mientras la base contesta se
  dice **"Buscando en el catálogo…", nunca "Sin coincidencias"**, porque quien lee eso
  deja de teclear y el producto sí existía. Ver `scripts/prueba-pos-sin-agotados.mjs` y
  `scripts/e2e-pos-busca-agotados.mjs`.

- **Entregas se bajaba las 3,676 de siempre para enseñar 73.** 2.87 MB, y quien más lo
  paga es el repartidor: esa pantalla se abre en la calle, con datos. Lo que de verdad se
  ve son las 21 de hoy en adelante y las 52 paqueterías pendientes. Ahora pide
  `?desde=`, `?hasta=`, `?instagram=` y `?abiertas=1`; sin parámetros sigue devolviendo
  todo, porque `/agendar` y el detalle de venta —que puede ser de hace meses— lo piden
  así. Medido: **0.46 MB**. Cuatro cosas que se habrían roto en silencio y por las que
  hay prueba:
  **(1)** `?abiertas=1` trae la paquetería pendiente **por vieja que sea**, aparte de la
  consulta por fecha: un recorte a secas se la lleva entera y esa lista es la que no se
  puede vaciar sola.
  **(2)** El piso son **60 días, no 14**. La gráfica necesita 14, pero la caja suma los
  domicilios cobrados en efectivo después del último corte y eso se mide con
  `delivered_at`, no con `date`: un corte atrasado le quitaría pesos al esperado sin que
  nadie lo note.
  **(3)** Los filtros de fecha y de @ **viajan a la base y vuelven a consultar**. Si solo
  recortaran la memoria, buscar a una clienta de mayo contestaría "nada" — y un filtro que
  no encuentra se ve idéntico a uno que encuentra bien.
  **(4)** El historial de una clienta se le **pide a la base**, no se filtra de la
  memoria: su primera entrega puede ser de mayo y saldría cortado a 60 días pareciendo
  completo.
  Y al juntar dos consultas hay que **volver a ordenar**: las paqueterías quedan pegadas
  al final y quien recibe la lista da por hecho que viene de la más nueva a la más vieja.
  Ver `scripts/prueba-entregas-por-periodo.mjs` y `scripts/e2e-entregas-filtros.mjs`.

- **Un expediente que te saca de él no es un expediente.** El de la clienta era una
  ventana encima de la lista y enseñaba sus compras sueltas, sin una sola suma. Para
  contestar "¿cuánto debo?" había que abrir una por una y sumar de cabeza, y cada compra
  te mandaba a `/panel/ventas/[id]`: al regresar caías en la LISTA de clientas, no en la
  clienta, y había que volver a buscarla. *"Tienes que volver a agregarlo"*, en palabras
  del dueño. Ahora vive en `/panel/clientes/[id]` con dirección propia, así que
  `router.back()` del detalle de venta regresa solo y el botón de atrás del celular
  —que es desde donde se trabaja— por fin sirve. El enlace viejo `?openId=` redirige en
  vez de romperse: anda guardado en otras pantallas y en el historial del navegador.
  **El historial se ordena por lo que necesita atención, no por fecha:** primero lo que
  debe, luego lo pagado que falta entregar, y hasta abajo lo cerrado. Con 40 compras
  —la clienta que más tiene— ordenar por fecha deja los $100 que debe enterrados.

- **La cuenta de lo que debe una clienta vive en `lib/deuda.js`.** Estaba copiada en
  cuatro lugares y no todas iguales: Clientes no la acotaba a cero, así que una venta
  pagada de más enseñaba una deuda **negativa** que restaba del total y hacía que el
  número de arriba no cuadrara con la suma de abajo. Vive en su propio archivo, sin tocar
  la base, porque lo usa una pantalla del navegador —meterlo junto a `loQueDebe()` en
  `lib/ubicaciones.js` arrastraría la llave de servicio de Supabase al paquete que
  descarga el cliente—. Mismo criterio que `lib/costos.js` y `lib/faltaGuardar.js`.
  **Lo cancelado no es una compra:** contarlo hacía aparecer a una clienta comprando
  $5,000 que nunca compró.

- **Abonar a toda la deuda de un jalón, pero el reparto lo revisa el servidor.** *"Tiene
  3 compras, en una debe 100, en otra 100 y en otra 100. Te tienes que meter a cada una
  en específico"*: `POST /api/panel/abono-global` registra los tres abonos y liquida lo
  que quede cubierto. Si el abono alcanza para todo se reparte solo; si no alcanza lo
  reparte una persona, decisión del dueño. **Lo que manda el navegador NO se toma como
  verdad:** la deuda se vuelve a leer de la base antes de aplicar nada, porque entre que
  se pinta la pantalla y se le da Guardar la clienta pudo haber abonado por otro lado, y
  un cobro de más no se deshace con un botón — **no existe el saldo a favor**. Dos
  candados: ninguna compra recibe más de lo que debe, y **la misma compra no puede venir
  dos veces** en el reparto, porque cada mitad pasaría el primer filtro por separado y
  juntas se pasarían del total. Ver `scripts/prueba-expediente-cliente.mjs` y
  `scripts/e2e-expediente-cliente.mjs`.
