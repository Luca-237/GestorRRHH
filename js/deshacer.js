// =====================================================================
//  Deshacer (botón "Deshacer" arriba y Ctrl+Z). Cada cambio que se hace
//  desde esta pestaña queda anotado con su forma de revertirlo:
//    · cargar una novedad -> se borra
//    · editar una novedad, un empleado o un evento -> vuelve a como estaba
//    · borrar una novedad o un evento -> se vuelve a cargar
//    · liquidar, compensar, agregar a la cuenta, usar horas de la billetera,
//      ocultar del calendario, feriados y períodos sin vacaciones
//  Lo que se hizo junto (por ejemplo varios días de horas en un solo
//  guardado) se deshace junto. Se guardan las últimas 30 acciones, solo
//  mientras la pestaña está abierta. Deshacer pasa por la base igual que
//  cualquier cambio, así que respeta sus reglas (por ejemplo, una carga de
//  la billetera ya usada no se puede borrar).
// =====================================================================
(function (R) {
  const MAX = 30, JUNTAS_MS = 1500;
  const pila = [];
  let deshaciendo = false, envuelto = false;

  const empleadoTxt = id => { const e = R.estado && R.estado.empleados.find(x => x.id === id); return e ? ` de ${e.apellido}${e.nombre ? " " + e.nombre.split(" ")[0] : ""}` : ""; };
  const tipoTxt = clave => { const t = R.app && R.app.tipo(clave); return t ? t.nombre : clave; };
  // Para volver a cargar una novedad borrada: sus datos sin lo que pone la base
  const sinLoDeLaBase = n => { const d = { ...n }; ["id", "creado_en", "generada_por", "obra_social_anterior", "banco_usado", "billetera_tomas"].forEach(k => delete d[k]); return d; };
  const soloCampos = (previo, d) => Object.fromEntries(Object.keys(d).filter(k => k in previo).map(k => [k, previo[k]]));

  function anotar(texto, revertir) {
    if (deshaciendo) return;
    const ahora = Date.now(), ultima = pila[pila.length - 1];
    if (ultima && ahora - ultima.cuando < JUNTAS_MS) {
      ultima.pasos.push(revertir); ultima.cuando = ahora;
      ultima.cantidad++; ultima.texto = `${ultima.cantidad} cambios (${ultima.primero})`;
    } else {
      pila.push({ texto, primero: texto, pasos: [revertir], cuando: ahora, cantidad: 1 });
      if (pila.length > MAX) pila.shift();
    }
    pintar();
  }

  // Envuelve un método de la API: hace lo de siempre y anota cómo deshacerlo
  function envolver(obj, metodo, antes, despues) {
    if (!obj || typeof obj[metodo] !== "function") return;
    const original = obj[metodo].bind(obj);
    obj[metodo] = async (...args) => {
      if (deshaciendo) return original(...args);
      const previo = antes ? await antes(...args).catch(() => undefined) : undefined;
      const resultado = await original(...args);
      try { const a = despues(resultado, previo, ...args); if (a) anotar(a.texto, a.revertir); } catch (e) { /* sin deshacer para esta acción */ }
      return resultado;
    };
  }

  function preparar() {
    if (envuelto) return;
    envuelto = true;
    const api = R.api, N = api.novedades;
    // ---- Novedades ----
    envolver(N, "crear", null, n => n && n.id ? { texto: `carga de ${tipoTxt(n.tipo)}${empleadoTxt(n.empleado_id)}`, revertir: () => N.eliminar(n.id) } : null);
    envolver(N, "actualizar", id => N.obtener(id), (r, previo, id, d) => previo ? { texto: `cambio en ${tipoTxt(previo.tipo)}${empleadoTxt(previo.empleado_id)}`, revertir: () => N.actualizar(id, soloCampos(previo, d)) } : null);
    envolver(N, "eliminar", id => N.obtener(id), (r, previo) => previo ? {
      texto: `borrado de ${tipoTxt(previo.tipo)}${empleadoTxt(previo.empleado_id)}`,
      revertir: () => previo.tipo === "banco_uso"
        ? Promise.reject(new Error("Un uso de la billetera borrado no se vuelve a cargar solo: usá de nuevo las horas desde Cuenta de horas."))
        : N.crear(sinLoDeLaBase(previo)),
    } : null);
    envolver(N, "usarBilletera", null, (usoId, previo, d) => usoId ? { texto: `uso de ${d.horas} h de la billetera${empleadoTxt(d.empleado_id)}`, revertir: () => N.eliminar(usoId) } : null);
    envolver(N, "ocultarEnCalendario", null, (r, previo, id, oculto) => ({ texto: oculto ? "ocultar del calendario" : "mostrar en el calendario", revertir: () => N.ocultarEnCalendario(id, !oculto) }));
    envolver(N, "compensar", null, (r, previo, ids, valor) => ({ texto: `${valor ? "marcar" : "desmarcar"} ${ids.length} como compensadas`, revertir: () => N.compensar(ids, !valor) }));
    envolver(N, "aBilletera", null, (r, previo, ids) => ({ texto: `agregar ${ids.length} a la billetera`, revertir: () => Promise.all(ids.map(id => N.actualizar(id, { banco: false }))) }));
    envolver(N, "liquidar", ids => Promise.all(ids.map(id => N.obtener(id))), (r, previos, ids, fecha) => ({
      texto: `marcar ${ids.length} como ${fecha ? "liquidadas" : "sin liquidar"}`,
      revertir: () => Promise.all((previos || []).filter(Boolean).map(p => N.actualizar(p.id, { liquidado_en: p.liquidado_en }))),
    }));
    // ---- Empleados (editar) ----
    envolver(api.empleados, "actualizar", async id => R.estado.empleados.find(e => e.id === id), (r, previo, id, d) => previo ? { texto: `cambio en la ficha${empleadoTxt(id)}`, revertir: () => api.empleados.actualizar(id, soloCampos(previo, d)) } : null);
    // ---- Eventos del calendario ----
    const Ev = api.eventos;
    if (Ev && Ev.obtener) {
      envolver(Ev, "crear", null, e => e && e.id ? { texto: `evento "${e.titulo}"`, revertir: () => Ev.eliminar(e.id) } : null);
      envolver(Ev, "actualizar", id => Ev.obtener(id), (r, previo, id, d) => previo ? { texto: `cambio en el evento "${previo.titulo}"`, revertir: () => Ev.actualizar(id, soloCampos(previo, d)) } : null);
      envolver(Ev, "eliminar", id => Ev.obtener(id), (r, previo) => previo ? { texto: `borrado del evento "${previo.titulo}"`, revertir: () => { const d = { ...previo }; delete d.id; delete d.creado_en; return Ev.crear(d); } } : null);
    }
    // ---- Feriados y períodos sin vacaciones ----
    const F = api.feriados;
    const feriadoPrevio = async fecha => (R.estado.feriados || []).find(f => f.fecha === fecha);
    envolver(F, "guardar", feriadoPrevio, (r, previo, fecha) => ({ texto: `feriado del ${R.util.fmtFecha(fecha)}`, revertir: () => previo ? F.guardar(fecha, previo.descripcion) : F.eliminar(fecha) }));
    envolver(F, "crear", null, (r, previo, fecha) => ({ texto: `feriado del ${R.util.fmtFecha(fecha)}`, revertir: () => F.eliminar(fecha) }));
    envolver(F, "eliminar", feriadoPrevio, (r, previo, fecha) => previo ? { texto: `quitar el feriado del ${R.util.fmtFecha(fecha)}`, revertir: () => F.guardar(fecha, previo.descripcion) } : null);
    const P = api.periodos;
    envolver(P, "crear", null, p => p && p.id ? { texto: "período sin vacaciones", revertir: () => P.eliminar(p.id) } : null);
    envolver(P, "eliminar", async id => (R.estado.periodos || []).find(p => p.id === id), (r, previo) => previo ? { texto: "quitar un período sin vacaciones", revertir: () => { const d = { ...previo }; delete d.id; delete d.creado_en; return P.crear(d); } } : null);
  }

  async function deshacer() {
    const accion = pila[pila.length - 1];
    if (!accion || deshaciendo) return;
    deshaciendo = true; pintar();
    try {
      // Se revierte en orden inverso (lo último primero)
      for (const paso of [...accion.pasos].reverse()) await paso();
      pila.pop();
      R.util.toast(`Deshecho: ${accion.texto}.`);
    } catch (e) {
      pila.pop();   // no se reintenta lo que la base no deja deshacer
      R.util.toast(`No se pudo deshacer "${accion.texto}": ${e.message}`, "error", 8000);
    } finally {
      deshaciendo = false;
      try {
        // Los catálogos que se guardan en memoria se vuelven a leer
        const [feriados, periodos, empleados] = await Promise.all([R.api.feriados.listar(), R.api.periodos.listar(), R.api.empleados.listar()]);
        Object.assign(R.estado, { feriados, periodos, empleados });
      } catch (e) { /* se ve al refrescar */ }
      R.app.refrescar();
      if (R.vistaFicha && R.vistaFicha.refrescarSiAbierta) R.vistaFicha.refrescarSiAbierta();
      pintar();
    }
  }

  function pintar() {
    const b = document.getElementById("btn-deshacer");
    if (!b) return;
    const u = pila[pila.length - 1];
    b.disabled = !u || deshaciendo;
    b.title = u ? `Deshacer: ${u.texto} (Ctrl+Z)` : "No hay nada para deshacer";
    b.setAttribute("aria-label", b.title);
  }

  function iniciar() {
    preparar();
    const b = document.getElementById("btn-deshacer");
    if (b) b.addEventListener("click", deshacer);
    document.addEventListener("keydown", e => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
      const t = e.target;
      // Mientras se escribe en un campo, Ctrl+Z deshace lo escrito (lo normal del navegador)
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector("dialog[open]")) return;
      if (!R.estado || !R.estado.perfil) return;
      e.preventDefault();
      deshacer();
    });
    pintar();
  }

  const limpiar = () => { pila.length = 0; pintar(); };
  R.deshacer = { iniciar, deshacer, limpiar };
})(window.RRHH);
