import React, { useEffect, useMemo, useState } from "react";

const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];
const CAT_INGRESO = ["Sueldo", "Negocio", "Ventas", "Otros"];
const CAT_EGRESO = ["Servicios", "Gastos", "Ahorro", "Deudas"];
const STORAGE_KEY = "mis-finanzas-registros";

const hoy = new Date();
const mesActualDefault = MESES[hoy.getMonth()];

function fmt(n) {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(n || 0);
}

export default function App() {
  const [registros, setRegistros] = useState([]);
  const [mesSel, setMesSel] = useState(mesActualDefault);
  const [loaded, setLoaded] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [tipo, setTipo] = useState("Ingreso");
  const [categoria, setCategoria] = useState(CAT_INGRESO[0]);
  const [concepto, setConcepto] = useState("");
  const [monto, setMonto] = useState("");
  const [presupuesto, setPresupuesto] = useState("");
  const [fecha, setFecha] = useState(hoy.toISOString().slice(0, 10));
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const guardados = localStorage.getItem(STORAGE_KEY);
      if (guardados) setRegistros(JSON.parse(guardados));
    } catch (e) {
      console.error("No se pudieron cargar los datos guardados", e);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(registros));
  }, [registros, loaded]);

  const registrosMes = useMemo(
    () => registros.filter((r) => r.mes === mesSel),
    [registros, mesSel]
  );

  const ingresos = registrosMes.filter((r) => r.tipo === "Ingreso");
  const egresos = registrosMes.filter((r) => r.tipo === "Egreso");
  const totalIngresos = ingresos.reduce((s, r) => s + Number(r.monto), 0);
  const totalEgresos = egresos.reduce((s, r) => s + Number(r.monto), 0);
  const saldo = totalIngresos - totalEgresos;

  const resumenPorCategoria = (lista, cats) =>
    cats
      .map((c) => ({
        categoria: c,
        real: lista.filter((r) => r.categoria === c).reduce((s, r) => s + Number(r.monto), 0),
        presupuesto: lista.filter((r) => r.categoria === c).reduce((s, r) => s + Number(r.presupuesto || 0), 0),
      }))
      .filter((c) => c.real > 0 || c.presupuesto > 0);

  const resumenIngresos = resumenPorCategoria(ingresos, CAT_INGRESO);
  const resumenEgresos = resumenPorCategoria(egresos, CAT_EGRESO);

  function abrirForm(tipoInicial) {
    setTipo(tipoInicial);
    setCategoria(tipoInicial === "Ingreso" ? CAT_INGRESO[0] : CAT_EGRESO[0]);
    setConcepto("");
    setMonto("");
    setPresupuesto("");
    setFecha(new Date().toISOString().slice(0, 10));
    setError("");
    setShowForm(true);
  }

  function guardar() {
    if (!concepto.trim()) return setError("Escribe un concepto.");
    if (!monto || Number.isNaN(Number(monto)) || Number(monto) <= 0) {
      return setError("Escribe un monto válido.");
    }

    const mesDeFecha = MESES[new Date(`${fecha}T12:00:00`).getMonth()] || mesSel;
    const nuevo = {
      id: Date.now(),
      fecha,
      mes: mesDeFecha,
      tipo,
      categoria,
      concepto: concepto.trim(),
      presupuesto: presupuesto ? Number(presupuesto) : 0,
      monto: Number(monto),
    };

    setRegistros((prev) => [nuevo, ...prev]);
    setMesSel(mesDeFecha);
    setShowForm(false);
  }

  function eliminar(id) {
    if (window.confirm("¿Eliminar este movimiento?")) {
      setRegistros((prev) => prev.filter((r) => r.id !== id));
    }
  }

  const registrosOrdenados = [...registrosMes].sort((a, b) =>
    a.fecha < b.fecha ? 1 : -1
  );

  return (
    <>
      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#fafafa; color:#262626; }
        button, input, select { font: inherit; }
        button { cursor:pointer; }
        .app { min-height:100vh; padding-bottom:80px; background:#fafafa; }
        .header { background:#171717; color:white; padding:24px 20px 32px; border-radius:0 0 28px 28px; }
        .headerTop { display:flex; align-items:center; justify-content:space-between; margin-bottom:16px; }
        .title { margin:0; font-size:18px; font-weight:700; display:flex; gap:8px; align-items:center; }
        .month { background:#262626; color:white; border:1px solid #404040; border-radius:9px; padding:7px 9px; text-transform:capitalize; }
        .muted { color:#a3a3a3; font-size:12px; margin:0 0 4px; }
        .balance { margin:0; font-size:34px; font-weight:800; }
        .positive { color:#34d399; } .negative { color:#f87171; }
        .totals { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:20px; }
        .totalCard { background:#262626; border-radius:14px; padding:13px; }
        .totalLabel { font-size:12px; margin-bottom:5px; }
        .incomeText { color:#34d399; } .expenseText { color:#f87171; }
        .totalValue { font-size:14px; font-weight:700; }
        .content { max-width:720px; margin:0 auto; padding:0 20px; }
        .actions { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:-16px; }
        .btn { border:0; color:white; border-radius:13px; padding:13px 10px; font-weight:700; box-shadow:0 5px 14px rgba(0,0,0,.12); }
        .btnIncome { background:#059669; } .btnExpense { background:#dc2626; }
        .section { margin-top:24px; }
        .sectionTitle { font-size:14px; font-weight:700; color:#404040; margin:0 0 10px; }
        .card { background:white; border:1px solid #f0f0f0; border-radius:14px; padding:13px; margin-bottom:9px; }
        .row { display:flex; align-items:center; justify-content:space-between; gap:12px; }
        .category { font-size:14px; font-weight:700; }
        .amountSmall { font-size:14px; color:#525252; white-space:nowrap; }
        .progress { width:100%; height:6px; background:#f5f5f5; border-radius:999px; overflow:hidden; margin-top:8px; }
        .progressFill { height:100%; border-radius:999px; }
        .green { background:#10b981; } .amber { background:#fbbf24; } .red { background:#ef4444; }
        .empty { color:#a3a3a3; text-align:center; padding:30px 0; font-size:14px; }
        .movementInfo { min-width:0; }
        .concept { margin:0; font-size:14px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .meta { margin:3px 0 0; font-size:12px; color:#a3a3a3; }
        .movementRight { display:flex; align-items:center; gap:10px; white-space:nowrap; }
        .movementAmount { font-size:14px; font-weight:800; }
        .delete { border:0; background:transparent; color:#a3a3a3; font-size:18px; padding:3px 6px; }
        .overlay { position:fixed; inset:0; background:rgba(0,0,0,.45); display:flex; align-items:flex-end; justify-content:center; z-index:50; }
        .modal { width:100%; max-width:520px; background:white; border-radius:26px 26px 0 0; padding:20px 20px 30px; max-height:92vh; overflow:auto; }
        .modalHeader { display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; }
        .modalTitle { margin:0; font-size:17px; }
        .close { border:0; background:transparent; color:#737373; font-size:24px; }
        .toggle { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:16px; }
        .toggleBtn { border:0; border-radius:10px; padding:10px; font-weight:700; background:#f5f5f5; color:#737373; }
        .toggleIncomeActive { background:#059669; color:white; }
        .toggleExpenseActive { background:#dc2626; color:white; }
        label { display:block; font-size:12px; color:#737373; margin:0 0 5px; }
        input, select.formControl { width:100%; border:1px solid #e5e5e5; border-radius:10px; padding:10px; margin-bottom:13px; background:white; color:#262626; }
        .twoCols { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
        .error { color:#dc2626; font-size:12px; margin:0 0 12px; }
        .save { width:100%; border:0; background:#171717; color:white; border-radius:10px; padding:13px; font-weight:700; }
        @media (min-width: 760px) { .header { padding-left:calc((100% - 680px)/2); padding-right:calc((100% - 680px)/2); } }
      `}</style>

      <div className="app">
        <div className="header">
          <div className="headerTop">
            <h1 className="title">💼 Mis finanzas</h1>
            <select className="month" value={mesSel} onChange={(e) => setMesSel(e.target.value)}>
              {MESES.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <p className="muted">Saldo del mes</p>
          <p className={`balance ${saldo >= 0 ? "positive" : "negative"}`}>{fmt(saldo)}</p>

          <div className="totals">
            <div className="totalCard">
              <div className="totalLabel incomeText">↗ Ingresos</div>
              <div className="totalValue">{fmt(totalIngresos)}</div>
            </div>
            <div className="totalCard">
              <div className="totalLabel expenseText">↘ Egresos</div>
              <div className="totalValue">{fmt(totalEgresos)}</div>
            </div>
          </div>
        </div>

        <div className="content">
          <div className="actions">
            <button className="btn btnIncome" onClick={() => abrirForm("Ingreso")}>＋ Ingreso</button>
            <button className="btn btnExpense" onClick={() => abrirForm("Egreso")}>＋ Egreso</button>
          </div>

          {(resumenIngresos.length > 0 || resumenEgresos.length > 0) && (
            <section className="section">
              <h2 className="sectionTitle">Por categoría</h2>
              {[...resumenIngresos.map((r) => ({ ...r, tipo: "Ingreso" })), ...resumenEgresos.map((r) => ({ ...r, tipo: "Egreso" }))].map((r) => {
                const pct = r.presupuesto > 0 ? Math.min(100, (r.real / r.presupuesto) * 100) : null;
                const progressClass = r.tipo === "Egreso" && pct >= 100 ? "red" : r.tipo === "Egreso" ? "amber" : "green";
                return (
                  <div className="card" key={r.tipo + r.categoria}>
                    <div className="row">
                      <span className="category">{r.categoria}</span>
                      <span className="amountSmall">{fmt(r.real)}{r.presupuesto > 0 ? ` / ${fmt(r.presupuesto)}` : ""}</span>
                    </div>
                    {pct !== null && <div className="progress"><div className={`progressFill ${progressClass}`} style={{ width: `${pct}%` }} /></div>}
                  </div>
                );
              })}
            </section>
          )}

          <section className="section">
            <h2 className="sectionTitle">Movimientos</h2>
            {registrosOrdenados.length === 0 ? (
              <div className="empty">Aún no hay movimientos este mes.</div>
            ) : registrosOrdenados.map((r) => (
              <div className="card row" key={r.id}>
                <div className="movementInfo">
                  <p className="concept">{r.concepto}</p>
                  <p className="meta">{r.categoria} · {r.fecha}</p>
                </div>
                <div className="movementRight">
                  <span className={`movementAmount ${r.tipo === "Ingreso" ? "incomeText" : "expenseText"}`}>
                    {r.tipo === "Ingreso" ? "+" : "-"}{fmt(r.monto)}
                  </span>
                  <button className="delete" onClick={() => eliminar(r.id)} title="Eliminar">🗑</button>
                </div>
              </div>
            ))}
          </section>
        </div>

        {showForm && (
          <div className="overlay" onClick={() => setShowForm(false)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <div className="modalHeader">
                <h3 className="modalTitle">Nuevo {tipo.toLowerCase()}</h3>
                <button className="close" onClick={() => setShowForm(false)}>×</button>
              </div>

              <div className="toggle">
                {["Ingreso", "Egreso"].map((t) => (
                  <button
                    key={t}
                    className={`toggleBtn ${tipo === t ? (t === "Ingreso" ? "toggleIncomeActive" : "toggleExpenseActive") : ""}`}
                    onClick={() => {
                      setTipo(t);
                      setCategoria(t === "Ingreso" ? CAT_INGRESO[0] : CAT_EGRESO[0]);
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <label>Categoría</label>
              <select className="formControl" value={categoria} onChange={(e) => setCategoria(e.target.value)}>
                {(tipo === "Ingreso" ? CAT_INGRESO : CAT_EGRESO).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>

              <label>Concepto</label>
              <input value={concepto} onChange={(e) => setConcepto(e.target.value)} placeholder="Ej. Sueldo mensual" />

              <div className="twoCols">
                <div>
                  <label>Monto</label>
                  <input value={monto} onChange={(e) => setMonto(e.target.value)} type="number" min="0" step="0.01" placeholder="0" />
                </div>
                <div>
                  <label>Presupuesto</label>
                  <input value={presupuesto} onChange={(e) => setPresupuesto(e.target.value)} type="number" min="0" step="0.01" placeholder="0" />
                </div>
              </div>

              <label>Fecha</label>
              <input value={fecha} onChange={(e) => setFecha(e.target.value)} type="date" />

              {error && <p className="error">{error}</p>}
              <button className="save" onClick={guardar}>Guardar</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
