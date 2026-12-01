// =====================================================================
//  Billetera de horas (dentro de Cuenta de horas). Las horas que se cargan a la
//  billetera son horas a favor del empleado, en dos saldos: al 50% y al 100%
//  (no se mezclan). Se usan para lo que haga falta, siempre con el mismo botón:
//    · Cobrarlas en el sueldo: pasan a "Pendientes de liquidar" (Horas extra), con su recargo.
//    · Tiempo libre: un permiso o un día que se toma con esas horas.
//    · Cubrir horas que debe: además baja la deuda de la cuenta de horas.
//    · Otro uso: cualquier otro fin, con su detalle.
//  Se gastan primero las horas más viejas y cada uso queda registrado como
//  novedad "Uso de horas del banco" (así la ficha arma el resumen con saldo).
//  Usar horas lo hace la base en una transacción (usar_billetera) y solo un
//  admin. Borrar un uso devuelve las horas; una carga ya usada no se borra
//  (migración 20261111200000_billetera_segura.sql).
//  Una carga es una novedad de horas extra con banco = true (ver R.calc.bancoHoras).
// =====================================================================
(function (R) {
  const { $, esc, hoy, nombreEmpleado, toast, info } = R.util;
  const app = () => R.app;
  const fmtH = h => R.calc.fmtHoras(h);
  const redondear = n => Math.round(n * 100) / 100;
  let depositos = [];          // todas las cargas visibles
  let empleadoId = null, debeHoras = 0;

  const delEmpleado = id => depositos.filter(n => n.empleado_id === id);
  const paraElegido = () => (document.querySelector('input[name="banco-para"]:checked') || {}).value || "cobrar";

  async function mostrar() {
    $("tabla-banco").innerHTML = R.util.esqueleto.tabla(5, 3);
    try { depositos = (await R.api.novedades.bancoHoras()).filter(n => app().esVisible(n.empleado_id)); }
    catch (e) { depositos = []; $("tabla-banco").innerHTML = ""; $("banco-resumen").textContent = ""; return toast(e.message, "error", 6000); }

    const porEmpleado = new Map();
    depositos.forEach(n => { if (!porEmpleado.has(n.empleado_id)) porEmpleado.set(n.empleado_id, []); porEmpleado.get(n.empleado_id).push(n); });
    const filas = [...porEmpleado.entries()].map(([id, l]) => ({ e: app().empleado(id), id, b: R.calc.bancoHoras(l) }))
      .filter(f => f.b.total > 0.005).sort((a, b) => b.b.total - a.b.total);
    const total = filas.reduce((a, f) => a + f.b.total, 0), t50 = filas.reduce((a, f) => a + f.b.h50, 0), t100 = filas.reduce((a, f) => a + f.b.h100, 0);
    $("banco-resumen").textContent = filas.length ? `${fmtH(total)} en la billetera de ${filas.length} ${filas.length === 1 ? "empleado" : "empleados"} · al 50%: ${fmtH(t50)} · al 100%: ${fmtH(t100)}` : "";
    const conSucursal = !R.estado.filtroSucursal;
    // Usar horas (incluido pasarlas a cobrar) es solo de RRHH (admin); la base también lo frena
    const esAdmin = app().esAdmin();
    if (!esAdmin && filas.length) $("banco-resumen").textContent += " · solo RRHH puede usar estas horas";
    $("tabla-banco").innerHTML = `<thead><tr><th>Empleado</th>${conSucursal ? "<th>Sucursal</th>" : ""}
      <th class="num">Horas al 50%${info("Horas de días comunes. Se llevan aparte de las del 100%.")}</th>
      <th class="num">Horas al 100%${info("Horas de sábados desde las 13, domingos y feriados.")}</th>
      <th class="num">Saldo total</th><th></th></tr></thead>
      <tbody>${filas.map(({ e, id, b }) => `<tr>
        <td class="clic" data-ficha="${id}" style="cursor:pointer">${esc(nombreEmpleado(e))}<small>${esc(e ? e.puesto || "" : "")}</small></td>
        ${conSucursal ? `<td>${esc(app().sucursalNombre(e && e.sucursal_id))}</td>` : ""}
        <td class="num a-favor${b.h50 ? "" : " cero"}">${b.h50 ? esc(fmtH(b.h50)) : "0"}</td>
        <td class="num a-favor${b.h100 ? "" : " cero"}">${b.h100 ? esc(fmtH(b.h100)) : "0"}</td>
        <td class="num"><strong>${esc(fmtH(b.total))}</strong></td>
        <td><div class="acciones-fila">${esAdmin ? `<button type="button" class="btn-sec" data-banco-usar="${id}">Usar horas</button>` : ""}<button type="button" class="link" data-ficha="${id}">Movimientos</button></div></td>
      </tr>`).join("") || `<tr><td colspan="${conSucursal ? 6 : 5}" class="vacio">Nadie tiene horas en la billetera. Usá "Cargar horas a la billetera" para sumar horas a favor.</td></tr>`}</tbody>`;
  }

  // ---------- Usar horas ----------
  function actualizar() {
    const b = R.calc.bancoHoras(delEmpleado(empleadoId));
    const recargo = Number($("banco-recargo").value), disp = recargo === 100 ? b.h100 : b.h50;
    const horas = Number($("banco-horas").value) || 0;
    $("banco-info").innerHTML = `En la billetera: <strong>${esc(fmtH(b.h50))}</strong> al 50% · <strong>${esc(fmtH(b.h100))}</strong> al 100%.` +
      (horas > 0 ? ` Después de usar ${esc(fmtH(horas))} al ${recargo}% quedan <strong>${esc(fmtH(Math.max(0, disp - horas)))}</strong> al ${recargo}%.` : "");
    if (debeHoras > 0.005) $("banco-info").innerHTML += ` <br><strong style="color:var(--alerta)">Debe ${esc(fmtH(debeHoras))} en la cuenta de horas</strong> (días o permisos pedidos): con "Cubrir horas que debe" se descuentan de esa deuda. Con "Tiempo libre" la deuda queda.`;
    $("banco-obs").placeholder = paraElegido() === "otro" ? "Contá para qué se usan (obligatorio)" : "Opcional";
    $("banco-obs-label").textContent = paraElegido() === "otro" ? "Detalle (obligatorio)" : "Detalle";
  }

  function abrir(id) {
    empleadoId = id;
    const e = app().empleado(id), b = R.calc.bancoHoras(delEmpleado(id));
    $("banco-titulo").textContent = `Usar horas de la billetera · ${nombreEmpleado(e)}`;
    $("banco-recargo").value = b.h50 >= b.h100 ? "50" : "100";
    $("banco-horas").value = "";
    document.querySelector('input[name="banco-para"][value="cobrar"]').checked = true;
    $("banco-fecha").value = hoy();
    $("banco-obs").value = "";
    $("banco-error").textContent = "";
    debeHoras = 0;
    actualizar();
    $("dlg-banco").showModal();
    $("banco-horas").focus();
    // Si debe horas (día o permiso pedido), lo lógico es cubrir esa deuda con la billetera
    R.vistaHoras.saldoDe(id).then(c => {
      if (empleadoId !== id || !c || !(c.saldo > 0.005)) return;
      debeHoras = c.saldo;
      document.querySelector('input[name="banco-para"][value="deuda"]').checked = true;
      $("banco-horas").value = Math.round(Math.min(c.saldo, b.h50 >= b.h100 ? b.h50 : b.h100) * 100) / 100 || "";
      actualizar();
    }).catch(() => {});
  }

  async function guardar(ev) {
    ev.preventDefault();
    $("banco-error").textContent = "";
    const recargo = Number($("banco-recargo").value), horas = Number($("banco-horas").value), para = paraElegido(), obs = $("banco-obs").value.trim();
    if (!(horas > 0)) return ($("banco-error").textContent = "Indicá cuántas horas.");
    if (para === "otro" && !obs) return ($("banco-error").textContent = "Contá para qué se usan las horas.");
    const { faltan } = R.calc.repartirBanco(delEmpleado(empleadoId), recargo, horas);
    if (faltan > 0.005) return ($("banco-error").textContent = `Solo hay ${fmtH(horas - faltan)} al ${recargo}% en la billetera.`);
    if (debeHoras > 0.005 && (para === "libre" || para === "otro") && !await R.util.confirmar(`${nombreEmpleado(app().empleado(empleadoId))} debe ${fmtH(debeHoras)} en la cuenta de horas. Si el tiempo libre es por un día o permiso ya cargado como pedido, elegí "Cubrir horas que debe": si no, gasta estas horas y la deuda queda igual.

¿Usarlas como ${para === "libre" ? "tiempo libre" : "otro uso"} igual?`, { titulo: "Debe horas", aceptar: "Usar igual" })) return;
    const fecha = $("banco-fecha").value || hoy();
    $("banco-guardar").disabled = true;
    try {
      // Todo lo hace la base en una sola transacción (usar_billetera): descuenta de las cargas más viejas,
      // registra el uso con las cargas de las que salió y, según el destino, crea la hora extra a cobrar
      // o la devolución de deuda. Si algo falla, no queda nada a medias.
      await R.api.novedades.usarBilletera({ empleado_id: empleadoId, recargo, horas: redondear(horas), destino: para, fecha, observacion: obs });
      toast(para === "cobrar" ? `${fmtH(horas)} al ${recargo}% pasaron a Pendientes de liquidar (Horas extra).`
        : `Se usaron ${fmtH(horas)}${para === "deuda" ? " y se descontaron de lo que debe" : ""}.`);
      $("dlg-banco").close();
      mostrar();
      if (R.vistaFicha.refrescarSiAbierta) R.vistaFicha.refrescarSiAbierta();
    } catch (err) { $("banco-error").textContent = err.message; mostrar(); }
    finally { $("banco-guardar").disabled = false; }
  }

  function iniciar() {
    $("form-banco").addEventListener("submit", guardar);
    $("banco-recargo").addEventListener("change", actualizar);
    $("banco-horas").addEventListener("input", actualizar);
    $("banco-para").addEventListener("change", actualizar);
    $("banco-todas").addEventListener("click", () => {
      const b = R.calc.bancoHoras(delEmpleado(empleadoId));
      $("banco-horas").value = Number($("banco-recargo").value) === 100 ? b.h100 : b.h50;
      actualizar();
    });
    $("caja-banco").addEventListener("click", e => {
      if (e.target.closest("#banco-nuevo")) return R.vistaNovedades.abrirFormulario({ tipo: "horas_extra", interno: true });
      const u = e.target.closest("[data-banco-usar]"), f = e.target.closest("[data-ficha]");
      if (u) abrir(Number(u.dataset.bancoUsar));
      else if (f) R.vistaFicha.abrir(Number(f.dataset.ficha));
    });
  }

  R.banco = { iniciar, mostrar };
})(window.RRHH);
