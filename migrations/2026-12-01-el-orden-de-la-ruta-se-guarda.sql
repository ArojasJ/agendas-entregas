-- El orden de la ruta se guarda; no se queda en el celular del repartidor.
--
-- Cuando el repartidor optimizaba su ruta, el orden se escribía así:
--
--     localStorage.setItem("rutaOrder", JSON.stringify(newOrder));
--
-- localStorage es la memoria de ESE teléfono. Nunca salía de ahí. Y la pantalla de
-- "Ruta en vivo" del panel numeraba las paradas con el orden en que la base las
-- devuelve —por fecha de agendado—, que no tiene nada que ver.
--
-- Así que el dueño veía la parada 1 en Gómez Palacio mientras el repartidor llevaba
-- esa misma como la 7. No era que se desincronizaran: la pantalla del panel nunca
-- tuvo manera de saber el orden. Y si el repartidor movía una parada a mano con las
-- flechas, menos todavía.
--
-- `orden_ruta` es la posición de esa parada en la ruta del día: 1, 2, 3… NULL quiere
-- decir que esa entrega todavía no entra en ninguna ruta ordenada, que es como quedan
-- todas las que ya existen. Nadie tiene que rellenar el pasado: la ruta de cada día se
-- numera sola la primera vez que alguien la optimiza o mueve una parada.
--
-- No es único a propósito. Dos entregas de días distintos pueden ser las dos la
-- parada 3, y el número solo significa algo junto con `date`.

alter table bookings
  add column if not exists orden_ruta integer;

comment on column bookings.orden_ruta is
  'Posición de esta parada en la ruta de su día (1 = primera). NULL = no está en una ruta ordenada. La escribe la pantalla de ruta del repartidor al optimizar o al mover una parada; la lee Ruta en vivo para numerar igual que él.';

-- Las consultas siempre preguntan por un día y ordenan por esto.
create index if not exists idx_bookings_ruta_del_dia
  on bookings (date, orden_ruta)
  where orden_ruta is not null;
