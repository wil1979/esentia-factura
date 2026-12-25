// ==========================================
// EWE ESENTIA - FACTURA.JS
// Versión: 2026-11-V3 (LIMPIO Y CORREGIDO)
// ==========================================

const firebaseConfig = {
    apiKey: "AIzaSyDuMNZrLgxBs6CbuPp8j0iyynejt6WCpnQ",
    authDomain: "esentiacreditos-8345f.firebaseapp.com",
    projectId: "esentiacreditos-8345f",
    storageBucket: "esentiacreditos-8345f.firebasestorage.app",
    messagingSenderId: "888658236080",
    appId: "1:888658236080:web:506e5e2085b5a452dba175"
};
firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

const ProductManager = {
    URLS: {
        ESENCIAS: "https://wil1979.github.io/esentia-factura/data/productos_esentia.json",
        LIMPIEZA: "https://wil1979.github.io/esentia-factura/data/productos_limpieza_completo.json",
        VELAS: "https://wil1979.github.io/esentia-factura/data/catalogo-velas.json"
    }
};

let allProducts = [];
let allClients = [];
let allPersonalClients = [];
let allStock = new Map();
let currentClient = null;
let cart = [];
let currentInvoiceNumber = generateInvoiceNumber();
let html5QrcodeScanner = null;
let currentSubtotal = 0, currentIva = 0, currentTotal = 0;
let transportCost = 0;
let currentPaymentInvoice = null;
let selectedPaymentMethod = null;
let currentInventoryFilter = 'all';
let currentDetailInvoice = null;
let stockMovements = [];
let allReceivables = [];
let currentReceivableFilter = 'all';
let showOutOfStockProducts = false;
let currentMovementFilter = 'all';
let requiresShipping = false;
let shippingDiscount = 0;
let purchaseOrders = [];
let currentPO = null;
let poLines = [];
let currentEditingInvoice = null;
let savedInvoiceForPreview = null;
let editingCartIndex = -1;
let inventoryExistenceReportRows = [];
let soldProductsReportRows = [];
const LOW_STOCK_THRESHOLD = 5;
const PUBLIC_INVOICE_PAGE_URL = 'https://wil1979.github.io/esentia-factura/ver-factura.html';
const PERSONAL_JSON_URL = 'https://wil1979.github.io/esentia-factura/data/personal.json';

// Carga bajo demanda: evita descargar librerías pesadas que solo se usan al escanear o exportar.
const externalScriptPromises = new Map();
function loadExternalScript(url, globalName) {
    if (globalName && typeof window[globalName] !== 'undefined') return Promise.resolve(window[globalName]);
    if (externalScriptPromises.has(url)) return externalScriptPromises.get(url);
    const promise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.async = true;
        script.onload = () => resolve(globalName ? window[globalName] : true);
        script.onerror = () => reject(new Error(`No se pudo cargar ${url}`));
        document.head.appendChild(script);
    });
    externalScriptPromises.set(url, promise);
    return promise;
}

document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('currentDate').textContent = new Date().toLocaleDateString('es-CR');
    document.getElementById('invoiceNumber').textContent = currentInvoiceNumber;
    const overlay = document.getElementById('loadingOverlay');
    const hideLoading = () => {
        if (!overlay) return;
        overlay.style.opacity = '0';
        setTimeout(() => { overlay.style.display = 'none'; }, 300);
    };
    const withTimeout = (promise, ms, name) =>
        Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`${name}: tiempo de espera agotado`)), ms))
        ]);
    try {
        initLocationSelects();
        initShippingControls();
        initUberFloatingButton();
        initMobileCartExperience();
        initPurchaseModule();
        const results = await Promise.allSettled([
            withTimeout(loadClients(), 15000, 'Clientes'),
            withTimeout(loadStock(), 15000, 'Stock'),
            withTimeout(loadProducts(), 20000, 'Productos')
        ]);
        results.forEach((result, index) => {
            if (result.status === 'rejected') console.error(`Error en carga ${index + 1}:`, result.reason);
        });
        checkLowStockAlerts();
    } catch (error) {
        console.error('Error al iniciar la página:', error);
    } finally {
        hideLoading();
    }
});

// ==========================================
// UTILIDADES
// ==========================================
function normalizeString(str) {
    return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/\s+/g, '');
}

function buildProductDescription(nombre, nombreOriginal) {
    const displayName = String(nombre || nombreOriginal || 'Producto').trim();
    const originalName = String(nombreOriginal || '').trim();
    if (!originalName || normalizeString(displayName) === normalizeString(originalName)) return displayName;
    return `${displayName} (${originalName})`;
}

function getItemDescription(item) {
    if (!item) return 'Producto';
    return item.descripcion || buildProductDescription(item.nombre, item.nombreOriginal);
}

function getPOLineDescription(line) {
    if (!line) return 'Producto';
    const product = allProducts.find(p => String(p.id) === String(line.productId));
    if (product) return buildProductDescription(product.nombre, product.nombreOriginal);
    return line.descripcion || buildProductDescription(line.nombre, line.nombreOriginal);
}

// ✅ CORREGIDO: sin doble coma en colones
function formatMoney(amount) {
    const value = Number(amount) || 0;
    const fixed = value.toFixed(2);
    const [integer, decimal] = fixed.split('.');
    const formatted = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${formatted}.${decimal}`;
}

function generateInvoiceNumber() {
    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const year = now.getFullYear();
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    return `${day}${month}${year}${hours}${minutes}`;
}

function normalizePhone(phone) {
    let digits = String(phone || '').replace(/\D/g, '');
    if (digits.length === 8) digits = '506' + digits;
    return digits;
}

// ==========================================
// CALENDARIO DE PAGOS (CADA 14 DÍAS DESDE 25 NOV)
// Y CÁLCULO DE INTERESES POR MORA
// ==========================================
const PAYMENT_SCHEDULE_CONFIG = {
    anchorMonth: 10, // Noviembre (0-indexed: 10 = noviembre)
    anchorDay: 25,   // Día 25
    anchorYear: 2026,
    intervalDays: 14,
    maxGraceDaysAfterDueDate: 1 // 1 día después de la fecha indicada como máximo
};

const MORA_POLICY = {
    version: 'EWE-MORA-2026-11-V2',
    graceBusinessDays: 15,
    firstPercent: 1.5,
    secondPercent: 2,
    maxPercent: 3.5,
    businessDaysFirstCharge: 16,
    businessDaysSecondCharge: 31
};

const MORA_HOLIDAYS = new Set([
    // '2026-12-25', '2027-01-01'  ← feriados CR si deseas excluirlos
]);

function getMoraDate(value) {
    if (!value) return new Date();
    if (value?.toDate) return value.toDate();
    const d = new Date(value);
    return isNaN(d.getTime()) ? new Date() : d;
}

function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
}

function addCalendarDays(date, days) {
    const d = startOfDay(date);
    d.setDate(d.getDate() + days);
    return d;
}

function toDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function isMoraBusinessDay(date) {
    const day = date.getDay();
    if (day === 0 || day === 6) return false;
    return !MORA_HOLIDAYS.has(toDateKey(date));
}

function addMoraBusinessDays(startDate, days) {
    const date = startOfDay(startDate);
    let added = 0;
    while (added < days) {
        date.setDate(date.getDate() + 1);
        if (isMoraBusinessDay(date)) added++;
    }
    return date;
}

function getMoraBusinessDaysElapsed(startDate, endDate = new Date()) {
    const start = startOfDay(startDate);
    const end = startOfDay(endDate);
    if (end <= start) return 0;
    let count = 0;
    const current = new Date(start);
    while (current < end) {
        current.setDate(current.getDate() + 1);
        if (isMoraBusinessDay(current)) count++;
    }
    return count;
}

/**
 * Calcula la fecha de pago más cercana a partir de la fecha de compra (referenceDate)
 * según el calendario que inicia el 25 de noviembre y avanza cada 14 días.
 * La fecha máxima de pago es 1 día después de la fecha indicada.
 */
function getNextScheduledPayment(referenceDate = new Date()) {
    const refDay = startOfDay(referenceDate);
    const interval = PAYMENT_SCHEDULE_CONFIG.intervalDays;

    // Si la compra ocurre antes del 25 de noviembre del año de referencia,
    // usamos el ciclo del año anterior para mantener la continuidad cada 14 días.
    let anchorYear = refDay.getFullYear();
    let anchor = startOfDay(new Date(anchorYear, PAYMENT_SCHEDULE_CONFIG.anchorMonth, PAYMENT_SCHEDULE_CONFIG.anchorDay));
    if (refDay < anchor && anchorYear > PAYMENT_SCHEDULE_CONFIG.anchorYear) {
        anchor = startOfDay(new Date(anchorYear - 1, PAYMENT_SCHEDULE_CONFIG.anchorMonth, PAYMENT_SCHEDULE_CONFIG.anchorDay));
    }

    const msPerDay = 1000 * 60 * 60 * 24;
    const diffDays = Math.floor((refDay - anchor) / msPerDay);
    const step = diffDays > 0 ? Math.ceil(diffDays / interval) : 0;

    const fechaProximoPago = addCalendarDays(anchor, step * interval);
    const fechaMaximaPago = addCalendarDays(
        fechaProximoPago,
        PAYMENT_SCHEDULE_CONFIG.maxGraceDaysAfterDueDate
    );

    return {
        fechaReferencia: refDay,
        fechaProximoPago,
        fechaMaximaPago,
        intervaloDias: interval
    };
}

function calculateMoratoryInterest(saldoPendiente, fechaFactura) {
    const saldo = Math.max(0, parseFloat(saldoPendiente) || 0);
    const invoiceDate = getMoraDate(fechaFactura);
    const schedule = getNextScheduledPayment(invoiceDate);
    const today = startOfDay(new Date());

    const businessDaysElapsed = getMoraBusinessDaysElapsed(invoiceDate, today);
    const msPerDay = 1000 * 60 * 60 * 24;
    const diasAtrasoCalendario = Math.max(0, Math.floor((today - schedule.fechaMaximaPago) / msPerDay));
    const diasHabilesAtraso = Math.max(0, getMoraBusinessDaysElapsed(schedule.fechaMaximaPago, today));
    const estaVencida = saldo > 0 && today > schedule.fechaMaximaPago;

    let porcentaje = 0;
    let tramo = 'sin_recargo';

    if (estaVencida) {
        if (businessDaysElapsed >= MORA_POLICY.businessDaysSecondCharge || diasAtrasoCalendario >= 15) {
            porcentaje = MORA_POLICY.maxPercent;
            tramo = 'recargo_acumulado';
        } else {
            porcentaje = MORA_POLICY.firstPercent;
            tramo = 'primer_recargo';
        }
    }

    const monto = +(saldo * (porcentaje / 100)).toFixed(2);
    return {
        saldo,
        fechaFactura: invoiceDate,
        fechaProximoPago: schedule.fechaProximoPago,
        fechaVencimiento: schedule.fechaMaximaPago, // Fecha máxima (+1 día)
        fechaMaximaPago: schedule.fechaMaximaPago,
        estaVencida,
        diasAtrasoCalendario,
        diasHabilesTranscurridos: businessDaysElapsed,
        diasHabilesAtraso,
        porcentaje,
        monto,
        totalConInteres: +(saldo + monto).toFixed(2),
        tramo
    };
}

function getMoratoryLabel(interest) {
    if (!interest || interest.porcentaje === 0) {
        return { text: `Al día (máx. ${interest?.fechaMaximaPago?.toLocaleDateString('es-CR') || '-'})`, class: 'days-normal', icon: '✅' };
    }
    if (interest.tramo === 'primer_recargo') {
        return { text: `Recargo 1.5% (${interest.diasAtrasoCalendario} días de atraso)`, class: 'days-warning', icon: '🟡' };
    }
    return { text: `Recargo 3.5% (${interest.diasAtrasoCalendario} días de atraso)`, class: 'days-urgent', icon: '🟠' };
}

// ==========================================
// CONSENTIMIENTO DE MORA
// ==========================================
let moraConsentResolver = null;
let moraConsentContext = null;

function getMoraPolicyPlainText() {
    return `CONSENTIMIENTO INFORMADO DE CONDICIONES DE PAGO Y CARGOS POR MORA

Los precios indicados en la factura corresponden a condiciones de pago de contado. Para compras a crédito, la fecha de pago se determina según el calendario quincenal (cada 14 días a partir del 25 de noviembre).

El cliente se compromete a cancelar el monto total adeudado a más tardar un (1) día después de la fecha de pago indicada en la factura como plazo máximo.

Si la factura no ha sido cancelada después de esa fecha máxima, EWE Esentia aplicará cargos por mora sobre el saldo pendiente de la siguiente manera:

• Hasta 1 día después de la fecha de pago programada: sin recargo.
• A partir del día siguiente al vencimiento (primer tramo): recargo del 1.5% sobre el saldo pendiente.
• Al superar 15 días de atraso o 30 días hábiles desde la compra: se suma un 2% adicional, para un total acumulado de 3.5%.

Los recargos se calculan únicamente sobre el saldo pendiente y no sobre montos ya abonados.

El cliente declara que ha sido informado claramente sobre estas condiciones, que las comprende y que las acepta para sus compras pendientes de pago.`;
}

async function hasMoraConsentAccepted(clienteId) {
    if (!clienteId || clienteId === 'contado') return false;
    const localClient = allClients.find(c => c.id === clienteId);
    const localConsent = localClient?.consentimientoMora;
    if (localConsent && localConsent.aceptado === true && localConsent.version === MORA_POLICY.version) return true;
    try {
        const snap = await db.collection('consentimientos_mora')
            .where('clienteId', '==', clienteId)
            .where('version', '==', MORA_POLICY.version)
            .where('aceptado', '==', true)
            .limit(1).get();
        return !snap.empty;
    } catch (error) {
        console.error('Error verificando consentimiento:', error);
        return false;
    }
}

function ensureMoraConsentModal() {
    if (document.getElementById('moraConsentModal')) return;
    const modal = document.createElement('div');
    modal.id = 'moraConsentModal';
    modal.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:100000;align-items:center;justify-content:center;padding:16px;';
    modal.innerHTML = `
        <div style="background:#ffffff;width:min(720px,100%);max-height:92vh;overflow:auto;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,0.35);">
            <div style="padding:16px 18px;background:linear-gradient(135deg,#14532d,#b8860b);color:#fff;border-radius:16px 16px 0 0;display:flex;justify-content:space-between;gap:12px;align-items:center;">
                <div>
                    <h3 style="margin:0;font-size:1.05rem;">📋 Consentimiento informado</h3>
                    <div style="font-size:0.8rem;opacity:0.9;">Condiciones de pago y cargos por mora</div>
                </div>
                <button type="button" onclick="cancelMoraConsent()" style="border:none;background:rgba(255,255,255,0.2);color:#fff;border-radius:50%;width:34px;height:34px;cursor:pointer;font-size:20px;">×</button>
            </div>
            <div style="padding:16px 18px;">
                <div id="moraConsentClientInfo" style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;padding:10px;margin-bottom:12px;font-size:0.9rem;"></div>
                <pre id="moraConsentText" style="white-space:pre-wrap;font-family:Arial,sans-serif;font-size:0.88rem;line-height:1.45;background:#fffbeb;border:1px solid #facc15;color:#3f3f46;padding:12px;border-radius:10px;max-height:310px;overflow:auto;"></pre>
                <label style="display:flex;gap:10px;align-items:flex-start;margin:14px 0;font-size:0.9rem;cursor:pointer;">
                    <input type="checkbox" id="moraConsentCheck" style="margin-top:3px;width:18px;height:18px;">
                    <span>Declaro que la información fue explicada claramente y que el cliente acepta las condiciones de pago y cargos por mora indicadas.</span>
                </label>
                <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
                    <button type="button" class="btn" onclick="cancelMoraConsent()">Cancelar</button>
                    <button type="button" class="btn btn-success" onclick="acceptMoraConsent()">✅ Registrar aceptación</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(modal);
}

async function requestMoraConsent(context = {}) {
    const cliente = context.cliente;
    if (!cliente || !cliente.id || cliente.id === 'contado') {
        alert('Seleccione un cliente registrado para aceptar las condiciones de pago.');
        return false;
    }
    const accepted = await hasMoraConsentAccepted(cliente.id);
    if (accepted) return true;

    ensureMoraConsentModal();
    moraConsentContext = {
        cliente,
        facturaId: context.facturaId || null,
        numeroFactura: context.numeroFactura || '',
        total: parseFloat(context.total) || 0,
        saldo: parseFloat(context.saldo) || 0,
        canal: context.canal || 'sistema'
    };
    document.getElementById('moraConsentText').textContent = getMoraPolicyPlainText();
    document.getElementById('moraConsentCheck').checked = false;
    document.getElementById('moraConsentClientInfo').innerHTML = `
        <strong>Cliente:</strong> ${cliente.nombre || 'N/A'}<br>
        <strong>Teléfono:</strong> ${cliente.telefono || 'N/A'}<br>
        <strong>Cédula:</strong> ${cliente.cedula || 'N/A'}<br>
        ${moraConsentContext.numeroFactura ? `<strong>Factura:</strong> ${moraConsentContext.numeroFactura}<br>` : ''}
        ${moraConsentContext.saldo > 0 ? `<strong>Saldo:</strong> ₡${formatMoney(moraConsentContext.saldo)}` : ''}`;
    document.getElementById('moraConsentModal').style.display = 'flex';
    return new Promise(resolve => { moraConsentResolver = resolve; });
}

async function acceptMoraConsent() {
    const check = document.getElementById('moraConsentCheck');
    if (!check?.checked) { alert('Debe confirmar que el cliente acepta las condiciones.'); return; }
    if (!moraConsentContext?.cliente?.id) { alert('No hay cliente seleccionado.'); return; }
    const cliente = moraConsentContext.cliente;
    const consentData = {
        clienteId: cliente.id,
        clienteNombre: cliente.nombre || '',
        clienteTelefono: cliente.telefono || '',
        clienteCedula: cliente.cedula || '',
        facturaId: moraConsentContext.facturaId || null,
        numeroFactura: moraConsentContext.numeroFactura || '',
        totalFactura: moraConsentContext.total || 0,
        saldoPendiente: moraConsentContext.saldo || 0,
        canal: moraConsentContext.canal,
        aceptado: true,
        version: MORA_POLICY.version,
        politica: {
            plazoDiasHabiles: MORA_POLICY.graceBusinessDays,
            primerPorcentaje: MORA_POLICY.firstPercent,
            segundoPorcentaje: MORA_POLICY.secondPercent,
            porcentajeMaximo: MORA_POLICY.maxPercent
        },
        textoAceptado: getMoraPolicyPlainText(),
        fechaLocal: new Date().toISOString(),
        fechaAceptacion: firebase.firestore.FieldValue.serverTimestamp(),
        userAgent: navigator.userAgent || ''
    };
    try {
        await db.collection('consentimientos_mora').add(consentData);
        const resumenConsent = { aceptado: true, version: MORA_POLICY.version, fechaLocal: consentData.fechaLocal, canal: consentData.canal };
        try {
            await db.collection('clientesBD').doc(cliente.id).update({ consentimientoMora: resumenConsent });
        } catch (e) { console.warn('No se pudo actualizar resumen en cliente:', e); }
        const idx = allClients.findIndex(c => c.id === cliente.id);
        if (idx !== -1) allClients[idx].consentimientoMora = resumenConsent;
        document.getElementById('moraConsentModal').style.display = 'none';
        if (moraConsentResolver) moraConsentResolver(true);
        moraConsentResolver = null;
        moraConsentContext = null;
        alert('✅ Consentimiento registrado correctamente.');
    } catch (error) {
        console.error('Error guardando consentimiento:', error);
        alert('Error al guardar el consentimiento: ' + error.message);
    }
}

function cancelMoraConsent() {
    const modal = document.getElementById('moraConsentModal');
    if (modal) modal.style.display = 'none';
    if (moraConsentResolver) moraConsentResolver(false);
    moraConsentResolver = null;
    moraConsentContext = null;
}

// ==========================================
// ENLACES DE CONSENTIMIENTO (página pública)
// ==========================================
const CONSENT_PAGE_URL = 'https://wil1979.github.io/esentia-factura/consentimiento-mora.html';

async function generateConsentToken(clienteId, facturaId = null) {
    if (!clienteId || clienteId === 'contado') { alert('Seleccione un cliente registrado.'); return null; }
    const array = new Uint8Array(24);
    crypto.getRandomValues(array);
    const token = Array.from(array, b => b.toString(16).padStart(2, '0')).join('');
    const tokenData = {
        clienteId,
        facturaId,
        version: MORA_POLICY.version,
        aceptado: false,
        creado: firebase.firestore.FieldValue.serverTimestamp(),
        expira: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        creadoPor: 'sistema_facturacion'
    };
    try {
        await db.collection('consent_tokens').doc(token).set(tokenData);
        return token;
    } catch (error) {
        console.error('Error generando token:', error);
        alert('Error al generar el enlace: ' + error.message);
        return null;
    }
}

function buildConsentUrl(token, clienteId, facturaId = null) {
    let url = `${CONSENT_PAGE_URL}?token=${token}&c=${clienteId}`;
    if (facturaId) url += `&f=${facturaId}`;
    return url;
}

async function sendConsentLinkByWhatsApp(clienteId, facturaId = null) {
    const cliente = allClients.find(c => String(c.id) === String(clienteId)) || currentClient;
    if (!cliente) {
        alert('Cliente no encontrado.');
        return;
    }
    if (!cliente.telefono) {
        alert('El cliente no tiene teléfono registrado.');
        return;
    }
    const token = await generateConsentToken(cliente.id, facturaId);
    if (!token) return;
    const url = buildConsentUrl(token, cliente.id, facturaId);
    const msg = `🌿 *EWE ESENTIA - Politica de Credito*\n\n` +
        `Hola ${cliente.nombre} 👋\n\n` +
        `Para completar su registro en nuestro sistema, le solicitamos amablemente aceptar nuestras *condiciones de pago y cargos por mora*.\n\n` +
        `📋 Por favor abra el siguiente enlace desde su celular:\n` +
        `🔗 ${url}\n\n` +
        `⏰ Este enlace es válido por 7 días.\n\n` +
        `El proceso toma menos de 1 minuto. ¡Gracias! 🙏\n\n` +
        `Cualquier consulta estamos al teléfono 7295-2454.`;
    openWhatsAppUrl(cliente.telefono, msg);
}
function openWhatsAppUrl(phone, message) {
    const cleanPhone = normalizePhone(phone);
    if (!cleanPhone || cleanPhone.length < 8) {
        alert('⚠️ Número de teléfono no válido para WhatsApp.');
        return false;
    }
    const url = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
        window.location.href = url;
    }
    return true;
}

async function copyConsentLink(clienteId, facturaId = null) {
    const token = await generateConsentToken(clienteId, facturaId);
    if (!token) return;
    const url = buildConsentUrl(token, clienteId, facturaId);
    try {
        await navigator.clipboard.writeText(url);
        alert('✅ Enlace copiado al portapapeles:\n\n' + url);
    } catch (e) {
        prompt('Copie el enlace manualmente:', url);
    }
}

async function sendConsentFromDetail() {
    if (!currentDetailInvoice) return;
    const clienteId = currentDetailInvoice.clienteId;
    if (!clienteId || clienteId === 'contado') { alert('Esta factura no tiene cliente registrado.'); return; }
    const cliente = allClients.find(c => c.id === clienteId);
    if (!cliente) { alert('Cliente no encontrado en la base de datos.'); return; }
    const yaAcepto = await hasMoraConsentAccepted(clienteId);
    if (yaAcepto) { alert(`✅ ${cliente.nombre} ya aceptó las condiciones de mora.`); return; }
    const accion = confirm(
        `📋 Enviar consentimiento a:\n\n${cliente.nombre}\n📞 ${cliente.telefono || 'Sin teléfono'}\n\n` +
        `Aceptar = Enviar por WhatsApp\nCancelar = Copiar enlace al portapapeles`
    );
    if (accion) await sendConsentLinkByWhatsApp(clienteId, currentDetailInvoice.id);
    else await copyConsentLink(clienteId, currentDetailInvoice.id);
}

// ==========================================
// ENVÍO OPCIONAL + DESCUENTO ESPECIAL DE ENVÍO
// ==========================================
function initShippingControls() {
    const transportInput = document.getElementById('transportCost');
    if (!transportInput || document.getElementById('shippingToggleWrap')) return;
    const anchor = transportInput.closest('.summary-row') || transportInput.parentElement;
    if (!anchor || !anchor.parentElement) return;
    const wrap = document.createElement('div');
    wrap.id = 'shippingToggleWrap';
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin:8px 0;padding:10px;border:1px dashed var(--border,#cccccc);border-radius:8px;background:rgba(0,0,0,0.02);';
    wrap.innerHTML = `
        <label style="display:flex;align-items:center;gap:8px;font-size:0.85rem;cursor:pointer;user-select:none;">
            <input type="checkbox" id="requiresShippingChk" style="width:16px;height:16px;">
            <span>🚚 Requiere envío <small style="color:var(--text-light,#888);">(incluir dirección y transporte en la factura)</small></span>
        </label>
        <label id="shippingDiscountWrap" style="display:none;align-items:center;gap:8px;font-size:0.85rem;flex-wrap:wrap;">
            🏷️ Descuento especial envío ₡
            <input type="number" id="shippingDiscountInput" min="0" step="100" value="0" style="width:120px;padding:6px;border:1px solid var(--border,#cccccc);border-radius:6px;">
        </label>`;
    anchor.parentElement.insertBefore(wrap, anchor);
    document.getElementById('requiresShippingChk').addEventListener('change', (e) => {
        requiresShipping = e.target.checked;
        document.getElementById('shippingDiscountWrap').style.display = requiresShipping ? 'flex' : 'none';
        updateTotals();
    });
    document.getElementById('shippingDiscountInput').addEventListener('input', (e) => {
        const ship = getShippingTotals();
        if ((parseFloat(e.target.value) || 0) > ship.gross && ship.gross > 0) e.target.value = ship.gross;
        updateTotals();
    });
}

function resetShippingControls() {
    requiresShipping = false;
    shippingDiscount = 0;
    const chk = document.getElementById('requiresShippingChk');
    if (chk) chk.checked = false;
    const wrap = document.getElementById('shippingDiscountWrap');
    if (wrap) wrap.style.display = 'none';
    const disc = document.getElementById('shippingDiscountInput');
    if (disc) disc.value = 0;
}

// ==========================================
// BOTÓN FLOTANTE ARRASTRABLE - UBER ENVÍOS
// ==========================================
function initUberFloatingButton() {
    if (document.getElementById('uberEnviosFloatBtn')) return;
    const btn = document.createElement('button');
    btn.id = 'uberEnviosFloatBtn';
    btn.type = 'button';
    btn.title = 'Gestionar envío con Uber';
    btn.textContent = '🚚';
    btn.style.cssText = 'position:fixed;right:18px;bottom:18px;width:56px;height:56px;border-radius:50%;border:none;background:#276EF1;color:#ffffff;font-size:26px;line-height:1;box-shadow:0 4px 14px rgba(0,0,0,0.35);z-index:99999;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;display:flex;align-items:center;justify-content:center;padding:0;';
    document.body.appendChild(btn);
    try {
        const saved = JSON.parse(localStorage.getItem('uberBtnPos') || 'null');
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
            btn.style.left = saved.x + 'px';
            btn.style.top = saved.y + 'px';
            btn.style.right = 'auto';
            btn.style.bottom = 'auto';
        }
    } catch (e) { /* ignore */ }
    let dragging = false, moved = false, startX = 0, startY = 0, baseLeft = 0, baseTop = 0;
    btn.addEventListener('pointerdown', (e) => {
        dragging = true; moved = false;
        const rect = btn.getBoundingClientRect();
        startX = e.clientX; startY = e.clientY;
        baseLeft = rect.left; baseTop = rect.top;
        btn.style.cursor = 'grabbing';
        try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    btn.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
        if (moved) {
            const size = btn.offsetWidth || 56;
            const x = Math.min(window.innerWidth - size, Math.max(0, baseLeft + dx));
            const y = Math.min(window.innerHeight - size, Math.max(0, baseTop + dy));
            btn.style.left = x + 'px'; btn.style.top = y + 'px';
            btn.style.right = 'auto'; btn.style.bottom = 'auto';
        }
    });
    const endDrag = () => {
        if (!dragging) return;
        dragging = false; btn.style.cursor = 'grab';
        const rect = btn.getBoundingClientRect();
        try { localStorage.setItem('uberBtnPos', JSON.stringify({ x: rect.left, y: rect.top })); } catch (e) { /* ignore */ }
        if (!moved) requestUberEnvio();
    };
    btn.addEventListener('pointerup', endDrag);
    btn.addEventListener('pointercancel', () => { dragging = false; btn.style.cursor = 'grab'; });
}

function requestUberEnvio() {
    if (!currentClient) { alert('Seleccione un cliente primero'); return; }
    if (!currentClient.direccion) {
        const pedir = confirm(`⚠️ ${currentClient.nombre || 'El cliente'} no tiene dirección registrada.\n\nAceptar = Pedir dirección por WhatsApp\nCancelar = Editar cliente ahora`);
        if (pedir) requestLocation(); else openEditClientModal();
        return;
    }
    const fullAddress = [currentClient.direccion, currentClient.distrito, currentClient.canton, currentClient.provincia, 'Costa Rica'].filter(Boolean).join(', ');
    const mapsLink = (currentClient.lat && currentClient.lng)
        ? `https://maps.google.com/?q=${currentClient.lat},${currentClient.lng}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress)}`;
    const deliveryInfo = `📦 ENVÍO UBER - EWE Esentia\n👤 Cliente: ${currentClient.nombre || 'N/A'}\n📞 Teléfono: ${currentClient.telefono || 'N/A'}\n📍 Dirección: ${fullAddress}\n🌐 Mapa: ${mapsLink}\n`;
    try { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(deliveryInfo); } catch (e) { /* ignore */ }
    const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    const uberDeep = `uber://?action=setPickup&pickup=my_location&dropoff[formatted_address]=${encodeURIComponent(fullAddress)}`;
    const uberWeb = `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[formatted_address]=${encodeURIComponent(fullAddress)}`;
    const abrirUber = confirm(`🚚 Gestionar envío para:\n\n${currentClient.nombre || 'Cliente'}\n📍 ${fullAddress}\n\nLos datos del envío fueron copiados al portapapeles.\n\nAceptar = Abrir Uber\nCancelar = Abrir Google Maps`);
    if (abrirUber) {
        if (isMobile) {
            window.location.href = uberDeep;
            setTimeout(() => window.open(uberWeb, '_blank'), 1200);
        } else {
            window.open(uberWeb, '_blank');
        }
        setTimeout(() => { alert('🚚 En Uber seleccione "Envíos" / "Connect".\nSi la dirección no aparece completa, pegue los datos que se copiaron.'); }, 900);
    } else {
        window.open(mapsLink, '_blank');
    }
}

function buildClientAddressHTML(client) {
    let html = client.direccion || '';
    const parts = [];
    if (client.distrito) parts.push(client.distrito);
    if (client.canton) parts.push(client.canton);
    if (client.provincia) parts.push(client.provincia);
    if (parts.length) html += `<br><small>📍 ${parts.join(', ')}</small>`;
    return html;
}

function getStockDocId(product) {
    if (!product) return '';
    const byId = normalizeString(product.id);
    if (allStock.has(byId)) return byId;
    return normalizeString(product.nombre);
}

// ==========================================
// INVENTARIO FRACCIONABLE: ML + ENVASES
// ==========================================
// El sistema conserva `cantidad` para productos tradicionales por unidad.
// Para líquidos/materiales fraccionables usa `cantidadBase` en mililitros.
function parseMilliliters(value) {
    if (value === null || value === undefined) return 0;
    const text = String(value).replace(',', '.');
    const match = text.match(/(\d+(?:\.\d+)?)\s*(?:ml|mL|mililitros?)/i);
    return match ? Math.max(0, parseFloat(match[1]) || 0) : 0;
}

function getVariantByValue(product, value) {
    if (!product || !Array.isArray(product.variantes)) return null;
    return product.variantes.find(v => String(v.nombre || '') === String(value)) || null;
}

function getItemMl(product, item = null, variant = null) {
    const source = variant || item || product || {};
    return Math.max(0,
        parseFloat(source.contenidoMl || source.ml || source.mililitros) ||
        parseMilliliters(source.nombre || source.descripcion) ||
        (source === product ? parseMilliliters(product.nombre) : 0)
    );
}

function getInventoryMode(product, stock = null, item = null) {
    if (item?.contenidoMl > 0) return 'ml';
    if (stock?.unidadBase === 'ml' || stock?.tipoInventario === 'materia_prima') return 'ml';
    if (product?.unidadBase === 'ml' || product?.tipoInventario === 'materia_prima' || product?.inventarioPorMl === true) return 'ml';
    return getItemMl(product, item) > 0 ? 'ml' : 'unidad';
}

function getStockBaseQuantity(stock) {
    if (!stock) return 0;
    if (stock.unidadBase === 'ml' || stock.tipoInventario === 'materia_prima' || stock.cantidadBase !== undefined) {
        return Math.max(0, parseFloat(stock.cantidadBase ?? stock.cantidad) || 0);
    }
    if (parseFloat(stock.contenidoPorUnidad) > 0) {
        return Math.max(0, (parseFloat(stock.cantidad) || 0) * parseFloat(stock.contenidoPorUnidad));
    }
    return Math.max(0, parseFloat(stock.cantidad) || 0);
}

function getStockUnitLabel(stock, product = null, item = null) {
    return getInventoryMode(product, stock, item) === 'ml' ? 'ml' : 'unidades';
}

function getItemConsumption(item, product = null) {
    const ml = Math.max(0, parseFloat(item?.contenidoMl) || getItemMl(product, item));
    return ml > 0
        ? { mode: 'ml', quantity: (parseFloat(item?.cantidad) || 0) * ml, unit: 'ml', perSale: ml }
        : { mode: 'unidad', quantity: parseFloat(item?.cantidad) || 0, unit: 'unidad', perSale: 1 };
}

function getPackagingConfig(product, item = null, variant = null) {
    const source = variant || item || {};
    const ml = getItemMl(product, item, variant);
    let automaticStockId = null;
    if (ml > 0 && !source.envaseStockId && !source.envaseId && !product?.envaseStockId && !product?.envaseId) {
        const expected = normalizeString(`envase${ml}ml`);
        const found = [...allStock.entries()].find(([key, value]) =>
            normalizeString(key) === expected || normalizeString(value.nombre).includes(expected) ||
            (normalizeString(value.nombre).includes('envase') && normalizeString(value.nombre).includes(String(ml).replace('.', '')))
        );
        automaticStockId = found ? found[0] : null;
    }
    return {
        stockId: source.envaseStockId || source.envaseId || product?.envaseStockId || product?.envaseId || automaticStockId,
        costoUnitario: Math.max(0, parseFloat(source.costoEnvase ?? source.envaseCosto ?? product?.costoEnvase) || 0),
        cantidad: Math.max(0, parseFloat(source.cantidadEnvases ?? source.envasesPorUnidad ?? 1) || 1)
    };
}

function getWeightedAverageCost(stock, incomingBase, incomingTotalCost) {
    const existingBase = getStockBaseQuantity(stock);
    const existingCost = Math.max(0, parseFloat(stock?.costoTotalDisponible) || (existingBase * (parseFloat(stock?.costoPorUnidadBase) || 0)));
    const totalBase = existingBase + Math.max(0, incomingBase);
    const totalCost = existingCost + Math.max(0, incomingTotalCost);
    return { totalBase, totalCost, costPerBase: totalBase > 0 ? totalCost / totalBase : 0 };
}

// ==========================================
// CARGA DE DATOS
// ==========================================
async function loadStock() {
    try {
        const snapshot = await db.collection('stock').get();
        allStock.clear();
        snapshot.forEach(doc => {
            const data = doc.data();
            allStock.set(doc.id.toLowerCase(), {
                id: doc.id,
                cantidad: parseInt(data.cantidad) || 0,
                cantidadBase: data.cantidadBase !== undefined ? (parseFloat(data.cantidadBase) || 0) : undefined,
                unidadBase: data.unidadBase || 'unidad',
                tipoInventario: data.tipoInventario || (data.unidadBase === 'ml' ? 'materia_prima' : 'producto'),
                contenidoPorUnidad: parseFloat(data.contenidoPorUnidad) || 0,
                costoUnitario: parseFloat(data.costoUnitario) || 0,
                costoPorUnidadBase: parseFloat(data.costoPorUnidadBase) || 0,
                costoTotalDisponible: parseFloat(data.costoTotalDisponible) || 0,
                nombre: data.nombre || '',
                ultimaActualizacion: data.ultimaActualizacion || '',
                ultimaCompra: data.ultimaCompra || ''
            });
        });
        console.log(`✅ Stock cargado: ${allStock.size} productos`);
    } catch (error) { console.error("❌ Error cargando stock:", error); }
}

function getStockForProduct(product) {
    if (!product) return null;
    let stock = allStock.get(String(product.id).toLowerCase());
    if (stock) return stock;
    const normalizedName = normalizeString(product.nombre);
    for (const [key, value] of allStock.entries()) {
        if (normalizeString(value.nombre) === normalizedName || key === normalizedName) return value;
    }
    for (const [key, value] of allStock.entries()) {
        const stockNameNorm = normalizeString(value.nombre);
        if (stockNameNorm.includes(normalizedName) || normalizedName.includes(stockNameNorm)) return value;
    }
    return null;
}

function getStockStatus(stock) {
    if (!stock) return { status: 'unknown', label: 'Sin registro', class: '' };
    if (stock.cantidad <= 0) return { status: 'out', label: 'Agotado', class: 'stock-out' };
    if (stock.cantidad <= LOW_STOCK_THRESHOLD) return { status: 'low', label: `Stock bajo: ${stock.cantidad}`, class: 'stock-low' };
    return { status: 'ok', label: `Disponible: ${stock.cantidad}`, class: 'stock-ok' };
}

function getProductSalePrice(product) {
    if (!product) return 0;
    const stock = getStockForProduct(product);
    return parseFloat(stock?.precioVenta) > 0 ? parseFloat(stock.precioVenta) : (parseFloat(product.precioBase) || 0);
}

function checkLowStockAlerts() {
    let lowStockCount = 0, outOfStockCount = 0;
    allStock.forEach(stock => {
        if (stock.cantidad <= 0) outOfStockCount++;
        else if (stock.cantidad <= LOW_STOCK_THRESHOLD) lowStockCount++;
    });
    const banner = document.getElementById('stockWarningBanner');
    if (!banner) return;
    if (outOfStockCount > 0 || lowStockCount > 0) {
        banner.style.display = 'block';
        banner.innerHTML = `⚠️ <strong>Alerta de Inventario:</strong> ${outOfStockCount} producto(s) agotado(s) y ${lowStockCount} con stock bajo. <a href="#" onclick="switchView('inventory', event); return false;" style="color: inherit; text-decoration: underline;">Ver inventario</a>`;
    } else {
        banner.style.display = 'none';
        banner.innerHTML = '';
    }
}

async function loadClients() {
    // personal.json se consulta primero para priorizar sus registros en la búsqueda.
    try {
        const response = await fetch(PERSONAL_JSON_URL, { cache: 'default' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const personal = Array.isArray(data)
            ? data
            : (Array.isArray(data.personal) ? data.personal : (data.cedula || data.nombre ? [data] : []));
        allPersonalClients = personal
            .filter(persona => persona && (persona.cedula || persona.nombre))
            .map(persona => ({
                id: `personal_${String(persona.cedula || persona.nombre).trim()}`,
                cedula: String(persona.cedula || '').trim(),
                nombre: String(persona.nombre || '').trim(),
                puesto: String(persona.puesto || '').trim(),
                origen: 'personal.json'
            }));
        console.log(`✅ Personal cargado desde personal.json: ${allPersonalClients.length}`);
    } catch (error) {
        allPersonalClients = [];
        console.warn('No se pudo cargar personal.json:', error);
    }

    const snapshot = await db.collection('clientesBD').get();
    const firestoreClients = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const byCedula = new Map(firestoreClients.map(client => [String(client.cedula || '').trim(), client]));
    const personalClients = allPersonalClients.map(persona => ({
        ...persona,
        ...(byCedula.get(persona.cedula) || {})
    }));
    const personalCedulas = new Set(personalClients.map(client => client.cedula).filter(Boolean));
    const remainingClients = firestoreClients.filter(client => !personalCedulas.has(String(client.cedula || '').trim()));
    // personal.json queda al inicio y los clientes restantes de Firestore después.
    allClients = [...personalClients, ...remainingClients];
}

async function loadProducts() {
    const urls = [
        { url: ProductManager.URLS.ESENCIAS, catDefault: 'Esencias' },
        { url: ProductManager.URLS.LIMPIEZA, catDefault: 'Limpieza' },
        { url: ProductManager.URLS.VELAS, catDefault: 'Velas' }
    ];
    allProducts = [];
    const results = await Promise.allSettled(urls.map(async item => {
        const response = await fetch(item.url, { cache: 'default' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const productsToProcess = [];
        if (Array.isArray(data)) {
            data.forEach(p => productsToProcess.push({ ...p, categoriaDetectada: item.catDefault }));
        } else {
            for (const [categoria, items] of Object.entries(data || {})) {
                if (Array.isArray(items)) items.forEach(p => productsToProcess.push({ ...p, categoriaDetectada: categoria }));
            }
        }
        return productsToProcess.map(p => {
            const precioBase = (p.precioOferta && p.precioOferta > 0) ? p.precioOferta : (p.precioOriginal || 0);
            return {
                id: String(p.id),
                nombre: p.nombre || p.nombreOriginal || 'Producto sin nombre',
                nombreOriginal: p.nombreOriginal || p.nombre || 'Producto sin nombre',
                precioBase: parseFloat(precioBase) || 0,
                categoria: p.categoriaDetectada || item.catDefault,
                variantes: Array.isArray(p.variantes) ? p.variantes : []
            };
        });
    }));
    const errors = [];
    results.forEach((result, index) => {
        if (result.status === 'fulfilled') allProducts = allProducts.concat(result.value);
        else {
            console.error(`❌ Error cargando ${urls[index].catDefault}:`, result.reason);
            errors.push(urls[index].catDefault);
        }
    });
    const errorBanner = document.getElementById('loadErrorBanner');
    if (errors.length > 0 && errorBanner) {
        errorBanner.style.display = 'block';
        errorBanner.innerHTML = `⚠️ No se pudieron cargar: <strong>${errors.join(', ')}</strong>.`;
    } else if (errorBanner) {
        errorBanner.style.display = 'none';
        errorBanner.innerHTML = '';
    }
    filterProducts('');
    if (typeof refreshPODatalist === 'function') refreshPODatalist();
}

// ==========================================
// SISTEMA DE UBICACIONES COSTA RICA (CASCADA)
// ==========================================
function initLocationSelects() {
    const provinceSelect = document.getElementById('newClientProvince');
    if (!provinceSelect) return;
    if (typeof COSTA_RICA_UBICACIONES === 'undefined') {
        console.warn('COSTA_RICA_UBICACIONES no está definido.');
        return;
    }
    provinceSelect.innerHTML = '<option value="">Seleccionar...</option>';
    Object.keys(COSTA_RICA_UBICACIONES).sort().forEach(provincia => {
        const option = document.createElement('option');
        option.value = provincia;
        option.textContent = provincia;
        provinceSelect.appendChild(option);
    });
}

function onProvinceChange() {
    if (typeof COSTA_RICA_UBICACIONES === 'undefined') return;
    const provinceSelect = document.getElementById('newClientProvince');
    const cantonSelect = document.getElementById('newClientCanton');
    const districtSelect = document.getElementById('newClientDistrict');
    if (!provinceSelect || !cantonSelect || !districtSelect) return;
    const province = provinceSelect.value;
    cantonSelect.innerHTML = '<option value="">Seleccionar...</option>';
    districtSelect.innerHTML = '<option value="">Primero cantón</option>';
    districtSelect.disabled = true;
    if (!province || !COSTA_RICA_UBICACIONES[province]) {
        cantonSelect.disabled = true;
        cantonSelect.innerHTML = '<option value="">Primero provincia</option>';
        return;
    }
    Object.keys(COSTA_RICA_UBICACIONES[province]).sort().forEach(canton => {
        const option = document.createElement('option');
        option.value = canton;
        option.textContent = canton;
        cantonSelect.appendChild(option);
    });
    cantonSelect.disabled = false;
}

function onCantonChange() {
    if (typeof COSTA_RICA_UBICACIONES === 'undefined') return;
    const provinceSelect = document.getElementById('newClientProvince');
    const cantonSelect = document.getElementById('newClientCanton');
    const districtSelect = document.getElementById('newClientDistrict');
    if (!provinceSelect || !cantonSelect || !districtSelect) return;
    const province = provinceSelect.value;
    const canton = cantonSelect.value;
    districtSelect.innerHTML = '<option value="">Seleccionar...</option>';
    if (!province || !canton || !COSTA_RICA_UBICACIONES[province]?.[canton]) {
        districtSelect.disabled = true;
        districtSelect.innerHTML = '<option value="">Primero cantón</option>';
        return;
    }
    COSTA_RICA_UBICACIONES[province][canton].forEach(distrito => {
        const option = document.createElement('option');
        option.value = distrito;
        option.textContent = distrito;
        districtSelect.appendChild(option);
    });
    districtSelect.disabled = false;
}

// ==========================================
// CLIENTES
// ==========================================
function openNewClientModal() {
    closeNewClientModal(true);
    const title = document.getElementById('clientModalTitle');
    if (title) title.textContent = '➕ Nuevo Cliente';
    document.getElementById('newClientModal').classList.add('active');
}

function openEditClientModal() {
    if (!currentClient) return;
    const title = document.getElementById('clientModalTitle');
    if (title) title.textContent = '✏️ Editar Cliente';
    document.getElementById('editClientId').value = currentClient.id || '';
    document.getElementById('newClientName').value = currentClient.nombre || '';
    document.getElementById('newClientId').value = currentClient.cedula || '';
    document.getElementById('newClientPhone').value = currentClient.telefono || '';
    document.getElementById('newClientAddress').value = currentClient.direccion || '';
    const provinceSelect = document.getElementById('newClientProvince');
    const cantonSelect = document.getElementById('newClientCanton');
    const districtSelect = document.getElementById('newClientDistrict');
    const status = document.getElementById('locationStatus');
    provinceSelect.value = currentClient.provincia || '';
    onProvinceChange();
    setTimeout(() => {
        cantonSelect.value = currentClient.canton || '';
        onCantonChange();
        setTimeout(() => { districtSelect.value = currentClient.distrito || ''; }, 80);
    }, 80);
    if (currentClient.lat && currentClient.lng) {
        document.getElementById('newClientAddress').dataset.lat = currentClient.lat;
        document.getElementById('newClientAddress').dataset.lng = currentClient.lng;
        status.textContent = `📍 Coordenadas: ${Number(currentClient.lat).toFixed(5)}, ${Number(currentClient.lng).toFixed(5)}`;
        status.style.color = 'var(--success)';
    } else {
        delete document.getElementById('newClientAddress').dataset.lat;
        delete document.getElementById('newClientAddress').dataset.lng;
        status.textContent = '';
    }
    document.getElementById('newClientModal').classList.add('active');
}

function closeNewClientModal(keepOpen = false) {
    const modal = document.getElementById('newClientModal');
    if (modal && !keepOpen) modal.classList.remove('active');
    const fields = { editClientId: '', newClientName: '', newClientId: '', newClientPhone: '', newClientAddress: '', newClientProvince: '', newClientCanton: '', newClientDistrict: '' };
    Object.entries(fields).forEach(([id, value]) => { const el = document.getElementById(id); if (el) el.value = value; });
    const cantonSelect = document.getElementById('newClientCanton');
    const districtSelect = document.getElementById('newClientDistrict');
    if (cantonSelect) { cantonSelect.innerHTML = '<option value="">Primero provincia</option>'; cantonSelect.disabled = true; }
    if (districtSelect) { districtSelect.innerHTML = '<option value="">Primero cantón</option>'; districtSelect.disabled = true; }
    const status = document.getElementById('locationStatus');
    if (status) { status.textContent = ''; status.className = ''; status.style.color = ''; }
    const address = document.getElementById('newClientAddress');
    if (address) { delete address.dataset.lat; delete address.dataset.lng; }
    const title = document.getElementById('clientModalTitle');
    if (title) title.textContent = '➕ Nuevo Cliente';
}

async function saveNewClient() {
    const nombre = document.getElementById('newClientName').value.trim();
    const cedula = document.getElementById('newClientId').value.trim();
    const telefono = document.getElementById('newClientPhone').value.trim();
    const direccion = document.getElementById('newClientAddress').value.trim();
    const provincia = document.getElementById('newClientProvince').value.trim();
    const canton = document.getElementById('newClientCanton').value.trim();
    const distrito = document.getElementById('newClientDistrict').value.trim();
    const editId = document.getElementById('editClientId').value;
    const addressEl = document.getElementById('newClientAddress');
    if (!nombre) { alert('El nombre del cliente es obligatorio'); return; }
    if (!telefono) { alert('El teléfono es obligatorio'); return; }
    const lat = parseFloat(addressEl.dataset.lat) || null;
    const lng = parseFloat(addressEl.dataset.lng) || null;
    const clientData = { nombre, cedula: cedula || 'N/A', telefono, direccion: direccion || '', provincia: provincia || '', canton: canton || '', distrito: distrito || '', lat, lng, ultimaActualizacion: new Date().toISOString() };
    try {
        let clientId;
        if (editId) {
            await db.collection('clientesBD').doc(editId).update(clientData);
            clientId = editId;
            const index = allClients.findIndex(c => c.id === editId);
            if (index !== -1) allClients[index] = { id: editId, ...clientData };
            alert('✅ Cliente actualizado exitosamente');
        } else {
            clientData.fechaRegistro = firebase.firestore.FieldValue.serverTimestamp();
            const docRef = await db.collection('clientesBD').add(clientData);
            clientId = docRef.id;
            allClients.push({ id: clientId, ...clientData });
            alert('✅ Cliente agregado exitosamente');
        }
        selectClient(clientId);
        closeNewClientModal();
    } catch (error) {
        console.error("Error guardando cliente:", error);
        alert('Error al guardar el cliente: ' + error.message);
    }
}

function searchClients(query) {
    const resultsDiv = document.getElementById('clientResults');
    if (!resultsDiv) return;
    if (query.length < 2) { resultsDiv.style.display = 'none'; return; }
    const q = query.toLowerCase().trim();
    const filtered = allClients.filter(c =>
        (c.nombre || '').toLowerCase().includes(q) ||
        (c.cedula || c.id || '').toLowerCase().includes(q) ||
        (c.telefono || '').toLowerCase().includes(q) ||
        (c.puesto || '').toLowerCase().includes(q)
    );
    if (filtered.length > 0) {
        resultsDiv.innerHTML = filtered.map(c => `<div class="result-item" onclick="selectClient('${String(c.id).replace(/'/g, "\\'")}')"><div class="result-name">${c.nombre || 'Sin nombre'}</div><div class="result-meta">CC: ${c.cedula || c.id || 'N/A'}${c.puesto ? ` | Puesto: ${c.puesto}` : ''}${c.telefono ? ` | Tel: ${c.telefono}` : ''}</div></div>`).join('');
        resultsDiv.style.display = 'block';
    } else {
        resultsDiv.innerHTML = '<div class="result-item" style="color: #999;">No se encontraron clientes</div>';
        resultsDiv.style.display = 'block';
    }
}

function selectClient(clientId) {
    currentClient = allClients.find(c => c.id === clientId);
    if (!currentClient) return;
    document.getElementById('clientSearch').value = '';
    document.getElementById('clientResults').style.display = 'none';
    document.getElementById('selectedClientInfo').style.display = 'flex';
    document.getElementById('clientNameDisplay').textContent = currentClient.nombre || 'N/A';
    document.getElementById('clientIdDisplay').textContent = currentClient.cedula || currentClient.id || 'N/A';
    document.getElementById('clientPhoneDisplay').textContent = currentClient.telefono || 'N/A';
    const addressDiv = document.getElementById('clientAddressDisplay');
    const addressText = document.getElementById('clientAddressText');
    const locationBtn = document.getElementById('locationBtn');
    const deliveryBtn = document.getElementById('deliveryBtn');
    if (currentClient.direccion) { addressText.innerHTML = buildClientAddressHTML(currentClient); addressDiv.style.display = 'block'; }
    else { addressDiv.style.display = 'none'; }
    const hasPhone = currentClient.telefono && currentClient.telefono !== 'N/A';
    if (locationBtn) locationBtn.style.display = hasPhone ? 'block' : 'none';
    if (deliveryBtn) deliveryBtn.style.display = currentClient.direccion ? 'block' : 'none';
    document.getElementById('invoiceClientInfo').innerHTML = `
        <strong>${currentClient.nombre || 'Cliente'}</strong>
        <br><span style="font-size: 0.8rem; color: #666;">CC: ${currentClient.cedula || currentClient.id}</span>
        ${currentClient.direccion ? `<br><span style="font-size: 0.75rem; color: var(--info);">📍 ${[currentClient.distrito, currentClient.canton, currentClient.provincia].filter(Boolean).join(', ')}</span>` : ''}`;

    // 🎯 Indicador de consentimiento con botón individual (no molesta a todos)
    const consentIndicator = document.getElementById('consentIndicator');
    if (consentIndicator) consentIndicator.remove();

    if (currentClient.id && currentClient.id !== 'contado') {
        const consent = currentClient.consentimientoMora;
        const yaAcepto = consent && consent.aceptado === true && consent.version === MORA_POLICY.version;

        const indicator = document.createElement('div');
        indicator.id = 'consentIndicator';
        indicator.style.cssText = 'margin-top:8px;padding:8px 10px;border-radius:8px;font-size:0.75rem;display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

        if (yaAcepto) {
            indicator.style.background = '#dcfce7';
            indicator.style.color = '#14532d';
            indicator.innerHTML = `
                <span>✅ Consentimiento aceptado (${new Date(consent.fechaLocal).toLocaleDateString('es-CR')})</span>
                <button type="button" onclick="sendConsentLinkByWhatsApp('${currentClient.id}')" 
                    style="background:rgba(0,0,0,0.08);color:#14532d;border:none;padding:3px 8px;border-radius:5px;font-size:0.68rem;cursor:pointer;">
                    🔁 Reenviar
                </button>`;
        } else {
            indicator.style.background = '#fef3c7';
            indicator.style.color = '#92400e';
            indicator.innerHTML = `
                <span>⚠️ Sin consentimiento</span>
                <button type="button" onclick="requestMoraConsent({ cliente: currentClient, total: currentTotal, saldo: currentTotal, canal: 'manual' }).then(ok => { if (ok) selectClient(currentClient.id); })" 
                    style="background:#14532d;color:#fff;border:none;padding:4px 10px;border-radius:6px;font-size:0.7rem;cursor:pointer;font-weight:700;">
                    📋 Registrar aquí
                </button>
                <button type="button" onclick="sendConsentLinkByWhatsApp('${currentClient.id}')" 
                    style="background:#25D366;color:#fff;border:none;padding:4px 10px;border-radius:6px;font-size:0.7rem;cursor:pointer;font-weight:700;">
                    📱 Enviar enlace
                </button>`;
        }



        const infoBox = document.getElementById('invoiceClientInfo');
        if (infoBox) infoBox.appendChild(indicator);

        const creditBlockBanner = document.getElementById('creditBlockBanner');
    if (creditBlockBanner) creditBlockBanner.remove();

    if (currentClient.creditoBloqueado === true) {
        const blockDiv = document.createElement('div');
        blockDiv.id = 'creditBlockBanner';
        blockDiv.style.cssText = 'margin-top:8px;padding:8px 10px;border-radius:8px;font-size:0.76rem;background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;font-weight:600;';
        blockDiv.innerHTML = `🔒 <strong>Crédito bloqueado</strong>${currentClient.motivoBloqueo ? `: ${currentClient.motivoBloqueo}` : ' para este cliente.'}`;
        const infoBox = document.getElementById('invoiceClientInfo');
        if (infoBox) infoBox.appendChild(blockDiv);
    }
    }
}

function clearClient() {
    currentClient = null;
    document.getElementById('selectedClientInfo').style.display = 'none';
    document.getElementById('invoiceClientInfo').innerHTML = '<em>Seleccione un cliente</em>';
}

// ==========================================
// SOLICITAR UBICACIÓN / TRANSPORTE
// ==========================================
function requestLocation() {
    if (!currentClient) { alert('Seleccione un cliente primero'); return; }
    const phone = normalizePhone(currentClient.telefono);
    if (!phone) { alert('El cliente no tiene teléfono registrado.'); return; }
    const message = `Hola ${currentClient.nombre} 🌿\n\nSomos de *EWE Esentia*. Para realizar el envío de su pedido, necesitamos que nos comparta su *ubicación actual*.\n\n📍 Por favor, envíenos su ubicación usando esta opción de WhatsApp:\n   1. Toque el clip 📎 o el + junto al campo de texto\n   2. Seleccione "Ubicación"\n   3. Elija "Enviar mi ubicación actual"\n\nTambién puede escribirnos la dirección completa con referencias.\n\n¡Gracias! 🙏`;
    if (confirm(`📍 Se abrirá WhatsApp para solicitar la ubicación a:\n\n${currentClient.nombre}\n📞 ${currentClient.telefono}\n\n¿Continuar?`)) {
        window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank');
    }
}

function requestUber() { requestUberEnvio(); }

function getCurrentLocation() {
    const statusDiv = document.getElementById('locationStatus');
    const addressInput = document.getElementById('newClientAddress');
    if (!statusDiv || !addressInput) return;
    if (!navigator.geolocation) {
        statusDiv.textContent = '❌ Tu navegador no soporta geolocalización';
        statusDiv.className = '';
        statusDiv.style.color = 'var(--danger)';
        return;
    }
    statusDiv.textContent = '📍 Obteniendo ubicación...';
    statusDiv.className = 'location-pulse';
    statusDiv.style.color = 'var(--info)';
    navigator.geolocation.getCurrentPosition(
        async (position) => {
            const lat = position.coords.latitude;
            const lng = position.coords.longitude;
            try {
                const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&accept-language=es`);
                const data = await response.json();
                addressInput.value = data.display_name || '';
                if (data.address) {
                    document.getElementById('newClientProvince').value = data.address.state || '';
                    onProvinceChange();
                    document.getElementById('newClientCanton').value = data.address.city || data.address.town || '';
                    onCantonChange();
                }
                addressInput.dataset.lat = lat;
                addressInput.dataset.lng = lng;
                statusDiv.textContent = `✅ Ubicación obtenida: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
                statusDiv.className = '';
                statusDiv.style.color = 'var(--success)';
            } catch (error) {
                addressInput.dataset.lat = lat;
                addressInput.dataset.lng = lng;
                statusDiv.textContent = '⚠️ No se pudo obtener la dirección, pero las coordenadas están listas';
                statusDiv.className = '';
                statusDiv.style.color = 'var(--warning)';
            }
        },
        (error) => {
            let msg = '❌ Error: ';
            switch (error.code) {
                case error.PERMISSION_DENIED: msg += 'Permiso denegado'; break;
                case error.POSITION_UNAVAILABLE: msg += 'Ubicación no disponible'; break;
                case error.TIMEOUT: msg += 'Tiempo agotado'; break;
                default: msg += error.message || 'Desconocido';
            }
            statusDiv.textContent = msg;
            statusDiv.className = '';
            statusDiv.style.color = 'var(--danger)';
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
}

// ==========================================
// TABS / NAVEGACIÓN
// ==========================================
function initMobileCartExperience() {
    if (document.getElementById('mobileCartFab')) return;

    const style = document.createElement('style');
    style.id = 'mobileCartExperienceStyles';
    style.textContent = `
        #mobileCartFab { display:none; }
        #mobileCartModal { display:none; position:fixed; inset:0; z-index:100001; background:rgba(15,23,42,.62); padding:0; }
        #mobileCartModal.active { display:flex; align-items:flex-end; justify-content:center; }
        #mobileCartModal .mobile-cart-sheet { width:100%; max-width:680px; height:min(94vh,760px); background:#fff; border-radius:20px 20px 0 0; display:flex; flex-direction:column; overflow:hidden; box-shadow:0 -8px 35px rgba(0,0,0,.28); }
        #mobileCartModal .mobile-cart-header { flex:0 0 auto; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:14px 16px; color:#fff; background:linear-gradient(135deg,#14532d,#2e7d32); }
        #mobileCartModal .mobile-cart-header h3 { margin:0; font-size:1rem; }
        #mobileCartModal .mobile-cart-close { border:0; border-radius:50%; width:34px; height:34px; color:#fff; background:rgba(255,255,255,.18); font-size:22px; cursor:pointer; }
        #mobileCartModal .mobile-cart-body { min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:10px 12px 18px; }
        #mobileCartModal .mobile-cart-list { display:flex; flex-direction:column; gap:8px; }
        #mobileCartModal .mobile-cart-card { border:1px solid #e5e7eb; border-radius:12px; padding:10px; background:#fff; }
        #mobileCartModal .mobile-cart-card-top { display:flex; justify-content:space-between; gap:10px; }
        #mobileCartModal .mobile-cart-name { font-weight:700; line-height:1.25; }
        #mobileCartModal .mobile-cart-meta { color:#64748b; font-size:.8rem; margin-top:3px; }
        #mobileCartModal .mobile-cart-tools { display:flex; align-items:center; justify-content:space-between; gap:7px; margin-top:9px; flex-wrap:wrap; }
        #mobileCartModal .mobile-cart-tools button { min-height:34px; border:1px solid #cbd5e1; border-radius:8px; background:#f8fafc; padding:5px 9px; cursor:pointer; }
        #mobileCartModal .mobile-cart-tools .danger { color:#b91c1c; border-color:#fecaca; background:#fff1f2; }
        #mobileCartModal .mobile-cart-summary { border-top:1px solid #e5e7eb; margin-top:12px; padding-top:10px; }
        #mobileCartModal .mobile-cart-total { display:flex; justify-content:space-between; font-weight:800; font-size:1.08rem; margin-bottom:10px; }
        #mobileCartModal .mobile-cart-actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px; }
        #mobileCartModal .mobile-cart-actions button { min-height:40px; border:0; border-radius:9px; padding:7px 8px; cursor:pointer; background:#e2e8f0; color:#0f172a; font-size:.82rem; }
        #mobileCartModal .mobile-cart-actions .primary { background:#166534; color:#fff; grid-column:1/-1; font-weight:700; }
        @media (max-width: 700px) {
            #mobileCartFab { display:flex; position:fixed; right:16px; bottom:84px; z-index:99998; width:58px; height:58px; align-items:center; justify-content:center; border:0; border-radius:50%; background:#166534; color:#fff; font-size:25px; box-shadow:0 5px 18px rgba(0,0,0,.3); cursor:pointer; }
            #mobileCartFab .badge { position:absolute; right:-2px; top:-4px; min-width:21px; height:21px; padding:2px 5px; border-radius:12px; background:#dc2626; color:#fff; font:700 12px/17px Arial,sans-serif; }
        }
        @media (min-width: 701px) { #mobileCartModal { display:none !important; } }
    `;
    document.head.appendChild(style);

    const fab = document.createElement('button');
    fab.id = 'mobileCartFab';
    fab.type = 'button';
    fab.title = 'Abrir carrito';
    fab.innerHTML = '🛒<span class="badge" id="mobileCartBadge">0</span>';
    fab.addEventListener('click', openMobileCartModal);
    document.body.appendChild(fab);

    const modal = document.createElement('div');
    modal.id = 'mobileCartModal';
    modal.innerHTML = `
        <div class="mobile-cart-sheet" role="dialog" aria-modal="true" aria-label="Carrito y facturación">
            <div class="mobile-cart-header"><h3>🛒 Carrito y facturación</h3><button class="mobile-cart-close" type="button" onclick="closeMobileCartModal()">×</button></div>
            <div class="mobile-cart-body">
                <div id="mobileCartList" class="mobile-cart-list"></div>
                <div class="mobile-cart-summary">
                    <div class="mobile-cart-total"><span>TOTAL A PAGAR</span><span id="mobileCartTotal">₡0.00</span></div>
                    <div class="mobile-cart-actions">
                        <button class="primary" type="button" onclick="saveInvoice(); closeMobileCartModal();">💾 Guardar y descontar stock</button>
                        <button type="button" onclick="clearCart();">🗑️ Limpiar</button>
                        <button type="button" onclick="triggerTicketPrint();">🖨️ Imprimir</button>
                        <button type="button" onclick="openTicketImageModal('image/png');">🖼️ PNG Ticket</button>
                        <button type="button" onclick="openTicketImageModal('image/jpeg');">📷 JPG Ticket</button>
                        <button type="button" onclick="sendWhatsApp();">📱 WhatsApp</button>
                    </div>
                </div>
            </div>
        </div>`;
    modal.addEventListener('click', (event) => { if (event.target === modal) closeMobileCartModal(); });
    document.body.appendChild(modal);
    renderMobileCartModal();
}

function openMobileCartModal() {
    renderMobileCartModal();
    document.getElementById('mobileCartModal')?.classList.add('active');
}

function closeMobileCartModal() {
    document.getElementById('mobileCartModal')?.classList.remove('active');
}

function renderMobileCartModal() {
    const list = document.getElementById('mobileCartList');
    const total = document.getElementById('mobileCartTotal');
    const badge = document.getElementById('mobileCartBadge');
    if (!list) return;
    const totalItems = cart.reduce((sum, item) => sum + (parseInt(item.cantidad, 10) || 0), 0);
    if (badge) { badge.textContent = totalItems; badge.style.display = totalItems ? 'block' : 'none'; }
    if (total) total.textContent = `₡${formatMoney(currentTotal)}`;
    if (!cart.length) {
        list.innerHTML = '<div style="text-align:center;color:#64748b;padding:35px 12px;">Carrito vacío.<br>Agregue productos desde la pestaña de productos.</div>';
        return;
    }
    list.innerHTML = cart.map((item, index) => `
        <div class="mobile-cart-card">
            <div class="mobile-cart-card-top">
                <div><div class="mobile-cart-name">${item.nombre}</div><div class="mobile-cart-meta">₡${formatMoney(item.precioFinalUnitario)} c/u · Total: ₡${formatMoney(item.precioFinalUnitario * item.cantidad)}</div></div>
                <strong>${item.cantidad} ud.</strong>
            </div>
            ${item.descuentoColones > 0 ? `<div class="mobile-cart-meta">🏷️ Descuento: -₡${formatMoney(item.descuentoColones)}</div>` : ''}
            <div class="mobile-cart-tools">
                <span><button type="button" onclick="updateCartItemQty(${index}, -1)">−</button><button type="button" onclick="updateCartItemQty(${index}, 1)">＋</button></span>
                <span><button type="button" onclick="viewCartItem(${index})">👁️ Ver</button><button type="button" onclick="editCartItem(${index})">✏️ Editar</button><button class="danger" type="button" onclick="removeFromCart(${index})">🗑️ Eliminar</button></span>
            </div>
        </div>`).join('');
}

function viewCartItem(index) {
    const item = cart[index];
    if (!item) return;
    alert(`Producto:\n${item.nombre}\n\nCantidad: ${item.cantidad}\nPrecio unitario: ₡${formatMoney(item.precioFinalUnitario)}\nTotal: ₡${formatMoney(item.precioFinalUnitario * item.cantidad)}`);
}

function editCartItem(index) {
    const item = cart[index];
    if (!item) return;
    editingCartIndex = index;
    openProductModal(item.id);
    const qty = document.getElementById('modalQuantity');
    const discount = document.getElementById('modalDiscount');
    if (qty) qty.value = item.cantidad;
    if (discount) { discount.value = item.descuentoColones || 0; discount.dispatchEvent(new Event('input', { bubbles: true })); }
    updateModalPricePreview();
    closeMobileCartModal();
}

function switchMobileTab(tab, button) {
    const productsPanel = document.getElementById('productsPanel');
    const cartPanel = document.getElementById('cartPanel');
    if (!productsPanel || !cartPanel) return;
    document.querySelectorAll('.mobile-tab-btn').forEach(btn => btn.classList.remove('active'));
    if (button) button.classList.add('active');
    if (tab === 'products') { productsPanel.classList.remove('mobile-hidden'); cartPanel.classList.add('mobile-hidden'); }
    else if (tab === 'cart') { productsPanel.classList.add('mobile-hidden'); cartPanel.classList.remove('mobile-hidden'); }
}

function switchView(view, event) {
    const pos = document.getElementById('view-pos');
    const inventory = document.getElementById('view-inventory');
    const receivables = document.getElementById('view-receivables');
    const purchase = document.getElementById('view-purchase');
    const reports = document.getElementById('view-reports');
    if (pos) pos.style.display = view === 'pos' ? 'grid' : 'none';
    if (inventory) inventory.style.display = view === 'inventory' ? 'grid' : 'none';
    if (receivables) receivables.style.display = view === 'receivables' ? 'grid' : 'none';
    if (purchase) purchase.style.display = view === 'purchase' ? 'block' : 'none';
    if (reports) reports.style.display = view === 'reports' ? 'block' : 'none';
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
    if (event && event.target && event.target.classList) event.target.classList.add('active');
    if (view === 'inventory') { renderInventoryTable(); loadStockMovements(); }
    else if (view === 'receivables') { loadReceivables(); }
    else if (view === 'purchase') { loadPurchaseOrders(); }
    else if (view === 'reports') { initReportDates(); loadReports(); }
}

// ==========================================
// PRODUCTOS Y CARRITO
// ==========================================
function renderProducts(products) {
    const grid = document.getElementById('productsGrid');
    if (!grid) return;
    let visibleProducts = Array.isArray(products) ? products : [];
    visibleProducts = visibleProducts.filter(p => getStockStatus(getStockForProduct(p)).status === 'low');
    const counter = document.getElementById('productCount');
    if (counter) counter.textContent = `${visibleProducts.length} productos`;
    if (visibleProducts.length === 0) {
        grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; color: #999; padding: 20px;">No hay productos disponibles en inventario</div>';
        return;
    }
    grid.innerHTML = visibleProducts.map(p => {
        const hasVariants = p.variantes && p.variantes.length > 0;
        const stock = getStockForProduct(p);
        const stockStatus = getStockStatus(stock);
        const isOutOfStock = stock && stock.cantidad <= 0;
        const isLowStock = stock && stock.cantidad > 0 && stock.cantidad <= LOW_STOCK_THRESHOLD;
        return `
        <div class="product-card ${hasVariants ? 'has-variants' : ''} ${isOutOfStock ? 'out-of-stock' : ''} ${isLowStock ? 'low-stock' : ''}" 
             onclick="${isOutOfStock ? `alert('⚠️ Producto agotado.'); return false;` : `openProductModal('${p.id}')`}">
            <div class="stock-badge ${stockStatus.class}">${stockStatus.label}</div>
            <div class="product-category">${p.categoria}</div>
            <div class="product-name">${buildProductDescription(p.nombre, p.nombreOriginal)}</div>
            <div class="product-price">Desde ₡${formatMoney(getProductSalePrice(p))}</div>
            <div class="product-code">ID: ${p.id}</div>
        </div>`;
    }).join('');
}

function filterProducts(query) {
    let filtered = allProducts;
    if (query) {
        const q = query.toLowerCase();
        filtered = filtered.filter(p => (p.nombre || '').toLowerCase().includes(q) || String(p.id).toLowerCase().includes(q) || (p.categoria || '').toLowerCase().includes(q));
    }
    renderProducts(filtered);
}

function toggleOutOfStock() {
    const checkbox = document.getElementById('showOutOfStock');
    showOutOfStockProducts = checkbox ? checkbox.checked : false;
    const search = document.getElementById('productSearch');
    filterProducts(search ? search.value : '');
}

function openProductModal(productId) {
    const product = allProducts.find(p => p.id === productId);
    if (!product) return;
    const discountInput = document.getElementById('modalDiscount');
    discountInput.dataset.percent = '0';
    document.getElementById('modalProductId').value = product.id;
    document.getElementById('modalProductName').textContent = product.nombre;
    document.getElementById('modalQuantity').value = 1;
    discountInput.value = 0;
    const stock = getStockForProduct(product);
    const stockBar = document.getElementById('modalStockBar');
    const stockIcon = document.getElementById('modalStockIcon');
    const stockQty = document.getElementById('modalStockQty');
    const stockText = document.getElementById('modalStockText');
    const maxQtyLabel = document.getElementById('maxQtyLabel');
    const pricePreview = document.getElementById('modalPricePreview');
    const qtyInput = document.getElementById('modalQuantity');
    if (stock) {
        const mlStock = stock.unidadBase === 'ml' || stock.tipoInventario === 'materia_prima';
        const available = mlStock ? getStockBaseQuantity(stock) : stock.cantidad;
        stockQty.textContent = `${formatMoney(available)} ${mlStock ? 'ml' : ''}`;
        maxQtyLabel.textContent = mlStock ? 'según presentación' : stock.cantidad;
        qtyInput.max = mlStock ? 999999 : stock.cantidad;
        if (available <= 0) { stockIcon.textContent = '❌'; stockText.textContent = 'Producto agotado.'; stockBar.style.background = '#fee2e2'; pricePreview.classList.add('warning'); }
        else if (!mlStock && available <= LOW_STOCK_THRESHOLD) { stockIcon.textContent = '⚠️'; stockText.textContent = `¡Últimas ${available} unidades!`; stockBar.style.background = '#fef3c7'; pricePreview.classList.remove('warning'); }
        else { stockIcon.textContent = '✅'; stockText.textContent = mlStock ? 'Disponible como materia prima.' : 'Stock suficiente'; stockBar.style.background = '#dcfce7'; pricePreview.classList.remove('warning'); }
    } else {
        stockQty.textContent = '?'; maxQtyLabel.textContent = '∞'; qtyInput.max = 999;
        stockIcon.textContent = 'ℹ️'; stockText.textContent = 'Sin registro en inventario.';
        stockBar.style.background = '#f0f9ff'; pricePreview.classList.remove('warning');
    }
    const variantGroup = document.getElementById('variantGroup');
    const variantSelect = document.getElementById('modalVariantSelect');
    const salePrice = getProductSalePrice(product);
    variantSelect.innerHTML = '';
    if (product.variantes && product.variantes.length > 0) {
        variantGroup.style.display = 'block';
        if (salePrice > 0) {
            const opt = document.createElement('option');
            opt.value = 'base';
            opt.textContent = `Tamaño Único / Base (₡${formatMoney(salePrice)})`;
            opt.dataset.price = salePrice;
            opt.dataset.ml = parseMilliliters(product.nombre);
            variantSelect.appendChild(opt);
        }
        product.variantes.forEach(v => {
            const opt = document.createElement('option');
            opt.value = v.nombre;
            opt.textContent = `${v.nombre} - ₡${formatMoney(v.precio)}`;
            opt.dataset.price = v.precio;
            opt.dataset.ml = getItemMl(product, null, v);
            if (v.envaseId || v.envaseStockId) opt.dataset.envaseId = v.envaseId || v.envaseStockId;
            if (v.costoEnvase !== undefined || v.envaseCosto !== undefined) opt.dataset.envaseCost = v.costoEnvase ?? v.envaseCosto;
            variantSelect.appendChild(opt);
        });
        variantSelect.selectedIndex = 0;
    } else { variantGroup.style.display = 'none'; }
    updateModalPricePreview();
    document.getElementById('productModal').classList.add('active');
}

function validateQuantity() {
    const qtyInput = document.getElementById('modalQuantity');
    const maxQty = parseInt(qtyInput.max) || 999;
    const qty = parseInt(qtyInput.value) || 1;
    if (qty > maxQty) { qtyInput.value = maxQty; alert(`⚠️ Stock máximo: ${maxQty} unidades`); }
    if (qty < 1) qtyInput.value = 1;
    updateModalPricePreview();
}

function closeProductModal() { document.getElementById('productModal').classList.remove('active'); }

function getSelectedBasePrice(product) {
    const variantSelect = document.getElementById('modalVariantSelect');
    if (variantSelect && variantSelect.style.display !== 'none' && variantSelect.value !== 'base') {
        return parseFloat(variantSelect.options[variantSelect.selectedIndex]?.dataset.price) || product.precioBase;
    }
    return getProductSalePrice(product);
}

function updateModalPricePreview() {
    const productId = document.getElementById('modalProductId').value;
    const product = allProducts.find(p => p.id === productId);
    if (!product) return;
    const basePrice = getSelectedBasePrice(product);
    const qty = parseInt(document.getElementById('modalQuantity').value) || 1;
    const discountInput = document.getElementById('modalDiscount');
    const discountColones = parseFloat(discountInput.value) || 0;
    const totalBase = basePrice * qty;
    if (discountColones > totalBase) {
        discountInput.value = totalBase;
        alert(`⚠️ El descuento no puede ser mayor al total (₡${formatMoney(totalBase)})`);
        return updateModalPricePreview();
    }
    const discountPercent = totalBase > 0 ? (discountColones / totalBase) * 100 : 0;
    const totalFinal = Math.max(0, totalBase - discountColones);
    document.getElementById('modalOriginalPrice').textContent = `₡${formatMoney(basePrice)} c/u`;
    document.getElementById('modalFinalPrice').textContent = `₡${formatMoney(totalFinal)}`;
    const percentLabel = document.getElementById('discountPercentLabel');
    if (discountColones > 0) { percentLabel.textContent = `Equivale a ${discountPercent.toFixed(1)}% de descuento (-₡${formatMoney(discountColones)})`; percentLabel.style.color = 'var(--success)'; }
    else { percentLabel.textContent = 'Sin descuento'; percentLabel.style.color = 'var(--text-light)'; }
    discountInput.dataset.percent = discountPercent.toFixed(2);
}

function confirmAddToCart() {
    const productIdEl = document.getElementById('modalProductId');
    const productId = productIdEl ? productIdEl.value : '';
    const product = allProducts.find(p => String(p.id) === String(productId));
    if (!product) {
        alert('⚠️ Producto no encontrado.');
        return;
    }

    const stock = getStockForProduct(product);

    let basePrice = getProductSalePrice(product);
    let variantName = '';
    let selectedOpt = null;
    const variantSelect = document.getElementById('modalVariantSelect');
    const variantGroup = document.getElementById('variantGroup');
    const isVariantVisible = variantGroup
        ? variantGroup.style.display !== 'none'
        : (variantSelect && variantSelect.style.display !== 'none');

    if (variantSelect && isVariantVisible && variantSelect.value && variantSelect.value !== 'base') {
        selectedOpt = variantSelect.options[variantSelect.selectedIndex];
        basePrice = parseFloat(selectedOpt?.dataset?.price) || basePrice;
        variantName = variantSelect.value;
    }

    const qtyInput = document.getElementById('modalQuantity');
    const qty = Math.max(1, parseInt(qtyInput?.value, 10) || 1);
    const variant = getVariantByValue(product, variantName);
    const contenidoMl = Math.max(0, parseFloat(selectedOpt?.dataset?.ml) || getItemMl(product, null, variant));
    const envaseConfig = getPackagingConfig(product, null, variant);
    const inventoryMode = getInventoryMode(product, stock, { contenidoMl });
    const availableBase = getStockBaseQuantity(stock);
    if (stock && availableBase <= 0) {
        alert('❌ Producto agotado.');
        return;
    }

    const discountInput = document.getElementById('modalDiscount');
    const descuentoColones = Math.max(0, parseFloat(discountInput?.value) || 0);
    const totalBase = basePrice * qty;

    if (descuentoColones > totalBase) {
        alert(`⚠️ El descuento (₡${formatMoney(descuentoColones)}) no puede ser mayor al total (₡${formatMoney(totalBase)}).`);
        return;
    }

    const discountPercent = totalBase > 0
        ? (parseFloat(discountInput?.dataset?.percent) || ((descuentoColones / totalBase) * 100))
        : 0;

    const currentInCart = cart
        .filter(item => String(item.id) === String(product.id) && (!variantName || String(item.nombre).includes(variantName)))
        .reduce((sum, item) => sum + (parseInt(item.cantidad, 10) || 0), 0);

    const totalRequested = currentInCart + qty;
    const alreadyMl = cart.filter(item => String(item.id) === String(product.id) && (!variantName || String(item.nombre).includes(variantName)))
        .reduce((sum, item) => sum + ((parseFloat(item.contenidoMl) || contenidoMl || 0) * (parseInt(item.cantidad, 10) || 0)), 0);
    const requestedBase = inventoryMode === 'ml' ? (qty * contenidoMl + alreadyMl) : totalRequested;
    if (stock && requestedBase > availableBase) {
        const unitLabel = inventoryMode === 'ml' ? 'ml' : 'unidades';
        alert(`⚠️ Stock insuficiente.\nDisponible: ${formatMoney(availableBase)} ${unitLabel}\nSolicitado: ${formatMoney(requestedBase)} ${unitLabel}`);
        return;
    }

    const totalFinal = Math.max(0, totalBase - descuentoColones);
    const finalPriceUnit = Math.round((totalFinal / qty) * 100) / 100;
    const baseDescription = buildProductDescription(product.nombre, product.nombreOriginal);
    const displayName = variantName ? `${product.nombre} (${variantName})` : product.nombre;
    const nombreOriginal = variantName
        ? `${product.nombreOriginal || product.nombre} (${variantName})`
        : (product.nombreOriginal || product.nombre);
    const descripcion = variantName ? `${baseDescription} (${variantName})` : baseDescription;

    const replacement = {
        id: String(product.id), nombre: displayName, nombreOriginal, descripcion,
        precioUnitario: basePrice, descuentoColones, descuentoPct: discountPercent,
        precioFinalUnitario: finalPriceUnit, cantidad: qty, stockId: stock ? stock.id : null,
        contenidoMl: contenidoMl || 0,
        envaseStockId: envaseConfig.stockId || null,
        costoEnvase: envaseConfig.costoUnitario || 0,
        cantidadEnvases: envaseConfig.cantidad || 1
    };

    if (editingCartIndex >= 0 && cart[editingCartIndex]) {
        cart[editingCartIndex] = replacement;
        editingCartIndex = -1;
        closeProductModal();
        renderCart();
        return;
    }

    const existingIndex = cart.findIndex(
        item => String(item.id) === String(product.id) &&
            item.nombre === displayName &&
            Number(item.precioFinalUnitario) === Number(finalPriceUnit) &&
            Number(item.descuentoColones || 0) === Number(descuentoColones)
    );

    if (existingIndex !== -1) {
        cart[existingIndex].cantidad = (parseInt(cart[existingIndex].cantidad, 10) || 0) + qty;
    } else {
        cart.push(replacement);
    }

    closeProductModal();
    renderCart();
}

function updateCartBadge() {
    const badge = document.getElementById('cartBadge');
    if (!badge) return;
    const totalItems = cart.reduce((sum, item) => sum + item.cantidad, 0);
    if (totalItems > 0) { badge.textContent = totalItems; badge.style.display = 'inline-block'; }
    else { badge.style.display = 'none'; }
}

function renderCart() {
    const container = document.getElementById('cartItems');
    if (!container) return;
    if (cart.length === 0) {
        container.innerHTML = '<div style="text-align: center; color: var(--text-light); padding: 40px 20px; font-size: 0.9rem;">Carrito vacío.<br>Agregue productos o escanee un código.</div>';
        updateTotals(); updateCartBadge(); renderMobileCartModal(); return;
    }
    container.innerHTML = cart.map((item, index) => {
        const product = allProducts.find(p => p.id === item.id);
        const stock = product ? getStockForProduct(product) : null;
        const stockWarning = stock && item.cantidad >= stock.cantidad ? '<div class="cart-item-stock-warning">⚠️ Últimas unidades</div>' : '';
        return `
        <div class="cart-item">
            <div class="cart-item-info">
                <div class="cart-item-name">${item.nombre}</div>
                ${item.descuentoColones > 0 ? `<div class="cart-item-discount">🏷️ -₡${formatMoney(item.descuentoColones)} desc. (${Number(item.descuentoPct || 0).toFixed(1)}%)</div>` : ''}
                <div class="cart-item-price">₡${formatMoney(item.precioFinalUnitario)} c/u</div>
                ${stockWarning}
            </div>
            <div class="cart-item-controls">
                <button class="qty-btn" onclick="updateCartItemQty(${index}, -1)">-</button>
                <span class="qty-display">${item.cantidad}</span>
                <button class="qty-btn" onclick="updateCartItemQty(${index}, 1)" ${stock && item.cantidad >= stock.cantidad ? 'disabled' : ''}>+</button>
                <span class="remove-btn" onclick="removeFromCart(${index})">&times;</span>
            </div>
        </div>`;
    }).join('');
    updateTotals(); updateCartBadge(); renderMobileCartModal();
}

function updateCartItemQty(index, change) {
    const item = cart[index]; if (!item) return;
    const product = allProducts.find(p => p.id === item.id);
    const stock = product ? getStockForProduct(product) : null;
    const newQty = item.cantidad + change;
    if (stock && newQty > stock.cantidad) { alert(`⚠️ Stock máximo: ${stock.cantidad} unidades`); return; }
    if (newQty <= 0) cart.splice(index, 1); else item.cantidad = newQty;
    renderCart();
}

function removeFromCart(index) { cart.splice(index, 1); renderCart(); }

function clearCart() {
    if (cart.length === 0) return;
    if (confirm('¿Limpiar el carrito?')) { cart = []; renderCart(); }
}

function getShippingTotals() {
    const transportInput = document.getElementById('transportCost');
    const discountInput = document.getElementById('shippingDiscountInput');
    const gross = requiresShipping ? (parseFloat(transportInput?.value) || 0) : 0;
    let discount = requiresShipping ? Math.max(0, parseFloat(discountInput?.value) || 0) : 0;
    if (discount > gross) discount = gross;
    return { gross, discount, net: Math.max(0, gross - discount) };
}

function updateTotals() {
    const transportInput = document.getElementById('transportCost');
    transportCost = parseFloat(transportInput?.value) || 0;
    const totalConIva = cart.reduce((sum, item) => sum + (item.precioFinalUnitario * item.cantidad), 0);
    const subtotalReal = totalConIva / 1.13;
    const ivaReal = totalConIva - subtotalReal;
    // ✅ Redondeo controlado: subtotal + IVA = total exacto (sin céntimos fantasma)
    const subtotalRedondeado = Math.round(subtotalReal * 100) / 100;
    const ivaAjustado = Math.round((totalConIva - subtotalRedondeado) * 100) / 100;
    const productsTotal = subtotalRedondeado + ivaAjustado;
    const ship = getShippingTotals();
    shippingDiscount = ship.discount;
    const finalTotal = productsTotal + ship.net;
    currentSubtotal = subtotalRedondeado;
    currentIva = ivaAjustado;
    currentTotal = finalTotal;
    document.getElementById('subtotalAmount').textContent = `₡${formatMoney(subtotalRedondeado)}`;
    document.getElementById('taxAmount').textContent = `₡${formatMoney(ivaAjustado)}`;
    document.getElementById('productsTotal').textContent = `₡${formatMoney(productsTotal)}`;
    const transportRow = document.getElementById('transportRow');
    if (transportRow) {
        if (ship.gross > 0) {
            transportRow.style.display = 'flex';
            document.getElementById('transportAmount').textContent =
                ship.discount > 0 ? `₡${formatMoney(ship.net)} (desc. envío -₡${formatMoney(ship.discount)})` : `₡${formatMoney(ship.net)}`;
        } else { transportRow.style.display = 'none'; }
    }
    document.getElementById('totalAmount').textContent = `₡${formatMoney(finalTotal)}`;
}

function triggerTicketPrint() {
    const ticketEl = document.getElementById('ticket-print');
    if (!ticketEl) {
        window.print();
        return;
    }

    ticketEl.classList.add('is-printing-mobile');
    ticketEl.style.display = 'block';

    const cleanup = () => {
        ticketEl.classList.remove('is-printing-mobile');
        ticketEl.style.display = '';
        window.removeEventListener('afterprint', cleanup);
    };

    window.addEventListener('afterprint', cleanup);

    setTimeout(() => {
        try {
            window.print();
        } catch (err) {
            console.error('Error al invocar window.print():', err);
            alert('No se pudo abrir el diálogo de impresión en este dispositivo.');
        } finally {
            setTimeout(cleanup, 1200);
        }
    }, 120);
}

// ==========================================
// GUARDAR FACTURA
// ✅ Consentimiento NO bloqueante: se anota si ya existía
// ==========================================
async function saveInvoice() {
    if (cart.length === 0) { alert('El carrito está vacío'); return; }
    if (!currentClient) { alert('Seleccione un cliente'); return; }
    if (currentClient && currentClient.creditoBloqueado === true) {
        const motivoTxt = currentClient.motivoBloqueo ? `\nMotivo: ${currentClient.motivoBloqueo}` : '';
        const continuar = confirm(
            `🔒 ADVERTENCIA: ${currentClient.nombre || 'Este cliente'} tiene el CRÉDITO BLOQUEADO.${motivoTxt}\n\n` +
            `¿Desea continuar de todas formas con esta factura?`
        );
        if (!continuar) return;
    }

    let consentNote = null;
    if (currentClient && currentClient.id && currentClient.id !== 'contado') {
        const c = currentClient.consentimientoMora;
        if (c && c.aceptado === true && c.version === MORA_POLICY.version) {
            consentNote = { aceptado: true, version: c.version, fecha: c.fechaLocal, canal: c.canal || 'sistema' };
        }
    }

    if (currentEditingInvoice) { await updateExistingInvoice(); return; }
    try {
        savedInvoiceForPreview = null;
        await db.runTransaction(async (transaction) => {
            const stockGroups = new Map();
            for (const item of cart) {
                const product = allProducts.find(p => String(p.id) === String(item.id));
                if (!product) throw new Error(`Producto no encontrado: ${item.nombre}`);
                const stockId = getStockDocId(product);
                if (!stockGroups.has(stockId)) {
                    const stockRef = db.collection('stock').doc(stockId);
                    const stockDoc = await transaction.get(stockRef);
                    stockGroups.set(stockId, { stockId, product, stockRef, stockDoc, items: [], totalBase: 0 });
                }
                const group = stockGroups.get(stockId);
                group.items.push({ product, item });
                group.totalBase += getItemConsumption(item, product).quantity;

                const packaging = getPackagingConfig(product, item);
                if (packaging.stockId) {
                    if (!stockGroups.has(packaging.stockId)) {
                        const packagingRef = db.collection('stock').doc(packaging.stockId);
                        const packagingDoc = await transaction.get(packagingRef);
                        stockGroups.set(packaging.stockId, {
                            stockId: packaging.stockId, product: { id: packaging.stockId, nombre: `Envase ${packaging.stockId}`, categoria: 'Envases' },
                            stockRef: packagingRef, stockDoc: packagingDoc, items: [], totalBase: 0, isPackaging: true
                        });
                    }
                    const packagingGroup = stockGroups.get(packaging.stockId);
                    packagingGroup.totalBase += (parseFloat(item.cantidad) || 0) * packaging.cantidad;
                    packagingGroup.items.push({ product, item, packaging });
                }
            }
            for (const group of stockGroups.values()) {
                const stockData = group.stockDoc.exists ? group.stockDoc.data() : {};
                const currentStock = group.isPackaging
                    ? (parseFloat(stockData.cantidad) || 0)
                    : getStockBaseQuantity(stockData);
                if (group.totalBase > currentStock + 0.000001) {
                    const unit = group.isPackaging ? 'unidades' : (stockData.unidadBase === 'ml' ? 'ml' : 'unidades');
                    throw new Error(`Stock insuficiente para "${group.product.nombre}": necesita ${formatMoney(group.totalBase)} ${unit}, disponible ${formatMoney(currentStock)} ${unit}`);
                }
            }
            const shipSave = getShippingTotals();
            const effectiveTransport = requiresShipping ? shipSave.net : 0;
            const invoiceItems = cart.map(item => {
                const product = allProducts.find(p => String(p.id) === String(item.id));
                const stock = getStockForProduct(product);
                const consumption = getItemConsumption(item, product);
                const mlCost = parseFloat(stock?.costoPorUnidadBase) || (stock?.unidadBase === 'ml' ? parseFloat(stock?.costoUnitario) || 0 : 0);
                const envase = getPackagingConfig(product, item);
                const envaseStock = envase.stockId ? allStock.get(String(envase.stockId).toLowerCase()) : null;
                const envaseCost = envase.costoUnitario || parseFloat(envaseStock?.costoUnitario) || 0;
                const computedCost = consumption.mode === 'ml'
                    ? (consumption.perSale * mlCost) + (envase.cantidad * envaseCost)
                    : (parseFloat(stock?.costoUnitario) || 0) + (envase.cantidad * envaseCost);
                return {
                    ...item,
                    consumoBase: consumption.quantity,
                    unidadConsumo: consumption.unit,
                    costoMateriaPrimaUnitario: consumption.mode === 'ml' ? consumption.perSale * mlCost : (parseFloat(stock?.costoUnitario) || 0),
                    costoEnvaseUnitario: envase.cantidad * envaseCost,
                    costoUnitario: parseFloat(item.costoUnitario) || computedCost
                };
            });
            const invoiceRef = db.collection('facturas').doc();
            const invoiceData = {
                numero: currentInvoiceNumber,
                fecha: firebase.firestore.FieldValue.serverTimestamp(),
                clienteId: currentClient ? currentClient.id : 'contado',
                clienteNombre: currentClient ? currentClient.nombre : 'Cliente Contado',
                clienteTelefono: currentClient ? currentClient.telefono : '',
                clienteDireccion: requiresShipping && currentClient ? (currentClient.direccion || '') : '',
                clienteProvincia: requiresShipping && currentClient ? (currentClient.provincia || '') : '',
                clienteCanton: requiresShipping && currentClient ? (currentClient.canton || '') : '',
                clienteDistrito: requiresShipping && currentClient ? (currentClient.distrito || '') : '',
                requiereEnvio: requiresShipping,
                items: invoiceItems,
                subtotal: currentSubtotal,
                impuesto: currentIva,
                transporte: effectiveTransport,
                descuentoEnvio: requiresShipping ? shipSave.discount : 0,
                total: currentTotal,
                abonos: [],
                estado: 'pagada',
                consentimientoMora: consentNote || null
            };
            transaction.set(invoiceRef, invoiceData);
            savedInvoiceForPreview = { ...invoiceData, id: invoiceRef.id, fecha: new Date(), abonos: [] };
            for (const group of stockGroups.values()) {
                const currentStockData = group.stockDoc.exists ? group.stockDoc.data() : {};
                const currentStock = group.isPackaging ? (parseFloat(currentStockData.cantidad) || 0) : getStockBaseQuantity(currentStockData);
                const newCantidad = Math.max(0, currentStock - group.totalBase);
                const stockUpdate = group.isPackaging || (currentStockData.unidadBase !== 'ml' && currentStockData.tipoInventario !== 'materia_prima')
                    ? { cantidad: newCantidad }
                    : { cantidad: newCantidad, cantidadBase: newCantidad, unidadBase: 'ml', tipoInventario: 'materia_prima' };
                transaction.set(group.stockRef, { ...currentStockData, ...stockUpdate, id: group.stockId, nombre: currentStockData.nombre || group.product.nombre, ultimaActualizacion: new Date().toISOString() }, { merge: true });
                for (const { product, item } of group.items) {
                    const movementRef = db.collection('stock_movements').doc();
                    transaction.set(movementRef, {
                        productId: product.id, productName: product.nombre, type: 'salida',
                        quantity: group.isPackaging ? ((parseFloat(item.cantidad) || 0) * (item.packaging?.cantidad || 1)) : getItemConsumption(item, product).quantity,
                        unidad: group.isPackaging ? 'unidad' : getItemConsumption(item, product).unit, reference: currentInvoiceNumber,
                        notes: `${group.isPackaging ? 'Consumo de envase' : 'Consumo de materia prima'} - Venta a ${currentClient.nombre || 'Cliente Contado'}`,
                        precioVenta: item.precioFinalUnitario,
                        fecha: firebase.firestore.FieldValue.serverTimestamp(),
                        fechaLocal: new Date().toISOString()
                    });
                }
            }
        });
        await showSavedInvoicePreview(savedInvoiceForPreview);
        alert('✅ Factura guardada y stock actualizado');
        cart = []; renderCart();
        document.getElementById('transportCost').value = '';
        resetShippingControls();
        currentInvoiceNumber = generateInvoiceNumber();
        document.getElementById('invoiceNumber').textContent = currentInvoiceNumber;
        await loadStock();
        filterProducts(document.getElementById('productSearch')?.value || '');
        checkLowStockAlerts();
    } catch (error) {
        console.error("Error guardando factura:", error);
        if (error.message.includes('Stock insuficiente')) alert('⚠️ ' + error.message);
        else alert('Error al guardar: ' + error.message);
    }
}

async function updateExistingInvoice() {
    const original = currentEditingInvoice;
    if (!original || !original.id) return;
    const originalItems = Array.isArray(original.items) ? original.items : [];
    const oldByStock = new Map();
    const newByStock = new Map();
    const addQuantities = (target, items) => items.forEach(item => {
        const product = allProducts.find(p => String(p.id) === String(item.id));
        const stockId = item.stockId || (product ? getStockDocId(product) : '');
        if (!stockId) throw new Error(`No se encontró el inventario de "${item.nombre || item.id}"`);
        target.set(stockId, (target.get(stockId) || 0) + getItemConsumption(item, product).quantity);
        const packaging = getPackagingConfig(product, item);
        if (packaging.stockId) target.set(packaging.stockId, (target.get(packaging.stockId) || 0) + ((parseFloat(item.cantidad) || 0) * packaging.cantidad));
    });
    try {
        addQuantities(oldByStock, originalItems);
        addQuantities(newByStock, cart);
        const allStockIds = new Set([...oldByStock.keys(), ...newByStock.keys()]);
        const shipSave = getShippingTotals();
        const effectiveTransport = requiresShipping ? shipSave.net : 0;
        const invoiceItems = cart.map(item => {
            const product = allProducts.find(p => String(p.id) === String(item.id));
            const stock = getStockForProduct(product);
            return { ...item, costoUnitario: parseFloat(item.costoUnitario) || parseFloat(stock?.costoUnitario) || 0 };
        });
        const totalPaid = (original.abonos || []).reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
        await db.runTransaction(async transaction => {
            const stockDocs = new Map();
            for (const stockId of allStockIds) {
                const ref = db.collection('stock').doc(stockId);
                stockDocs.set(stockId, { ref, doc: await transaction.get(ref) });
            }
            for (const stockId of allStockIds) {
                const entry = stockDocs.get(stockId);
                const stockData = entry.doc.exists ? entry.doc.data() : {};
                const isMl = stockData.unidadBase === 'ml' || stockData.tipoInventario === 'materia_prima';
                const currentStock = isMl ? getStockBaseQuantity(stockData) : (parseInt(stockData.cantidad) || 0);
                const delta = (newByStock.get(stockId) || 0) - (oldByStock.get(stockId) || 0);
                if (delta > 0 && currentStock < delta) {
                    const product = allProducts.find(p => getStockDocId(p) === stockId);
                    throw new Error(`Stock insuficiente para "${product?.nombre || stockId}": necesita ${delta}, disponible ${currentStock}`);
                }
                transaction.set(entry.ref, { ...stockData, id: stockId, cantidad: Math.max(0, currentStock - delta), ...(isMl ? { cantidadBase: Math.max(0, currentStock - delta), unidadBase: 'ml', tipoInventario: 'materia_prima' } : {}), ultimaActualizacion: new Date().toISOString() }, { merge: true });
            }
            transaction.update(db.collection('facturas').doc(original.id), {
                clienteId: currentClient.id || original.clienteId || 'contado',
                clienteNombre: currentClient.nombre || original.clienteNombre || 'Cliente Contado',
                clienteTelefono: currentClient.telefono || original.clienteTelefono || '',
                clienteDireccion: requiresShipping ? (currentClient.direccion || '') : '',
                clienteProvincia: requiresShipping ? (currentClient.provincia || '') : '',
                clienteCanton: requiresShipping ? (currentClient.canton || '') : '',
                clienteDistrito: requiresShipping ? (currentClient.distrito || '') : '',
                requiereEnvio: requiresShipping, items: invoiceItems,
                subtotal: currentSubtotal, impuesto: currentIva,
                transporte: effectiveTransport,
                descuentoEnvio: requiresShipping ? shipSave.discount : 0,
                total: currentTotal,
                estado: totalPaid >= currentTotal && currentTotal > 0 ? 'pagada' : (totalPaid > 0 ? 'parcial' : 'pendiente'),
                fechaActualizacion: firebase.firestore.FieldValue.serverTimestamp()
            });
            for (const stockId of allStockIds) {
                const delta = (newByStock.get(stockId) || 0) - (oldByStock.get(stockId) || 0);
                if (!delta) continue;
                const product = allProducts.find(p => getStockDocId(p) === stockId);
                const movementRef = db.collection('stock_movements').doc();
                transaction.set(movementRef, {
                    productId: product?.id || stockId, productName: product?.nombre || stockId,
                    type: delta > 0 ? 'salida_ajuste_factura' : 'entrada_ajuste_factura',
                    quantity: Math.abs(delta), reference: original.numero || currentInvoiceNumber,
                    invoiceId: original.id,
                    notes: `Ajuste por edición de factura para ${currentClient.nombre || 'Cliente Contado'}`,
                    fecha: firebase.firestore.FieldValue.serverTimestamp(), fechaLocal: new Date().toISOString()
                });
            }
        });
        alert('✅ Factura actualizada y stock ajustado correctamente');
        currentEditingInvoice = null; cart = []; renderCart();
        document.getElementById('transportCost').value = ''; resetShippingControls();
        currentInvoiceNumber = generateInvoiceNumber();
        document.getElementById('invoiceNumber').textContent = currentInvoiceNumber;
        await loadStock(); filterProducts(document.getElementById('productSearch')?.value || ''); checkLowStockAlerts();
    } catch (error) {
        console.error('Error actualizando factura:', error);
        alert(error.message.includes('Stock insuficiente') ? '⚠️ ' + error.message : 'Error al actualizar: ' + error.message);
    }
}

// ==========================================
// INVENTARIO
// ==========================================
function renderInventoryTable(filter = currentInventoryFilter, searchQuery = '') {
    const tbody = document.getElementById('inventoryTableBody');
    if (!tbody) return;
    const q = (searchQuery || '').toLowerCase();
    let totalProducts = 0, inStock = 0, lowStock = 0, outOfStock = 0;
    const rows = [];
    allProducts.forEach(p => {
        const stock = getStockForProduct(p);
        const isMlStock = stock?.unidadBase === 'ml' || stock?.tipoInventario === 'materia_prima';
        const stockQty = stock ? getStockBaseQuantity(stock) : 0;
        const stockStatus = getStockStatus(stock);
        totalProducts++;
        if (stockQty <= 0) outOfStock++;
        else if (stockQty <= LOW_STOCK_THRESHOLD) lowStock++;
        else inStock++;
        if (filter === 'ok' && stockStatus.status !== 'ok') return;
        if (filter === 'low' && stockStatus.status !== 'low') return;
        if (filter === 'out' && stockStatus.status !== 'out') return;
        if (q && !(p.nombre || '').toLowerCase().includes(q) && !(p.categoria || '').toLowerCase().includes(q)) return;
        const stockCellClass = stockStatus.status === 'ok' ? 'ok' : (stockStatus.status === 'low' ? 'low' : 'out');
        const lastPurchase = stock && stock.ultimaCompra ? new Date(stock.ultimaCompra).toLocaleDateString('es-CR') : '-';
        rows.push(`
            <tr>
                <td><strong>${p.nombre}</strong><br><small style="color: #999;">ID: ${p.id}</small></td>
                <td>${p.categoria}</td>
                <td>₡${formatMoney(getProductSalePrice(p))}</td>
                <td class="stock-cell ${stockCellClass}">${formatMoney(stockQty)} ${isMlStock ? 'ml' : ''} ${stockStatus.status === 'out' ? '❌' : (stockStatus.status === 'low' ? '⚠️' : '✅')}</td>
                <td>${stock ? `₡${formatMoney(isMlStock ? (stock.costoPorUnidadBase || stock.costoUnitario) : stock.costoUnitario)}${isMlStock ? ' / ml' : ''}` : '-'}</td>
                <td>${lastPurchase}</td>
                <td><button class="btn btn-info btn-sm" onclick="openInventoryEditModal('${p.id}')">✏️ Editar</button> <button class="btn btn-success btn-sm" onclick="openRestockModal('${p.id}')">📦 Reabastecer</button></td>
            </tr>`);
    });
    document.getElementById('invTotalProducts').textContent = totalProducts;
    document.getElementById('invInStock').textContent = inStock;
    document.getElementById('invLowStock').textContent = lowStock;
    document.getElementById('invOutOfStock').textContent = outOfStock;
    tbody.innerHTML = rows.length > 0 ? rows.join('') : '<tr><td colspan="7" style="text-align: center; padding: 20px; color: var(--text-light);">No hay productos.</td></tr>';
}

function filterInventory(filter, element) {
    currentInventoryFilter = filter;
    document.querySelectorAll('#view-inventory .filter-tab').forEach(tab => tab.classList.remove('active'));
    if (element) element.classList.add('active');
    renderInventoryTable(filter, document.getElementById('inventorySearch')?.value || '');
}

function filterInventoryTable(query) { renderInventoryTable(currentInventoryFilter, query); }

function openInventoryEditorFromSearch() {
    const query = (document.getElementById('inventorySearch')?.value || '').trim().toLowerCase();
    if (!query) {
        alert('Busque primero un producto por nombre o categoría.');
        document.getElementById('inventorySearch')?.focus();
        return;
    }
    const product = allProducts.find(p => String(p.id).toLowerCase() === query || (p.nombre || '').toLowerCase().includes(query));
    if (!product) { alert(`No se encontró un producto para: ${query}`); return; }
    openInventoryEditModal(product.id);
}

function openInventoryEditModal(productId) {
    const product = allProducts.find(p => String(p.id) === String(productId));
    if (!product) { alert('Producto no encontrado.'); return; }
    const stock = getStockForProduct(product);
    document.getElementById('inventoryEditProductId').value = product.id;
    document.getElementById('inventoryEditProductName').textContent = buildProductDescription(product.nombre, product.nombreOriginal);
    document.getElementById('inventoryEditProductIdLabel').textContent = `ID: ${product.id}`;
    document.getElementById('inventoryEditQuantity').value = Math.max(0, parseInt(stock?.cantidad) || 0);
    document.getElementById('inventoryEditCost').value = Math.max(0, parseFloat(stock?.costoUnitario) || 0);
    document.getElementById('inventoryEditSalePrice').value = Math.max(0, parseFloat(stock?.precioVenta) || 0);
    document.getElementById('inventoryEditNote').value = '';
    document.getElementById('inventoryEditModal').classList.add('active');
}

function closeInventoryEditModal() {
    document.getElementById('inventoryEditModal')?.classList.remove('active');
}

async function saveInventoryEdit() {
    const productId = document.getElementById('inventoryEditProductId')?.value;
    const product = allProducts.find(p => String(p.id) === String(productId));
    if (!product) { alert('Producto no encontrado.'); return; }
    const quantity = parseFloat(document.getElementById('inventoryEditQuantity').value);
    const cost = parseFloat(document.getElementById('inventoryEditCost').value) || 0;
    const salePrice = parseFloat(document.getElementById('inventoryEditSalePrice').value) || 0;
    const note = document.getElementById('inventoryEditNote').value.trim();
    const existingStock = getStockForProduct(product);
    const isMl = existingStock?.unidadBase === 'ml' || existingStock?.tipoInventario === 'materia_prima' || product.unidadBase === 'ml' || product.inventarioPorMl === true;
    if (!Number.isFinite(quantity) || quantity < 0) { alert('La cantidad debe ser igual o mayor que 0.'); return; }
    if (cost < 0 || salePrice < 0) { alert('Los montos no pueden ser negativos.'); return; }
    try {
        const stockId = getStockDocId(product);
        await db.runTransaction(async transaction => {
            const stockRef = db.collection('stock').doc(stockId);
            const stockDoc = await transaction.get(stockRef);
            const oldData = stockDoc.exists ? stockDoc.data() : {};
            const previousQuantity = isMl ? getStockBaseQuantity(oldData) : (parseFloat(oldData.cantidad) || 0);
            const data = {
                ...oldData,
                id: stockId,
                nombre: oldData.nombre || product.nombre,
                categoria: oldData.categoria || product.categoria,
                cantidad: quantity,
                ...(isMl ? { cantidadBase: quantity, unidadBase: 'ml', tipoInventario: 'materia_prima', costoPorUnidadBase: cost, costoTotalDisponible: quantity * cost } : {}),
                costoUnitario: cost,
                precioVenta: salePrice,
                ultimaActualizacion: new Date().toISOString()
            };
            transaction.set(stockRef, data, { merge: true });
            const movementRef = db.collection('stock_movements').doc();
            transaction.set(movementRef, {
                productId: product.id,
                productName: product.nombre,
                type: 'ajuste_inventario',
                quantity: Math.abs(quantity - previousQuantity), unidad: isMl ? 'ml' : 'unidad',
                cantidadAnterior: previousQuantity,
                cantidadNueva: quantity,
                referencia: 'Edición manual de inventario',
                reference: 'Edición manual de inventario',
                costoUnitario: cost,
                precioVenta: salePrice,
                notes: note || 'Actualización manual de cantidad, costo o precio',
                fecha: firebase.firestore.FieldValue.serverTimestamp(),
                fechaLocal: new Date().toISOString()
            });
        });
        closeInventoryEditModal();
        await loadStock();
        renderInventoryTable(currentInventoryFilter, document.getElementById('inventorySearch')?.value || '');
        filterProducts(document.getElementById('productSearch')?.value || '');
        checkLowStockAlerts();
        if (document.getElementById('view-inventory')?.style.display !== 'none') await loadStockMovements();
        alert(`✅ Inventario actualizado: ${product.nombre}`);
    } catch (error) {
        console.error('Error editando inventario:', error);
        alert('No se pudo guardar el inventario: ' + error.message);
    }
}

function openRestockModal(productId) {
    const product = allProducts.find(p => p.id === productId);
    if (!product) return;
    const stock = getStockForProduct(product);
    document.getElementById('restockProductId').value = productId;
    document.getElementById('restockProductName').textContent = product.nombre;
    document.getElementById('restockCurrentStock').textContent = stock ? formatMoney(getStockBaseQuantity(stock)) : 0;
    const currentUnit = document.getElementById('restockCurrentStockUnit');
    if (currentUnit) currentUnit.textContent = stock?.unidadBase === 'ml' ? 'ml' : 'unidades';
    document.getElementById('restockQuantity').value = 1;
    document.getElementById('restockContentMl').value = parseMilliliters(product.nombre) || 0;
    document.getElementById('restockCost').value = stock ? stock.costoUnitario : '';
    document.getElementById('restockNote').value = '';
    document.getElementById('restockModal').classList.add('active');
}

function closeRestockModal() { document.getElementById('restockModal').classList.remove('active'); }

async function confirmRestock() {
    const productId = document.getElementById('restockProductId').value;
    const product = allProducts.find(p => p.id === productId);
    if (!product) return;
    const quantity = parseInt(document.getElementById('restockQuantity').value) || 0;
    const contentMl = Math.max(0, parseFloat(document.getElementById('restockContentMl')?.value) || 0);
    const cost = parseFloat(document.getElementById('restockCost').value) || 0;
    const note = document.getElementById('restockNote').value.trim();
    if (quantity <= 0) { alert('Ingrese una cantidad válida'); return; }
    try {
        await db.runTransaction(async (transaction) => {
            const stockId = getStockDocId(product);
            const stockRef = db.collection('stock').doc(stockId);
            const stockDoc = await transaction.get(stockRef);
            let currentStock = 0, stockData = {};
            if (stockDoc.exists) { currentStock = stockDoc.data().cantidad || 0; stockData = stockDoc.data(); }
            else { stockData = { id: stockId, nombre: product.nombre, categoria: product.categoria, precioVenta: product.precioBase, ultimaCompra: '-' }; }
            const isMl = contentMl > 0;
            const incomingBase = isMl ? quantity * contentMl : quantity;
            const existingBase = isMl ? getStockBaseQuantity(stockData) : currentStock;
            const weighted = isMl ? getWeightedAverageCost(stockData, incomingBase, quantity * cost) : null;
            const newCantidad = existingBase + incomingBase;
            const today = new Date().toISOString().split('T')[0];
            transaction.set(stockRef, { ...stockData, id: stockId, nombre: stockData.nombre || product.nombre, cantidad: newCantidad, ...(isMl ? { cantidadBase: newCantidad, unidadBase: 'ml', tipoInventario: 'materia_prima', contenidoPorUnidad: contentMl, costoTotalDisponible: weighted.totalCost, costoPorUnidadBase: weighted.costPerBase } : {}), costoUnitario: cost > 0 ? cost : (stockData.costoUnitario || 0), ultimaActualizacion: new Date().toISOString(), ultimaCompra: today }, { merge: true });
            const movementRef = db.collection('stock_movements').doc();
            transaction.set(movementRef, {
                productId: product.id, productName: product.nombre, type: 'entrada', quantity: isMl ? incomingBase : quantity, unidad: isMl ? 'ml' : 'unidad', cantidadCompra: quantity, contenidoPorUnidad: contentMl,
                reference: 'Reabastecimiento manual', notes: note || 'Compra a proveedor',
                costoUnitario: cost,
                fecha: firebase.firestore.FieldValue.serverTimestamp(), fechaLocal: new Date().toISOString()
            });
        });
        alert(`✅ Stock actualizado: ${product.nombre}\n+${contentMl > 0 ? `${formatMoney(quantity * contentMl)} ml` : `${quantity} unidades`}`);
        closeRestockModal();
        await loadStock();
        renderInventoryTable(currentInventoryFilter, document.getElementById('inventorySearch')?.value || '');
        filterProducts(document.getElementById('productSearch')?.value || '');
        checkLowStockAlerts();
    } catch (error) {
        console.error("Error reabasteciendo:", error);
        alert('Error al actualizar el stock: ' + error.message);
    }
}

async function loadStockMovements() {
    try {
        const snapshot = await db.collection('stock_movements').orderBy('fecha', 'desc').limit(100).get();
        stockMovements = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        renderMovementsTable(currentMovementFilter);
    } catch (error) { console.error("Error cargando movimientos:", error); }
}

function renderMovementsTable(filter = currentMovementFilter) {
    const tbody = document.getElementById('movementsTableBody');
    if (!tbody) return;
    const filtered = filter === 'all' ? stockMovements : stockMovements.filter(m => m.type === filter);
    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 20px; color: var(--text-light);">No hay movimientos registrados</td></tr>';
        return;
    }
    tbody.innerHTML = filtered.map(m => {
        const dateObj = m.fecha?.toDate ? m.fecha.toDate() : new Date(m.fechaLocal);
        const dateStr = dateObj.toLocaleString('es-CR');
        const isAdjustment = String(m.type || '').startsWith('ajuste_');
        const typeIcon = isAdjustment ? '✏️' : (m.type === 'entrada' ? '📥' : '📤');
        const typeClass = isAdjustment ? 'color: var(--info);' : (m.type === 'entrada' ? 'color: var(--success);' : 'color: var(--danger);');
        const typeLabel = isAdjustment ? 'AJUSTE' : (m.type === 'entrada' ? 'ENTRADA' : 'SALIDA');
        return `
            <tr>
                <td style="padding: 10px;">${dateStr}</td>
                <td style="padding: 10px;"><strong>${m.productName}</strong><br><small style="color: #999;">ID: ${m.productId}</small></td>
                <td style="padding: 10px; ${typeClass} font-weight: 700;">${typeIcon} ${typeLabel}</td>
                <td style="padding: 10px; text-align: center; font-weight: 700;">${m.type === 'entrada' ? '+' : '-'}${m.quantity}</td>
                <td style="padding: 10px;">${m.reference || '-'}${m.notes ? `<br><small style="color: #999;">${m.notes}</small>` : ''}</td>
                <td style="padding: 10px; text-align: right;">${m.precioVenta ? `₡${formatMoney(m.precioVenta)}` : (m.costoUnitario ? `₡${formatMoney(m.costoUnitario)}` : '-')}</td>
            </tr>`;
    }).join('');
}

function filterMovements(filter, element) {
    currentMovementFilter = filter;
    const tabs = element?.parentElement?.querySelectorAll('.filter-tab');
    if (tabs) tabs.forEach(tab => tab.classList.remove('active'));
    if (element) element.classList.add('active');
    renderMovementsTable(filter);
}

// ==========================================
// REPORTES: VENTAS, PAGOS, COMPRAS Y UTILIDAD
// ==========================================
function reportDateValue(value) {
    if (!value) return null;
    if (value.toDate) return value.toDate();
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
}

function reportDateKey(value) {
    const date = reportDateValue(value);
    if (!date) return '';
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getInvoicePaidAmount(invoice) {
    const abonos = Array.isArray(invoice?.abonos) ? invoice.abonos : [];
    const paidByAbonos = abonos.reduce((sum, payment) => sum + (parseFloat(payment.monto) || 0), 0);
    // Compatibilidad con facturas históricas: las ventas guardadas como pagadas
    // antes de registrar abonos representan una venta cobrada de contado.
    if (paidByAbonos <= 0 && invoice?.estado === 'pagada') return Math.max(0, parseFloat(invoice.total) || 0);
    return Math.max(0, paidByAbonos);
}

function getReportCostForInvoice(invoice, movementCostMap) {
    const items = Array.isArray(invoice?.items) ? invoice.items : [];
    return items.reduce((sum, item) => {
        const qty = parseFloat(item.cantidad) || 0;
        let unitCost = parseFloat(item.costoUnitario) || 0;
        if (!unitCost) {
            const key = `${invoice.numero || ''}|${item.id || ''}`;
            unitCost = parseFloat(movementCostMap.get(key)) || 0;
        }
        if (!unitCost) {
            const product = allProducts.find(p => String(p.id) === String(item.id));
            unitCost = parseFloat(getStockForProduct(product)?.costoUnitario) || 0;
        }
        return sum + qty * unitCost;
    }, 0);
}

function initReportDates() {
    const start = document.getElementById('reportStartDate');
    const end = document.getElementById('reportEndDate');
    if (!start || !end) return;
    if (!start.value) {
        const now = new Date();
        start.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    }
    if (!end.value) end.value = reportDateKey(new Date());
}

function setReportMoney(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = `₡${formatMoney(value)}`;
}

async function loadReports() {
    const status = document.getElementById('reportStatus');
    const salesBody = document.getElementById('reportSalesBody');
    const purchasesBody = document.getElementById('reportPurchasesBody');
    if (!salesBody || !purchasesBody) return;
    initReportDates();
    const startValue = document.getElementById('reportStartDate')?.value;
    const endValue = document.getElementById('reportEndDate')?.value;
    if (!startValue || !endValue || startValue > endValue) {
        if (status) status.textContent = 'Seleccione un rango de fechas válido.';
        return;
    }
    if (status) status.textContent = 'Cargando información...';
    salesBody.innerHTML = '<tr><td colspan="8" class="report-empty">Cargando...</td></tr>';
    purchasesBody.innerHTML = '<tr><td colspan="5" class="report-empty">Cargando...</td></tr>';
    try {
        const [invoiceSnap, purchaseSnap, movementSnap] = await Promise.all([
            db.collection('facturas').get(),
            db.collection('ordenes_compra').get(),
            db.collection('stock_movements').where('type', '==', 'salida').get()
        ]);
        const movementCostMap = new Map();
        movementSnap.forEach(doc => {
            const m = doc.data();
            const key = `${m.reference || ''}|${m.productId || ''}`;
            const qty = parseFloat(m.quantity) || 0;
            const cost = parseFloat(m.costoUnitario) || 0;
            if (cost > 0 && (!movementCostMap.has(key) || qty > 0)) movementCostMap.set(key, cost);
        });
        const inRange = (value) => {
            const key = reportDateKey(value);
            return key && key >= startValue && key <= endValue;
        };
        const invoices = invoiceSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(invoice => inRange(invoice.fecha));
        const purchases = purchaseSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(order => order.estado === 'aprobada' && inRange(order.fecha || order.ultimaActualizacion));
        let sales = 0, collected = 0, pending = 0, cost = 0;
        const rows = invoices.map(invoice => {
            const total = Math.max(0, parseFloat(invoice.total) || 0);
            const paid = Math.min(total, getInvoicePaidAmount(invoice));
            const balance = Math.max(0, total - paid);
            const fullCost = getReportCostForInvoice(invoice, movementCostMap);
            const paidRatio = total > 0 ? paid / total : 0;
            const paidCost = fullCost * paidRatio;
            const profit = paid - paidCost;
            sales += total; collected += paid; pending += balance; cost += paidCost;
            const date = reportDateValue(invoice.fecha);
            return { invoice, total, paid, balance, paidCost, profit, date };
        }).sort((a, b) => (b.date || 0) - (a.date || 0));
        const purchaseTotal = purchases.reduce((sum, order) => sum + (parseFloat(order.total) || 0), 0);
        const profit = collected - cost;
        setReportMoney('repSales', sales);
        setReportMoney('repCollected', collected);
        setReportMoney('repPurchases', purchaseTotal);
        setReportMoney('repProfit', profit);
        setReportMoney('repPending', pending);
        setReportMoney('repCost', cost);
        const margin = collected > 0 ? (profit / collected) * 100 : 0;
        const marginEl = document.getElementById('repMargin');
        if (marginEl) marginEl.textContent = `${margin.toFixed(2)}%`;
        const countEl = document.getElementById('repInvoiceCount');
        if (countEl) countEl.textContent = invoices.length;
        salesBody.innerHTML = rows.length ? rows.map(({ invoice, total, paid, balance, paidCost, profit, date }) => `
            <tr><td>${date ? date.toLocaleDateString('es-CR') : '-'}</td><td>${invoice.numero || 'S/N'}</td><td>${invoice.clienteNombre || 'Cliente Contado'}</td>
            <td>₡${formatMoney(total)}</td><td>₡${formatMoney(paid)}</td><td>₡${formatMoney(paidCost)}</td>
            <td class="${profit >= 0 ? 'report-positive' : 'report-negative'}">₡${formatMoney(profit)}</td><td>₡${formatMoney(balance)}</td></tr>`).join('')
            : '<tr><td colspan="8" class="report-empty">No hay ventas en el período seleccionado.</td></tr>';
        purchasesBody.innerHTML = purchases.length ? purchases.sort((a, b) => (reportDateValue(b.fecha || b.ultimaActualizacion) || 0) - (reportDateValue(a.fecha || a.ultimaActualizacion) || 0)).map(order => {
            const date = reportDateValue(order.fecha || order.ultimaActualizacion);
            return `<tr><td>${date ? date.toLocaleDateString('es-CR') : '-'}</td><td>${order.numero || 'S/N'}</td><td>${order.proveedor || '-'}</td><td>${(order.lineas || []).length}</td><td>₡${formatMoney(order.total || 0)}</td></tr>`;
        }).join('') : '<tr><td colspan="5" class="report-empty">No hay compras aprobadas en el período seleccionado.</td></tr>';
        await loadInventoryExistenceReport();
        await loadSoldProductsReport(startValue, endValue);
        if (status) status.textContent = `Período: ${startValue} al ${endValue}. Actualizado correctamente.`;
    } catch (error) {
        console.error('Error cargando reportes:', error);
        if (status) status.textContent = 'No se pudo cargar el reporte: ' + error.message;
        salesBody.innerHTML = '<tr><td colspan="8" class="report-empty">Error al cargar el reporte.</td></tr>';
        purchasesBody.innerHTML = '<tr><td colspan="5" class="report-empty">Error al cargar el reporte.</td></tr>';
    }
}

function getReportUnitCost(item) {
    const directCost = parseFloat(item?.costoUnitario) || 0;
    if (directCost > 0) return directCost;
    const product = allProducts.find(p => String(p.id) === String(item?.id));
    return parseFloat(getStockForProduct(product)?.costoUnitario) || 0;
}

function renderInventoryExistenceReport(rows = inventoryExistenceReportRows, search = '') {
    const body = document.getElementById('inventoryReportBody');
    if (!body) return;
    const q = String(search || '').trim().toLowerCase();
    const filtered = rows.filter(row => !q || row.producto.toLowerCase().includes(q) || row.categoria.toLowerCase().includes(q));
    body.innerHTML = filtered.length ? filtered.map(row => `
        <tr><td>${row.producto}</td><td>${row.categoria}</td><td class="stock-cell ok">${row.existencia}</td>
        <td>₡${formatMoney(row.costoCompraUnitario)}</td><td>₡${formatMoney(row.precioVentaUnitario)}</td>
        <td>₡${formatMoney(row.valorCosto)}</td><td>₡${formatMoney(row.valorVenta)}</td></tr>`).join('')
        : '<tr><td colspan="7" class="report-empty">No hay existencias mayores o iguales a 1.</td></tr>';
    const status = document.getElementById('inventoryReportStatus');
    if (status) status.textContent = `${filtered.length} producto(s) disponible(s)`;
}

async function loadInventoryExistenceReport() {
    const body = document.getElementById('inventoryReportBody');
    if (!body) return;
    try {
        inventoryExistenceReportRows = allProducts.map(product => {
            const stock = getStockForProduct(product);
            const existencia = Math.max(0, parseInt(stock?.cantidad) || 0);
            const costo = Math.max(0, parseFloat(stock?.costoUnitario) || 0);
            const venta = getProductSalePrice(product);
            return {
                producto: buildProductDescription(product.nombre, product.nombreOriginal),
                categoria: product.categoria || 'General',
                existencia,
                costoCompraUnitario: costo,
                precioVentaUnitario: venta,
                valorCosto: existencia * costo,
                valorVenta: existencia * venta
            };
        }).filter(row => row.existencia >= 1).sort((a, b) => a.producto.localeCompare(b.producto, 'es'));
        renderInventoryExistenceReport(inventoryExistenceReportRows, document.getElementById('inventoryReportSearch')?.value || '');
    } catch (error) {
        console.error('Error cargando existencias:', error);
        body.innerHTML = '<tr><td colspan="7" class="report-empty">No se pudo cargar el reporte de existencias.</td></tr>';
    }
}

function filterInventoryExistenceReport(query) {
    renderInventoryExistenceReport(inventoryExistenceReportRows, query);
}

function initSoldProductDates() {
    const start = document.getElementById('soldStartDate');
    const end = document.getElementById('soldEndDate');
    if (!start || !end) return;
    const mainStart = document.getElementById('reportStartDate')?.value;
    const mainEnd = document.getElementById('reportEndDate')?.value;
    if (!start.value) start.value = mainStart || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
    if (!end.value) end.value = mainEnd || reportDateKey(new Date());
}

function renderSoldProductsReport(rows = soldProductsReportRows, search = '') {
    const body = document.getElementById('soldProductsReportBody');
    if (!body) return;
    const q = String(search || '').trim().toLowerCase();
    const filtered = rows.filter(row => !q || row.producto.toLowerCase().includes(q));
    body.innerHTML = filtered.length ? filtered.map(row => `
        <tr><td>${row.producto}</td><td>${row.unidades}</td><td>₡${formatMoney(row.costoCompraUnitario)}</td>
        <td>₡${formatMoney(row.costoCompraTotal)}</td><td>₡${formatMoney(row.ventaTotal)}</td>
        <td class="${row.gananciaNeta >= 0 ? 'report-positive' : 'report-negative'}">₡${formatMoney(row.gananciaNeta)}</td>
        <td>${row.ventaTotal > 0 ? ((row.gananciaNeta / row.ventaTotal) * 100).toFixed(2) : '0.00'}%</td></tr>`).join('')
        : '<tr><td colspan="7" class="report-empty">No hay productos vendidos en el período seleccionado.</td></tr>';
}

function getInvoicePaymentStatus(invoice) {
    const total = Math.max(0, parseFloat(invoice?.total) || 0);
    const paid = Math.min(total, getInvoicePaidAmount(invoice));
    if (total > 0 && paid >= total - 0.01) return 'paid';
    if (paid > 0) return 'partial';
    return 'pending';
}

async function loadSoldProductsReport(startValue = '', endValue = '') {
    const body = document.getElementById('soldProductsReportBody');
    if (!body) return;
    initSoldProductDates();
    startValue = startValue || document.getElementById('soldStartDate')?.value;
    endValue = endValue || document.getElementById('soldEndDate')?.value;
    const paymentStatus = document.getElementById('soldPaymentStatus')?.value || 'all';
    if (!startValue || !endValue || startValue > endValue) {
        body.innerHTML = '<tr><td colspan="7" class="report-empty">Seleccione un rango de fechas válido.</td></tr>';
        return;
    }
    const status = document.getElementById('soldProductsReportStatus');
    if (status) status.textContent = 'Cargando ventas...';
    body.innerHTML = '<tr><td colspan="7" class="report-empty">Cargando...</td></tr>';
    try {
        const snapshot = await db.collection('facturas').get();
        const grouped = new Map();
        snapshot.forEach(doc => {
            const invoice = { id: doc.id, ...doc.data() };
            const dateKey = reportDateKey(invoice.fecha);
            if (!dateKey || dateKey < startValue || dateKey > endValue) return;
            if (paymentStatus !== 'all' && getInvoicePaymentStatus(invoice) !== paymentStatus) return;
            (invoice.items || []).forEach(item => {
                const key = String(item.id || item.nombre || 'producto').trim();
                const quantity = parseFloat(item.cantidad) || 0;
                const saleUnit = parseFloat(item.precioFinalUnitario) || parseFloat(item.precioUnitario) || 0;
                const costUnit = getReportUnitCost(item);
                if (!grouped.has(key)) grouped.set(key, { producto: getItemDescription(item), unidades: 0, costoCompraTotal: 0, ventaTotal: 0 });
                const row = grouped.get(key);
                row.unidades += quantity;
                row.costoCompraTotal += quantity * costUnit;
                row.ventaTotal += quantity * saleUnit;
                row.costoCompraUnitario = row.unidades > 0 ? row.costoCompraTotal / row.unidades : 0;
            });
        });
        soldProductsReportRows = Array.from(grouped.values()).map(row => ({ ...row, gananciaNeta: row.ventaTotal - row.costoCompraTotal }))
            .sort((a, b) => a.producto.localeCompare(b.producto, 'es'));
        renderSoldProductsReport(soldProductsReportRows, document.getElementById('soldProductSearch')?.value || '');
        if (status) status.textContent = `${soldProductsReportRows.length} producto(s) vendido(s) del ${startValue} al ${endValue} (${paymentStatus === 'all' ? 'todas las ventas' : paymentStatus}).`;
    } catch (error) {
        console.error('Error cargando productos vendidos:', error);
        if (status) status.textContent = 'Error al cargar productos vendidos.';
        body.innerHTML = '<tr><td colspan="7" class="report-empty">No se pudo cargar el reporte.</td></tr>';
    }
}

function filterSoldProductsReport(query) {
    const search = query === undefined ? (document.getElementById('soldProductSearch')?.value || '') : query;
    renderSoldProductsReport(soldProductsReportRows, search);
}

async function exportRowsToExcel(rows, fileName, sheetName) {
    if (!rows || !rows.length) { alert('No hay datos para exportar.'); return; }
    try { await loadExternalScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', 'XLSX'); }
    catch (error) { alert('No se pudo cargar el exportador de Excel. Revise su conexión a Internet.'); return; }
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName || 'Reporte');
    XLSX.writeFile(workbook, fileName);
}

function exportInventoryExistenceExcel() {
    const rows = inventoryExistenceReportRows.filter(row => row.existencia >= 1).map(row => ({
        Producto: row.producto,
        Categoría: row.categoria,
        Existencia: row.existencia,
        'Costo compra unitario': row.costoCompraUnitario,
        'Precio venta unitario': row.precioVentaUnitario,
        'Valor inventario a costo': row.valorCosto,
        'Valor inventario a venta': row.valorVenta
    }));
    exportRowsToExcel(rows, `existencias-inventario-${reportDateKey(new Date())}.xlsx`, 'Existencias');
}

function exportSoldProductsExcel() {
    const start = document.getElementById('soldStartDate')?.value || 'inicio';
    const end = document.getElementById('soldEndDate')?.value || 'fin';
    const rows = soldProductsReportRows.map(row => ({
        Producto: row.producto,
        Unidades: row.unidades,
        'Costo compra unitario': row.costoCompraUnitario,
        'Costo compra total': row.costoCompraTotal,
        'Venta total': row.ventaTotal,
        'Ganancia neta': row.gananciaNeta,
        'Margen %': row.ventaTotal > 0 ? (row.gananciaNeta / row.ventaTotal) * 100 : 0
    }));
    exportRowsToExcel(rows, `productos-vendidos-${start}-a-${end}.xlsx`, 'Productos vendidos');
}

function openInventoryExistenceReport() {
    switchView('reports');
    setTimeout(() => document.getElementById('inventoryExistenceReportCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
}

// ==========================================
// CUENTAS POR COBRAR
// ==========================================
async function loadReceivables() {
    const container = document.getElementById('receivablesList');
    if (!container) return;
    container.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--text-light);"><div class="spinner" style="margin: 0 auto 15px;"></div>Cargando facturas pendientes...</div>';
    try {
        const snapshot = await db.collection('facturas').get();
        const allInvoices = [];
        snapshot.forEach(doc => allInvoices.push({ id: doc.id, ...doc.data() }));
        const receivables = [];
        const clientDebtMap = new Map();
        for (const inv of allInvoices) {
            const abonos = inv.abonos || [];
            const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
            const totalFactura = parseFloat(inv.total) || 0;
            const saldoPendiente = Math.max(0, totalFactura - totalAbonado);
            if (saldoPendiente > 1) {
                const dateObj = inv.fecha?.toDate ? inv.fecha.toDate() : new Date(inv.fecha);
                const today = new Date();
                const diffTime = Math.abs(today - dateObj);
                const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                let urgency = 'normal';
                if (diffDays > 60) urgency = 'urgent';
                else if (diffDays > 30) urgency = 'warning';
                receivables.push({
                    id: inv.id, numero: inv.numero, clienteId: inv.clienteId,
                    clienteNombre: inv.clienteNombre || 'Cliente Contado',
                    clienteTelefono: inv.clienteTelefono,
                    total: totalFactura, abonado: totalAbonado, saldo: saldoPendiente,
                    fecha: dateObj, dias: diffDays, urgencia: urgency, items: inv.items
                });
                const currentDebt = clientDebtMap.get(inv.clienteId) || { nombre: inv.clienteNombre || 'Cliente', total: 0 };
                clientDebtMap.set(inv.clienteId, { ...currentDebt, total: currentDebt.total + saldoPendiente });
            }
        }
        receivables.sort((a, b) => {
            const urgencyOrder = { urgent: 0, warning: 1, normal: 2 };
            if (urgencyOrder[a.urgencia] !== urgencyOrder[b.urgencia]) return urgencyOrder[a.urgencia] - urgencyOrder[b.urgencia];
            return b.saldo - a.saldo;
        });
        allReceivables = receivables;
        const totalDebt = receivables.reduce((sum, r) => sum + r.saldo, 0);
        const urgentCount = receivables.filter(r => r.urgencia === 'urgent').length;
        let topClient = '-', topDebt = 0;
        clientDebtMap.forEach((data) => {
            if (data.total > topDebt) { topDebt = data.total; topClient = data.nombre.split(' ')[0]; }
        });
        document.getElementById('recTotalDebt').textContent = `₡${formatMoney(totalDebt)}`;
        document.getElementById('recTotalInvoices').textContent = receivables.length;
        document.getElementById('recUrgentCount').textContent = urgentCount;
        document.getElementById('recTopClient').textContent = topClient;
        renderReceivablesList(receivables);
    } catch (error) {
        console.error("Error cargando cuentas por cobrar:", error);
        container.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--danger);">Error al cargar las facturas pendientes.</div>';
    }
}

function renderReceivablesList(receivables) {
    const container = document.getElementById('receivablesList');
    if (!container) return;
    if (receivables.length === 0) {
        container.innerHTML = '<div style="text-align: center; padding: 60px 20px; color: var(--success);"><div style="font-size: 4rem; margin-bottom: 15px;">✅</div><h3 style="color: var(--primary); margin-bottom: 10px;">¡Excelente!</h3><p>No hay facturas pendientes de cobro.</p></div>';
        return;
    }
    container.innerHTML = receivables.map(r => {
        const urgencyClass = r.urgencia === 'urgent' ? 'urgent' : (r.urgencia === 'warning' ? 'warning' : 'normal');
        const daysClass = r.urgencia === 'urgent' ? 'days-urgent' : (r.urgencia === 'warning' ? 'days-warning' : 'days-normal');
        const daysText = r.dias === 0 ? 'Hoy' : (r.dias === 1 ? '1 día' : `${r.dias} días`);
        const urgencyLabel = r.urgencia === 'urgent' ? '🔴 URGENTE' : (r.urgencia === 'warning' ? '🟡 Moderada' : '🔵 Reciente');
        const dateStr = r.fecha.toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' });
        // ✅ Mora usando la FECHA de la factura (no días calendario)
        const interest = calculateMoratoryInterest(r.saldo, r.fecha);
        const maxDateStr = interest.fechaMaximaPago.toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' });
        const moraBlock = interest.porcentaje > 0
            ? `<div style="font-size:0.72rem;color:#d97706;margin-top:2px;">+₡${formatMoney(interest.monto)} recargo (${interest.porcentaje}% • ${interest.diasAtrasoCalendario}d atraso)</div>
               <div style="font-size:0.75rem;font-weight:700;color:#b45309;">Total: ₡${formatMoney(interest.totalConInteres)}</div>`
            : `<div style="font-size:0.72rem;color:var(--success);margin-top:2px;">Sin recargo • Máx: ${maxDateStr}</div>`;
             return `
        <div class="receivable-card ${urgencyClass}" onclick="openInvoiceDetailModal('${r.id}')">
            <div class="receivable-header">
                <div>
                    <div class="receivable-client">${r.clienteNombre}</div>
                    <div class="receivable-invoice">Factura: ${r.numero || 'S/N'} • ${dateStr}</div>
                    <div style="font-size: 0.75rem; color: var(--text-light); margin-top: 4px;">${urgencyLabel}</div>
                </div>
                <div class="receivable-amount">
                    <div class="receivable-balance">₡${formatMoney(r.saldo)}</div>
                    ${moraBlock}
                    <div class="receivable-total">de ₡${formatMoney(r.total)}</div>
                </div>
            </div>
            <div class="receivable-footer">
                <div class="receivable-date">📅 ${dateStr}</div>
                <div class="receivable-days ${daysClass}">⏱️ ${daysText} de antigüedad</div>
            </div>
            <div class="receivable-actions" onclick="event.stopPropagation();">
                <button class="btn btn-info btn-sm" onclick="openInvoiceDetailModal('${r.id}')">👁️ Ver Detalle</button>
                <button class="btn btn-success btn-sm" onclick="openPaymentModal('${r.id}')">💰 Abonar</button>
                <button class="btn btn-whatsapp btn-sm" onclick="sendReminder('${r.id}')">📱 Recordar</button>
                <button class="btn btn-whatsapp btn-sm" onclick="sendPaymentDateConfirmation('${r.id}')">📅 Confirmar fecha</button>
            </div>
        </div>`;
    }).join('');
}

function filterReceivables(filter, element) {
    currentReceivableFilter = filter;
    document.querySelectorAll('#view-receivables .filter-tab').forEach(tab => tab.classList.remove('active'));
    if (element) element.classList.add('active');
    applyReceivablesFilters();
}

function filterReceivablesTable(query) { applyReceivablesFilters(query); }

function applyReceivablesFilters(searchQuery = '') {
    const q = (searchQuery || '').toLowerCase();
    let filtered = allReceivables;
    if (currentReceivableFilter === 'urgent') filtered = filtered.filter(r => r.urgencia === 'urgent');
    else if (currentReceivableFilter === 'warning') filtered = filtered.filter(r => r.urgencia === 'warning');
    else if (currentReceivableFilter === 'normal') filtered = filtered.filter(r => r.urgencia === 'normal');
    else if (currentReceivableFilter === 'high') filtered = filtered.filter(r => r.saldo > 50000);
    if (q) {
        filtered = filtered.filter(r => (r.clienteNombre || '').toLowerCase().includes(q) || (r.numero && r.numero.toLowerCase().includes(q)));
    }
    renderReceivablesList(filtered);
}

async function sendReminder(invoiceId) {
    try {
        const doc = await db.collection('facturas').doc(invoiceId).get();
        if (!doc.exists) { alert('Factura no encontrada'); return; }
        const factura = { id: doc.id, ...doc.data() };
        let phone = '';
        const clienteLocal = allClients.find(c => c.id === factura.clienteId);
        if (clienteLocal && clienteLocal.telefono) phone = normalizePhone(clienteLocal.telefono);
        else if (factura.clienteTelefono) phone = normalizePhone(factura.clienteTelefono);
        if (!phone) {
            phone = prompt(`Ingrese el número de WhatsApp para enviar recordatorio:`);
            if (!phone) return;
            phone = normalizePhone(phone);
        }
        const { message } = buildWhatsAppMessage(factura, 'reminder');
        window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank');
    } catch (error) {
        console.error("Error enviando recordatorio:", error);
        alert('Error al enviar el recordatorio.');
    }
}

async function sendPaymentDateConfirmation(invoiceId) {
    try {
        const doc = await db.collection('facturas').doc(invoiceId).get();
        if (!doc.exists) { alert('Factura no encontrada'); return; }
        const factura = { id: doc.id, ...doc.data() };
        const clienteLocal = allClients.find(c => c.id === factura.clienteId);
        let phone = normalizePhone(clienteLocal?.telefono || factura.clienteTelefono || '');
        if (!phone) {
            phone = prompt('Ingrese el número de WhatsApp del cliente:');
            if (!phone) return;
            phone = normalizePhone(phone);
        }
        if (!phone || phone.length < 8) { alert('⚠️ Número de teléfono no válido para WhatsApp.'); return; }

        const totalAbonado = (factura.abonos || []).reduce((sum, abono) => sum + (parseFloat(abono.monto) || 0), 0);
        const saldo = Math.max(0, (parseFloat(factura.total) || 0) - totalAbonado);
        const fechaFactura = factura.fecha?.toDate ? factura.fecha.toDate() : new Date(factura.fecha || Date.now());
        const interest = calculateMoratoryInterest(saldo, fechaFactura);
        const diasAtraso = Math.max(0, interest.diasAtrasoCalendario || 0);
        const fechaMaxima = interest.fechaMaximaPago?.toLocaleDateString('es-CR') || '-';
        const nombre = factura.clienteNombre || clienteLocal?.nombre || 'cliente';
        const estadoAtraso = diasAtraso > 0
            ? `Actualmente registra *${diasAtraso} ${diasAtraso === 1 ? 'día' : 'días'} de atraso*.`
            : `La fecha máxima indicada es el *${fechaMaxima}*.`;

        const message = `Hola ${nombre} 👋\n\n` +
            `Le escribimos cordialmente de *EWE Esentia* para dar seguimiento a la factura *${factura.numero || 'S/N'}*.\n\n` +
            `💰 *Saldo pendiente:* ₡${formatMoney(saldo)}\n` +
            `${estadoAtraso}\n\n` +
            `¿Podría ayudarnos confirmando la fecha en que tiene previsto realizar el pago? 📅\n\n` +
            `Le agradecemos mucho su puntualidad. Nuestro trabajo depende de la responsabilidad y el cumplimiento de los pagos, y queremos cuidar juntos su buen estado de crédito. 🤝\n\n` +
            `Si ya realizó el pago, por favor ignore este mensaje o compártanos el comprobante.\n\n` +
            `Muchas gracias por su atención. 🌿`;

        if (!confirm(`Se abrirá WhatsApp para solicitar la confirmación de pago a:\n\n${nombre}\nSaldo: ₡${formatMoney(saldo)}\n\n¿Continuar?`)) return;
        openWhatsAppUrl(phone, message);
    } catch (error) {
        console.error('Error enviando confirmación de fecha de pago:', error);
        alert('Error al preparar el mensaje de confirmación.');
    }
}

// ==========================================
// HISTORIAL
// ==========================================
async function openHistoryModal() {
    if (!currentClient) return;
    document.getElementById('historyClientName').textContent = currentClient.nombre || 'Cliente';
    document.getElementById('historyModal').classList.add('active');
    document.getElementById('historyList').innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-light);">Cargando historial...</div>';
    try {
        const snapshot = await db.collection('facturas').where('clienteId', '==', currentClient.id).get();
        let facturas = [];
        snapshot.forEach(doc => facturas.push({ id: doc.id, ...doc.data() }));
        facturas.sort((a, b) => {
            const dateA = a.fecha?.toDate ? a.fecha.toDate() : new Date(a.fecha);
            const dateB = b.fecha?.toDate ? b.fecha.toDate() : new Date(b.fecha);
            return dateB - dateA;
        });
        let totalGastado = 0, totalDebt = 0;
        const listContainer = document.getElementById('historyList');
        if (facturas.length === 0) {
            listContainer.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-light);">Este cliente aún no tiene facturas registradas.</div>';
        } else {
            listContainer.innerHTML = facturas.map(f => {
                const abonos = f.abonos || [];
                const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
                const totalFactura = parseFloat(f.total) || 0;
                const saldoPendiente = Math.max(0, totalFactura - totalAbonado);
                totalGastado += totalFactura;
                if (saldoPendiente > 0) totalDebt += saldoPendiente;
                let estado, estadoClass, itemClass;
                if (saldoPendiente <= 0 && totalFactura > 0) { estado = 'Pagada'; estadoClass = 'status-pagada'; itemClass = 'paid'; }
                else if (totalAbonado > 0) { estado = 'Parcial'; estadoClass = 'status-parcial'; itemClass = 'partial'; }
                else { estado = 'Pendiente'; estadoClass = 'status-pendiente'; itemClass = 'has-debt'; }
                const dateObj = f.fecha?.toDate ? f.fecha.toDate() : new Date(f.fecha);
                const dateStr = dateObj.toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' });
                return `
                <div class="history-item ${itemClass}" style="cursor: pointer;" onclick="openInvoiceDetailModal('${f.id}')">
                    <div class="history-info">
                        <div class="history-invoice">${f.numero || 'S/N'} 👁️</div>
                        <div class="history-date">${dateStr}</div>
                        <span class="history-status ${estadoClass}">${estado}</span>
                        ${totalAbonado > 0 ? `<div style="font-size: 0.75rem; color: var(--success); margin-top: 2px;">Abonado: ₡${formatMoney(totalAbonado)}</div>` : ''}
                    </div>
                    <div class="history-totals">
                        <div class="history-total">₡${formatMoney(totalFactura)}</div>
                        ${saldoPendiente > 0 ? `<div class="history-balance">Saldo: ₡${formatMoney(saldoPendiente)}</div>` : ''}
                    </div>
                    <div class="history-actions" onclick="event.stopPropagation();">
                        <button class="btn btn-whatsapp btn-sm" onclick="resendInvoice('${f.id}')">📱</button>
                        ${saldoPendiente > 0 ? `<button class="btn btn-success btn-sm" onclick="openPaymentModal('${f.id}')">💰</button>` : ''}
                    </div>
                </div>`;
            }).join('');
        }
        document.getElementById('statTotalSpent').textContent = `₡${formatMoney(totalGastado)}`;
        document.getElementById('statInvoiceCount').textContent = facturas.length;
        document.getElementById('statTotalDebt').textContent = `₡${formatMoney(totalDebt)}`;
    } catch (error) {
        console.error("Error cargando historial:", error);
        document.getElementById('historyList').innerHTML = '<div style="text-align: center; padding: 20px; color: var(--danger);">Error al cargar el historial.</div>';
    }
}

function closeHistoryModal() { document.getElementById('historyModal').classList.remove('active'); }

// ==========================================
// ABONOS
// ==========================================
async function openPaymentModal(invoiceId) {
    try {
        const doc = await db.collection('facturas').doc(invoiceId).get();
        if (!doc.exists) { alert('Factura no encontrada'); return; }
        currentPaymentInvoice = { id: doc.id, ...doc.data() };
        const abonos = currentPaymentInvoice.abonos || [];
        const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
        const saldo = Math.max(0, (parseFloat(currentPaymentInvoice.total) || 0) - totalAbonado);
        document.getElementById('payInvoiceNum').textContent = currentPaymentInvoice.numero || 'S/N';
        document.getElementById('payTotal').textContent = `₡${formatMoney(parseFloat(currentPaymentInvoice.total) || 0)}`;
        document.getElementById('payPaid').textContent = `₡${formatMoney(totalAbonado)}`;
        document.getElementById('payBalance').textContent = `₡${formatMoney(saldo)}`;
        const amountInput = document.getElementById('paymentAmount');
        // Se propone cancelar todo el saldo; el usuario puede editarlo para
        // registrar un abono parcial inferior al total pendiente.
        amountInput.value = saldo > 0 ? saldo.toFixed(2) : '';
        amountInput.max = saldo;
        document.getElementById('paymentNote').value = '';
        document.getElementById('paymentPreview').style.display = 'none';
        document.querySelectorAll('.payment-method').forEach(el => el.classList.remove('selected'));
        selectedPaymentMethod = null;
        document.getElementById('paymentModal').classList.add('active');
    } catch (error) {
        console.error("Error abriendo modal de pago:", error);
        alert('Error al cargar la factura.');
    }
}

function closePaymentModal() {
    document.getElementById('paymentModal').classList.remove('active');
    currentPaymentInvoice = null;
    selectedPaymentMethod = null;
}

function selectPaymentMethod(element) {
    document.querySelectorAll('.payment-method').forEach(el => el.classList.remove('selected'));
    element.classList.add('selected');
    selectedPaymentMethod = element.dataset.method;
}

function updatePaymentPreview() {
    const amount = parseFloat(document.getElementById('paymentAmount').value) || 0;
    const abonos = currentPaymentInvoice.abonos || [];
    const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
    const saldo = Math.max(0, (parseFloat(currentPaymentInvoice.total) || 0) - totalAbonado);
    const newBalance = Math.max(0, saldo - amount);
    const preview = document.getElementById('paymentPreview');
    if (amount > 0) { preview.style.display = 'block'; document.getElementById('newBalancePreview').textContent = `₡${formatMoney(newBalance)}`; }
    else { preview.style.display = 'none'; }
}

async function confirmPayment() {
    if (!selectedPaymentMethod) { alert('Seleccione un método de pago'); return; }
    if (!currentPaymentInvoice) { alert('No hay factura seleccionada'); return; }
    const amount = parseFloat(document.getElementById('paymentAmount').value) || 0;
    if (amount <= 0) { alert('Ingrese un monto válido'); return; }
    const abonos = currentPaymentInvoice.abonos || [];
    const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
    const saldo = Math.max(0, (parseFloat(currentPaymentInvoice.total) || 0) - totalAbonado);
    if (amount > saldo) {
        if (!confirm(`El monto (₡${formatMoney(amount)}) excede el saldo pendiente (₡${formatMoney(saldo)}). ¿Desea continuar?`)) return;
    }
    const note = document.getElementById('paymentNote').value.trim();
    try {
        const newAbono = { monto: amount, metodo: selectedPaymentMethod, nota: note || '-', fecha: new Date() };
        await db.collection('facturas').doc(currentPaymentInvoice.id).update({ abonos: firebase.firestore.FieldValue.arrayUnion(newAbono) });
        alert(`✅ Abono de ₡${formatMoney(amount)} registrado exitosamente`);
        const invoiceId = currentPaymentInvoice.id;
        closePaymentModal();
        if (document.getElementById('view-receivables')?.style.display !== 'none') loadReceivables();
        else if (currentClient) openHistoryModal();
        else openInvoiceDetailModal(invoiceId);
    } catch (error) {
        console.error("Error registrando abono:", error);
        alert('Error al registrar el abono.');
    }
}

async function resendInvoice(invoiceId) {
    try {
        const doc = await db.collection('facturas').doc(invoiceId).get();
        if (!doc.exists) { alert('Factura no encontrada'); return; }
        const factura = { id: doc.id, ...doc.data() };
        let phone = '';
        const clienteLocal = allClients.find(c => c.id === factura.clienteId);
        if (clienteLocal && clienteLocal.telefono) phone = normalizePhone(clienteLocal.telefono);
        else if (factura.clienteTelefono) phone = normalizePhone(factura.clienteTelefono);
        if (!phone) {
            phone = prompt(`Ingrese el número de WhatsApp para reenviar la factura ${factura.numero}:`);
            if (!phone) return;
            phone = normalizePhone(phone);
        }
        const { message } = buildWhatsAppMessage(factura, 'resend');
        window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank');
    } catch (error) {
        console.error("Error reenviando factura:", error);
        alert('Error al reenviar la factura.');
    }
}

// ==========================================
// DETALLE DE FACTURA
// ==========================================
async function openInvoiceDetailModal(invoiceId) {
    try {
        const doc = await db.collection('facturas').doc(invoiceId).get();
        if (!doc.exists) { alert('Factura no encontrada'); return; }
        currentDetailInvoice = { id: doc.id, ...doc.data() };
        const factura = currentDetailInvoice;
        document.getElementById('detailInvoiceNum').textContent = factura.numero || 'S/N';
        const dateObj = factura.fecha?.toDate ? factura.fecha.toDate() : new Date(factura.fecha);
        document.getElementById('detailDate').textContent = dateObj.toLocaleString('es-CR');
        document.getElementById('detailClient').textContent = factura.clienteNombre || 'Cliente Contado';
        const abonos = factura.abonos || [];
        const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
        const totalFactura = parseFloat(factura.total) || 0;
        const saldoPendiente = Math.max(0, totalFactura - totalAbonado);
        let estado, estadoClass;
        if (saldoPendiente <= 0 && totalFactura > 0) { estado = '✅ Pagada'; estadoClass = 'status-pagada'; }
        else if (totalAbonado > 0) { estado = '⚠️ Pago Parcial'; estadoClass = 'status-parcial'; }
        else { estado = '⏳ Pendiente'; estadoClass = 'status-pendiente'; }
        document.getElementById('detailStatus').innerHTML = `<span class="history-status ${estadoClass}">${estado}</span>`;
        document.getElementById('detailTotal').textContent = `₡${formatMoney(totalFactura)}`;
        const productsTable = document.getElementById('detailProductsTable');
        if (factura.items && factura.items.length > 0) {
            productsTable.innerHTML = factura.items.map(item => {
                const itemTotal = item.precioFinalUnitario * item.cantidad;
                let discountText = '-';
                if (item.descuentoColones > 0) discountText = `₡${formatMoney(item.descuentoColones)} (${Number(item.descuentoPct || 0).toFixed(1)}%)`;
                return `
                    <tr style="border-bottom: 1px solid var(--border);">
                        <td style="padding: 10px;">
                            <div style="font-weight: 600;">${getItemDescription(item)}</div>
                            <div style="font-size: 0.75rem; color: var(--text-light);">ID: ${item.id}</div>
                        </td>
                        <td style="padding: 10px; text-align: center;">${item.cantidad}</td>
                        <td style="padding: 10px; text-align: right;">₡${formatMoney(item.precioUnitario)}</td>
                        <td style="padding: 10px; text-align: center; color: ${item.descuentoPct > 0 ? 'var(--danger)' : 'var(--text-light)'};">${discountText}</td>
                        <td style="padding: 10px; text-align: right; font-weight: 600;">₡${formatMoney(itemTotal)}</td>
                    </tr>`;
            }).join('');
        } else {
            productsTable.innerHTML = '<tr><td colspan="5" style="padding: 20px; text-align: center; color: var(--text-light);">No hay productos registrados</td></tr>';
        }
        document.getElementById('detailSubtotal').textContent = `₡${formatMoney(factura.subtotal || 0)}`;
        document.getElementById('detailTax').textContent = `₡${formatMoney(factura.impuesto || 0)}`;
        const detailTransportEl = document.getElementById('detailTransport');
        if (detailTransportEl) detailTransportEl.textContent = `₡${formatMoney(factura.transporte || 0)}`;
        document.getElementById('detailTotalFinal').textContent = `₡${formatMoney(totalFactura)}`;
        const paymentsSection = document.getElementById('detailPaymentsSection');
        if (abonos.length > 0 || saldoPendiente > 0) {
            paymentsSection.style.display = 'block';
            if (abonos.length > 0) {
                document.getElementById('detailPaymentsTable').innerHTML = abonos.map(a => {
                    const aDate = a.fecha?.toDate ? a.fecha.toDate() : new Date(a.fecha);
                    return `
                        <tr style="border-bottom: 1px solid var(--border);">
                            <td style="padding: 10px;">${aDate.toLocaleDateString('es-CR')}</td>
                            <td style="padding: 10px;">${a.metodo}</td>
                            <td style="padding: 10px; font-size: 0.8rem; color: var(--text-light);">${a.nota || '-'}</td>
                            <td style="padding: 10px; text-align: right; font-weight: 600; color: var(--success);">₡${formatMoney(a.monto)}</td>
                        </tr>`;
                }).join('');
            } else {
                document.getElementById('detailPaymentsTable').innerHTML = '<tr><td colspan="4" style="padding: 20px; text-align: center; color: var(--text-light);">Sin pagos registrados</td></tr>';
            }
            document.getElementById('detailTotalPaid').textContent = `₡${formatMoney(totalAbonado)}`;

            // ✅ Mora usando la FECHA de la factura; el saldo visible incluye el recargo vigente.
            const interest = calculateMoratoryInterest(saldoPendiente, factura.fecha);
            document.getElementById('detailBalance').textContent = `₡${formatMoney(interest.totalConInteres)}`;
            const progDateStr = interest.fechaProximoPago.toLocaleDateString('es-CR');
            const maxDateStr = interest.fechaMaximaPago.toLocaleDateString('es-CR');
            const interestBox = document.getElementById('detailInterestBox');
            if (interestBox) {
                if (interest.porcentaje > 0) {
                    interestBox.style.display = 'block';
                    interestBox.innerHTML = `
                        <div style="padding:10px;background:#fff3cd;border:1px solid #ffc107;border-radius:8px;margin-top:8px;">
                            <div style="font-weight:700;color:#856404;">⏰ Intereses por mora (${interest.diasAtrasoCalendario} días de atraso)</div>
                            <div style="font-size:0.82rem;color:#664d03;margin-top:4px;">
                                Pago programado: <strong>${progDateStr}</strong> • Máximo (+1 día): <strong>${maxDateStr}</strong><br>
                                Recargo aplicado sobre saldo: <strong>${interest.porcentaje}%</strong>
                            </div>
                            <div style="font-size:0.9rem;margin-top:6px;">
                                Recargo: <strong>₡${formatMoney(interest.monto)}</strong><br>
                                Total a pagar hoy: <strong style="color:#d97706;">₡${formatMoney(interest.totalConInteres)}</strong>
                            </div>
                        </div>`;
                } else {
                    interestBox.style.display = 'block';
                    interestBox.innerHTML = `
                        <div style="padding:10px;background:#d1fae5;border:1px solid #10b981;border-radius:8px;margin-top:8px;">
                            <div style="font-weight:700;color:#065f46;">✅ Al día (sin recargo)</div>
                            <div style="font-size:0.82rem;color:#064e3b;margin-top:4px;">
                                Fecha de pago: <strong>${progDateStr}</strong> • Fecha máxima (+1 día): <strong>${maxDateStr}</strong>
                            </div>
                        </div>`;
                }
            }
            document.getElementById('detailPaymentBtn').style.display = saldoPendiente > 0 ? 'flex' : 'none';
        } else {
            paymentsSection.style.display = 'none';
            document.getElementById('detailPaymentBtn').style.display = 'none';
        }
        ensureInvoiceDetailActions();
        document.getElementById('invoiceDetailModal').classList.add('active');
    } catch (error) {
        console.error("Error abriendo detalle de factura:", error);
        alert('Error al cargar el detalle de la factura.');
    }
}

function ensureInvoiceDetailActions() {
    const modal = document.getElementById('invoiceDetailModal');
    if (!modal || document.getElementById('invoiceDetailActions')) return;
    const actions = document.createElement('div');
    actions.id = 'invoiceDetailActions';
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 0;';
    actions.innerHTML = `
        <button type="button" class="btn btn-info" onclick="printHistoricalInvoice()">🖨️ Imprimir factura</button>
        <button type="button" class="btn btn-warning" onclick="editCurrentInvoice()">✏️ Editar factura</button>
        <button type="button" class="btn btn-gold" onclick="sendConsentFromDetail()">📋 Enviar consentimiento</button>`;
    const closeBtn = modal.querySelector('[onclick*="closeInvoiceDetailModal"]');
    if (closeBtn && closeBtn.parentElement) closeBtn.parentElement.insertBefore(actions, closeBtn);
    else modal.querySelector('.modal-content, .modal-body')?.appendChild(actions);
}

function editCurrentInvoice() {
    const invoice = currentDetailInvoice;
    if (!invoice) return;
    if ((invoice.abonos || []).length > 0 && !confirm('Esta factura tiene abonos registrados. ¿Desea continuar con la edición?')) return;
    currentEditingInvoice = JSON.parse(JSON.stringify(invoice, (key, value) => {
        if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
        return value;
    }));
    currentInvoiceNumber = invoice.numero || currentInvoiceNumber;
    document.getElementById('invoiceNumber').textContent = currentInvoiceNumber;
    cart = (invoice.items || []).map(item => ({ ...item }));
    const knownClient = allClients.find(c => String(c.id) === String(invoice.clienteId));
    currentClient = knownClient || {
        id: invoice.clienteId || 'contado', nombre: invoice.clienteNombre || 'Cliente Contado',
        telefono: invoice.clienteTelefono || '', direccion: invoice.clienteDireccion || '',
        provincia: invoice.clienteProvincia || '', canton: invoice.clienteCanton || '', distrito: invoice.clienteDistrito || ''
    };
    if (knownClient) selectClient(knownClient.id);
    else {
        document.getElementById('invoiceClientInfo').innerHTML = `<strong>${currentClient.nombre}</strong>`;
        document.getElementById('selectedClientInfo').style.display = 'flex';
        document.getElementById('clientNameDisplay').textContent = currentClient.nombre;
        document.getElementById('clientIdDisplay').textContent = currentClient.id;
        document.getElementById('clientPhoneDisplay').textContent = currentClient.telefono || 'N/A';
    }
    requiresShipping = Boolean(invoice.requiereEnvio || invoice.clienteDireccion);
    shippingDiscount = parseFloat(invoice.descuentoEnvio) || 0;
    document.getElementById('transportCost').value = requiresShipping ? ((parseFloat(invoice.transporte) || 0) + shippingDiscount) : '';
    const shippingChk = document.getElementById('requiresShippingChk');
    if (shippingChk) shippingChk.checked = requiresShipping;
    const shippingWrap = document.getElementById('shippingDiscountWrap');
    if (shippingWrap) shippingWrap.style.display = requiresShipping ? 'flex' : 'none';
    const discountInput = document.getElementById('shippingDiscountInput');
    if (discountInput) discountInput.value = shippingDiscount;
    renderCart();
    closeInvoiceDetailModal();
    switchView('pos');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    alert(`✏️ Editando factura ${invoice.numero || 'S/N'}. Revise los cambios y presione "Guardar factura".`);
}

// ==========================================
// IMPRESIÓN UNIFICADA: TICKET (POS y facturas guardadas)
// ==========================================
function printHistoricalInvoice() {
    if (currentDetailInvoice) printTicketFromInvoice(currentDetailInvoice);
}

function loadQrCodeLibrary() {
    if (typeof QRCode !== 'undefined') return Promise.resolve();
    return loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js', 'QRCode');
}

async function setTicketOnlineQR(invoice) {
    const wrap = document.getElementById('ticketOnlineQr');
    const target = document.getElementById('ticketOnlineQrCode');
    const urlEl = document.getElementById('ticketOnlineQrUrl');
    const invoiceId = invoice?.id;
    if (!wrap || !target || !invoiceId) {
        if (wrap) wrap.style.display = 'none';
        return false;
    }
    const url = `${PUBLIC_INVOICE_PAGE_URL}?id=${encodeURIComponent(invoiceId)}`;
    try {
        await loadQrCodeLibrary();
        target.innerHTML = '';
        new QRCode(target, { text: url, width: 110, height: 110, correctLevel: QRCode.CorrectLevel.M });
        if (urlEl) urlEl.textContent = url;
        wrap.style.display = 'block';
        return true;
    } catch (error) {
        console.warn('No se pudo generar el QR de la factura:', error);
        wrap.style.display = 'none';
        return false;
    }
}

function buildTicketItemHTML(item) {
    const qty = parseFloat(item.cantidad) || 0;
    const originalUnit = parseFloat(item.precioUnitario) || parseFloat(item.precioFinalUnitario) || 0;
    const finalUnit = parseFloat(item.precioFinalUnitario) || 0;
    const discount = parseFloat(item.descuentoColones) || 0;
    const finalLineTotal = finalUnit * qty;
    const priceInfo = discount > 0
        ? `<div class="ticket-item-price-detail" style="font-size:9px;line-height:1.25;color:#555;margin-top:2px;">Precio original: ₡${formatMoney(originalUnit)} c/u<br>Descuento: -₡${formatMoney(discount)}<br><strong>Precio final: ₡${formatMoney(finalUnit)} c/u</strong></div>`
        : `<div class="ticket-item-price-detail" style="font-size:9px;line-height:1.25;color:#555;margin-top:2px;">₡${formatMoney(finalUnit)} c/u</div>`;
    return `<div class="ticket-item"><div class="ticket-item-desc">${qty} x ${getItemDescription(item)}${priceInfo}</div><div>₡${formatMoney(finalLineTotal)}</div></div>`;
}

function setTicketDiscountLine(discount) {
    const line = document.getElementById('ticketDiscountLine');
    const value = document.getElementById('ticketDiscount');
    const amount = parseFloat(discount) || 0;
    if (line) line.style.display = amount > 0 ? 'flex' : 'none';
    if (value) value.textContent = `-₡${formatMoney(amount)}`;
}

function setTicketPaidLine(paid, visible = false) {
    const line = document.getElementById('ticketPaidLine');
    const value = document.getElementById('ticketPaid');
    if (line) line.style.display = visible ? 'flex' : 'none';
    if (value) value.textContent = `₡${formatMoney(paid)}`;
}

function setTicketShippingLines(gross, discount, net) {
    const grossAmount = parseFloat(gross) || 0;
    const discountAmount = parseFloat(discount) || 0;
    const netAmount = parseFloat(net) || Math.max(0, grossAmount - discountAmount);
    const transportLine = document.getElementById('ticketTransportLine');
    const transportValue = document.getElementById('ticketTransport');
    const discountLine = document.getElementById('ticketShippingDiscountLine');
    const discountValue = document.getElementById('ticketShippingDiscount');
    if (transportLine) transportLine.style.display = grossAmount > 0 ? 'flex' : 'none';
    if (transportValue) transportValue.textContent = `₡${formatMoney(netAmount)}`;
    if (discountLine) discountLine.style.display = discountAmount > 0 ? 'flex' : 'none';
    if (discountValue) discountValue.textContent = `-₡${formatMoney(discountAmount)}`;
}

async function printTicketFromInvoice(invoice, autoPrint = true) {
    if (!invoice) { alert('No hay factura para imprimir'); return; }

    const dateObj = invoice.fecha?.toDate ? invoice.fecha.toDate() : new Date(invoice.fecha || Date.now());
    const items = invoice.items || [];
    const abonos = invoice.abonos || [];
    const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
    const totalFactura = parseFloat(invoice.total) || 0;
    const saldoPendiente = Math.max(0, totalFactura - totalAbonado);
    const interest = calculateMoratoryInterest(saldoPendiente, invoice.fecha);
    const saldoConInteres = interest.totalConInteres;
    const descuentoTotal = getInvoiceDiscountTotal(invoice);

    document.getElementById('ticketDate').textContent = dateObj.toLocaleString('es-CR');
    document.getElementById('ticketInvoiceNum').textContent = invoice.numero || 'S/N';
    document.getElementById('ticketClientName').textContent = invoice.clienteNombre || 'Cliente Contado';
    document.getElementById('ticketClientId').textContent = invoice.clienteCedula || invoice.clienteId || 'N/A';

    const phoneLine = document.getElementById('ticketPhoneLine');
    const phoneSpan = document.getElementById('ticketPhone');
    if (invoice.clienteTelefono && invoice.clienteTelefono !== 'N/A') { phoneSpan.textContent = invoice.clienteTelefono; phoneLine.style.display = 'block'; }
    else { phoneLine.style.display = 'none'; }

    const addressLine = document.getElementById('ticketAddressLine');
    const addressSpan = document.getElementById('ticketAddress');
    if (invoice.requiereEnvio && invoice.clienteDireccion) {
        addressSpan.textContent = [invoice.clienteDireccion, invoice.clienteDistrito, invoice.clienteCanton, invoice.clienteProvincia].filter(Boolean).join(', ');
        addressLine.style.display = 'block';
    } else { addressLine.style.display = 'none'; }

    document.getElementById('ticketItems').innerHTML = items.map(buildTicketItemHTML).join('');

    document.getElementById('ticketSubtotal').textContent = `₡${formatMoney(invoice.subtotal || 0)}`;
    document.getElementById('ticketTax').textContent = `₡${formatMoney(invoice.impuesto || 0)}`;
    document.getElementById('ticketProductsTotal').textContent = `₡${formatMoney((invoice.subtotal || 0) + (invoice.impuesto || 0))}`;
    setTicketDiscountLine(descuentoTotal);
    setTicketPaidLine(totalAbonado, totalAbonado > 0);

    const shippingNet = parseFloat(invoice.transporte) || 0;
    const shippingDiscount = parseFloat(invoice.descuentoEnvio) || 0;
    // En Firestore transporte se guarda como neto; reconstruimos el bruto para mostrarlo correctamente.
    setTicketShippingLines(shippingNet + shippingDiscount, shippingDiscount, shippingNet);

    document.getElementById('ticketTotal').textContent = `₡${formatMoney(totalFactura)}`;

    // 🎯 Línea de ESTADO de pago
    let estadoLine = document.getElementById('ticketEstadoLine');
    if (!estadoLine) {
        estadoLine = document.createElement('div');
        estadoLine.id = 'ticketEstadoLine';
        const totalEl = document.getElementById('ticketTotal');
        const totalRow = totalEl ? totalEl.closest('div') : null;
        if (totalRow && totalRow.parentElement) totalRow.parentElement.insertBefore(estadoLine, totalRow.nextSibling);
    }
    estadoLine.style.display = 'block';
    if (saldoPendiente <= 0) {
        estadoLine.innerHTML = `<div class="ticket-item"><div class="ticket-item-desc">✅ ESTADO: PAGADA</div></div>`;
    } else {
        estadoLine.innerHTML = `<div class="ticket-item"><div class="ticket-item-desc">⚠️ ESTADO: ${totalAbonado > 0 ? 'PAGO PARCIAL' : 'PENDIENTE'}</div><div>Saldo: ₡${formatMoney(saldoConInteres)}</div></div>`;
    }

    // 🎯 Línea de FECHA DE PAGO Y MORA (calendario cada 14 días desde 25 nov + 1 día máximo)
    let moraLine = document.getElementById('ticketMoraLine');
    if (!moraLine) {
        moraLine = document.createElement('div');
        moraLine.id = 'ticketMoraLine';
        if (estadoLine && estadoLine.parentElement) estadoLine.parentElement.insertBefore(moraLine, estadoLine.nextSibling);
    }
    const progDateStr = interest.fechaProximoPago.toLocaleDateString('es-CR');
    const maxDateStr = interest.fechaMaximaPago.toLocaleDateString('es-CR');

    if (saldoPendiente > 0) {
        moraLine.style.display = 'block';
        moraLine.innerHTML = `
            <div style="border-top:1px dashed #000;margin-top:6px;padding-top:6px;font-size:10px;line-height:1.35;">
                <div><strong>📅 Próximo pago:</strong> ${progDateStr}</div>
                <div><strong>⏳ Pago máximo (+1 día):</strong> ${maxDateStr}</div>
                <div style="margin-top:3px;">El pago del artículo debe efectuarse 1 día después de la fecha indicada como máximo. Si cancela después de esa fecha se aplicará % por monto en crédito (1.5% / 3.5% según tabla establecida).</div>
                ${interest.porcentaje > 0 ? `
                <div style="margin-top:4px;border-top:1px dashed #000;padding-top:4px;">
                    <div><strong>⏰ MORA (${interest.diasAtrasoCalendario} días de atraso):</strong></div>
                    <div style="display:flex;justify-content:space-between;"><span>Recargo ${interest.porcentaje}%:</span><span>₡${formatMoney(interest.monto)}</span></div>
                    <div style="display:flex;justify-content:space-between;font-weight:700;"><span>Total a cancelar hoy:</span><span>₡${formatMoney(saldoConInteres)}</span></div>
                </div>` : ''}
            </div>`;
    } else {
        moraLine.style.display = 'none';
        moraLine.innerHTML = '';
    }

    await setTicketOnlineQR(invoice);
    if (autoPrint) triggerTicketPrint();
}

async function showSavedInvoicePreview(invoice) {
    if (!invoice) return;
    savedInvoiceForPreview = invoice;
    try {
        await printTicketFromInvoice(invoice, false);
        const source = document.getElementById('ticket-print');
        const target = document.getElementById('savedInvoicePreviewContent');
        const modal = document.getElementById('savedInvoicePreviewModal');
        if (!source || !target || !modal) return;
        target.innerHTML = '';
        const clone = source.cloneNode(true);
        clone.removeAttribute('id');
        clone.style.display = 'block';
        clone.style.width = '100%';
        clone.style.maxWidth = '420px';
        clone.style.margin = '0 auto';
        target.appendChild(clone);
        modal.style.display = 'block';
        target.scrollTop = 0;
    } catch (error) {
        console.error('Error preparando vista previa:', error);
        alert('La factura se guardó, pero no se pudo preparar la vista previa. Puede abrirla desde el historial.');
    }
}

function closeSavedInvoicePreview() {
    const modal = document.getElementById('savedInvoicePreviewModal');
    if (modal) modal.style.display = 'none';
}

function printSavedInvoicePreview() {
    if (!savedInvoiceForPreview) return;
    closeSavedInvoicePreview();
    setTimeout(() => triggerTicketPrint(), 100);
}

async function downloadSavedInvoicePNG() {
    if (!savedInvoiceForPreview) return;
    try {
        const blob = await generateTicketImageBlob('image/png', 0.92);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `factura-${savedInvoiceForPreview.numero || 'guardada'}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch (error) {
        console.error('Error creando PNG:', error);
        alert('No se pudo generar el PNG.');
    }
}

function sendSavedInvoiceWhatsApp() {
    if (!savedInvoiceForPreview) return;
    const phone = normalizePhone(savedInvoiceForPreview.clienteTelefono || '');
    if (!phone) {
        alert('La factura se guardó, pero el cliente no tiene teléfono registrado.');
        return;
    }
    const { message } = buildWhatsAppMessage(savedInvoiceForPreview, 'invoice');
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank');
}

function closeInvoiceDetailModal() {
    document.getElementById('invoiceDetailModal').classList.remove('active');
    currentDetailInvoice = null;
}

function resendInvoiceFromDetail() { if (currentDetailInvoice) resendInvoice(currentDetailInvoice.id); }

function openPaymentModalFromDetail() {
    if (currentDetailInvoice) {
        const invoiceId = currentDetailInvoice.id;
        closeInvoiceDetailModal();
        setTimeout(() => openPaymentModal(invoiceId), 300);
    }
}

// ==========================================
// ESCÁNER
// ==========================================
async function openScanner() {
    document.getElementById('scannerModal').classList.add('active');
    try { await loadExternalScript('https://unpkg.com/html5-qrcode', 'Html5Qrcode'); }
    catch (error) { alert('El escáner no está disponible. Revise su conexión a Internet.'); closeScanner(); return; }
    if (!html5QrcodeScanner) html5QrcodeScanner = new Html5Qrcode("reader");
    const config = { fps: 10, qrbox: { width: 250, height: 150 }, aspectRatio: 1.0 };
    html5QrcodeScanner.start({ facingMode: "environment" }, config, onScanSuccess, onScanFailure)
        .catch(err => { console.error("Error cámara:", err); alert("No se pudo acceder a la cámara."); closeScanner(); });
}

function closeScanner() {
    if (html5QrcodeScanner) {
        html5QrcodeScanner.stop()
            .then(() => { document.getElementById('scannerModal').classList.remove('active'); })
            .catch(() => { document.getElementById('scannerModal').classList.remove('active'); });
    } else { document.getElementById('scannerModal').classList.remove('active'); }
}

function onScanSuccess(decodedText) {
    const searchCode = String(decodedText).trim();
    const product = allProducts.find(p => String(p.id) === searchCode);
    if (product) {
        const stock = getStockForProduct(product);
        if (stock && stock.cantidad <= 0) { alert(`❌ Producto agotado: ${product.nombre}`); return; }
        closeScanner();
        setTimeout(() => openProductModal(product.id), 300);
    } else { alert(`❌ Producto no encontrado.\nCódigo: ${searchCode}`); }
}

function onScanFailure() { }

// ==========================================
// IMPRESIÓN POS (ticket en vivo)
// ==========================================
function printTicket() {
    if (cart.length === 0 || !currentClient) { alert('Carrito vacío o cliente no seleccionado'); return; }
    document.getElementById('ticketDate').textContent = new Date().toLocaleString('es-CR');
    document.getElementById('ticketInvoiceNum').textContent = document.getElementById('invoiceNumber').textContent;
    document.getElementById('ticketClientName').textContent = currentClient.nombre || 'Cliente Contado';
    document.getElementById('ticketClientId').textContent = currentClient.cedula || currentClient.id || 'N/A';
    const phoneLine = document.getElementById('ticketPhoneLine');
    const phoneSpan = document.getElementById('ticketPhone');
    if (currentClient.telefono && currentClient.telefono !== 'N/A') { phoneSpan.textContent = currentClient.telefono; phoneLine.style.display = 'block'; }
    else { phoneLine.style.display = 'none'; }
    const addressLine = document.getElementById('ticketAddressLine');
    const addressSpan = document.getElementById('ticketAddress');
    if (requiresShipping && currentClient.direccion) { addressSpan.textContent = [currentClient.direccion, currentClient.distrito, currentClient.canton, currentClient.provincia].filter(Boolean).join(', '); addressLine.style.display = 'block'; }
    else { addressLine.style.display = 'none'; }
    document.getElementById('ticketItems').innerHTML = cart.map(buildTicketItemHTML).join('');
    document.getElementById('ticketSubtotal').textContent = `₡${formatMoney(currentSubtotal)}`;
    document.getElementById('ticketTax').textContent = `₡${formatMoney(currentIva)}`;
    document.getElementById('ticketProductsTotal').textContent = `₡${formatMoney(currentSubtotal + currentIva)}`;
    const shipTicket = getShippingTotals();
    setTicketShippingLines(shipTicket.gross, shipTicket.discount, shipTicket.net);
    document.getElementById('ticketTotal').textContent = `₡${formatMoney(currentTotal)}`;
    // En venta al contado no hay mora (factura recién creada)
    const estadoLine = document.getElementById('ticketEstadoLine');
    if (estadoLine) estadoLine.style.display = 'none';
    const onlineQr = document.getElementById('ticketOnlineQr');
    if (onlineQr) onlineQr.style.display = 'none';

    let moraLine = document.getElementById('ticketMoraLine');
    if (!moraLine) {
        moraLine = document.createElement('div');
        moraLine.id = 'ticketMoraLine';
        const totalsEl = document.querySelector('#ticket-print .ticket-totals');
        if (totalsEl && totalsEl.parentElement) totalsEl.parentElement.insertBefore(moraLine, totalsEl.nextSibling);
    }
    const schedule = getNextScheduledPayment(new Date());
    moraLine.style.display = 'block';
    moraLine.innerHTML = `
        <div style="border-top:1px dashed #000;margin-top:6px;padding-top:6px;font-size:10px;line-height:1.35;">
            <div><strong>📅 Próximo pago calendario:</strong> ${schedule.fechaProximoPago.toLocaleDateString('es-CR')}</div>
            <div><strong>⏳ Pago máximo (+1 día):</strong> ${schedule.fechaMaximaPago.toLocaleDateString('es-CR')}</div>
            <div style="margin-top:3px;">Si es compra a crédito, el pago debe efectuarse 1 día después de la fecha indicada como máximo. Si cancela después de esa fecha se aplicará % por monto en crédito (1.5% / 3.5% según tabla establecida).</div>
        </div>`;

    triggerTicketPrint();
}

// ==========================================
// MENSAJES WHATSAPP UNIFICADOS
// ==========================================
function getInvoiceDiscountTotal(invoice) {
    return (invoice?.items || []).reduce((sum, item) => {
        const discount = parseFloat(item.descuentoColones) || 0;
        return sum + discount;
    }, 0);
}

function getInvoicePaymentSummary(invoice) {
    const abonos = Array.isArray(invoice?.abonos) ? invoice.abonos : [];
    const totalAbonado = abonos.reduce((sum, a) => sum + (parseFloat(a.monto) || 0), 0);
    const totalFactura = parseFloat(invoice?.total) || 0;
    const saldoBase = Math.max(0, totalFactura - totalAbonado);
    const interest = calculateMoratoryInterest(saldoBase, invoice?.fecha);
    return { abonos, totalAbonado, totalFactura, saldoBase, interest, totalConInteres: interest.totalConInteres };
}

function buildWhatsAppMessage(invoice, type = 'invoice') {
    const clientName = invoice.clienteNombre || 'Cliente';
    const numero = invoice.numero || 'S/N';
    const dateObj = invoice.fecha?.toDate ? invoice.fecha.toDate() : new Date(invoice.fecha || Date.now());
    const fechaStr = dateObj.toLocaleDateString('es-CR');
    const summary = getInvoicePaymentSummary(invoice);
    const { abonos, totalAbonado, totalFactura, saldoBase, interest, totalConInteres } = summary;
    const descuentoTotal = getInvoiceDiscountTotal(invoice);

    let header = '';
    if (type === 'reminder') {
        header = `🌿 *Recordatorio de pago - EWE Esentia* 🌿\n\nHola ${clientName} 👋, te compartimos el resumen actualizado de tu factura:\n\n`;
    } else if (type === 'resend') {
        header = `🌿 *Factura EWE Esentia* 🌿\nHola ${clientName} 👋, te reenviamos el resumen de tu factura:\n\n`;
    } else {
        header = `🌿 *Factura EWE Esentia* 🌿\nHola ${clientName} 👋, aquí tienes tu factura:\n\n`;
    }

    let msg = header;
    msg += `📄 *Factura:* ${numero}\n📅 *Fecha:* ${fechaStr}\n`;
    if (invoice.requiereEnvio && invoice.clienteDireccion) {
        const dir = [invoice.clienteDireccion, invoice.clienteDistrito, invoice.clienteCanton, invoice.clienteProvincia].filter(Boolean).join(', ');
        msg += `📍 *Envío a:* ${dir}\n`;
    }
    msg += `\n━━━━━━━━━━━━━━━━━━\n*🛍️ Detalle de productos:*\n`;
    (invoice.items || []).forEach(item => {
        let desc = getItemDescription(item);
        if ((parseFloat(item.descuentoColones) || 0) > 0) desc += ` (desc. -₡${formatMoney(item.descuentoColones)})`;
        msg += `▪️ ${item.cantidad} x ${desc}\n   ₡${formatMoney((parseFloat(item.precioFinalUnitario) || 0) * (parseFloat(item.cantidad) || 0))}\n`;
    });
    msg += `━━━━━━━━━━━━━━━━━━\n`;
    if (descuentoTotal > 0) msg += `🏷️ *Descuento:* -₡${formatMoney(descuentoTotal)}\n`;
    msg += `Subtotal: ₡${formatMoney(invoice.subtotal || 0)}\n`;
    msg += `IVA (13%): ₡${formatMoney(invoice.impuesto || 0)}\n`;
    const shippingNet = parseFloat(invoice.transporte) || 0;
    const shippingDiscount = parseFloat(invoice.descuentoEnvio) || 0;
    if (shippingNet > 0) {
        msg += `🚚 Transporte: ₡${formatMoney(shippingNet + shippingDiscount)}\n`;
        if (shippingDiscount > 0) msg += `🏷️ Descuento de envío: -₡${formatMoney(shippingDiscount)}\n`;
        msg += `🚚 Transporte neto: ₡${formatMoney(shippingNet)}\n`;
    }
    msg += `\n💰 *TOTAL: ₡${formatMoney(totalFactura)}*\n`;

    // Solo se muestra el total abonado en recordatorios/reenvíos; se omite el listado de pagos.
    if ((type === 'reminder' || type === 'resend') && totalAbonado > 0) {
        msg += `💳 *Abonado:* ₡${formatMoney(totalAbonado)}\n`;
    }
    if (saldoBase > 0) {
        const progDateStr = interest.fechaProximoPago.toLocaleDateString('es-CR');
        const maxDateStr = interest.fechaMaximaPago.toLocaleDateString('es-CR');
        msg += `⚠️ *Saldo pendiente:* ₡${formatMoney(totalConInteres)}\n`;
        msg += `📅 *Fecha de pago (calendario):* ${progDateStr}\n`;
        msg += `⏳ *Fecha máxima de pago (+1 día):* ${maxDateStr}\n`;
        msg += `_El pago debe efectuarse máximo 1 día después de la fecha indicada. Después de esa fecha se aplica recargo sobre el saldo pendiente (1.5% / 3.5% según tabla establecida)._\n`;
        if (interest.porcentaje > 0) {
            msg += `\n⏰ *Detalle de recargo por atraso (${interest.diasAtrasoCalendario} días):*\n`;
            msg += `📌 Porcentaje aplicado: *${interest.porcentaje}%*\n`;
            msg += `💸 Recargo actual: *₡${formatMoney(interest.monto)}*\n`;
            msg += `💵 *Total a cancelar hoy: ₡${formatMoney(totalConInteres)}*\n`;
        }
    } else {
        msg += `\n✅ *Factura totalmente pagada.* ¡Gracias!\n`;
    }
    msg += `\n¡Gracias por tu preferencia! 🙏🌿\n`;
    msg += `\n💳 *SINPE Móvil:* 7295-2454\n*Titular: Wilber Calderón M.*\n*EWE Esentia*`;
    return { message: msg, interest };
}

function sendWhatsApp() {
    if (cart.length === 0) { alert('El carrito está vacío'); return; }
    let phone = currentClient && currentClient.telefono ? normalizePhone(currentClient.telefono) : '';
    if (!phone) {
        phone = prompt("Ingrese el número de WhatsApp:");
        if (!phone) return;
        phone = normalizePhone(phone);
    }
    const shipWA = getShippingTotals();
    const invoice = {
        numero: document.getElementById('invoiceNumber').textContent,
        fecha: new Date(),
        clienteNombre: currentClient ? currentClient.nombre : 'Cliente',
        clienteTelefono: currentClient?.telefono || '',
        requiereEnvio: requiresShipping,
        clienteDireccion: requiresShipping && currentClient ? currentClient.direccion : '',
        clienteDistrito: requiresShipping && currentClient ? currentClient.distrito : '',
        clienteCanton: requiresShipping && currentClient ? currentClient.canton : '',
        clienteProvincia: requiresShipping && currentClient ? currentClient.provincia : '',
        items: cart,
        subtotal: currentSubtotal, impuesto: currentIva,
        transporte: shipWA.net, descuentoEnvio: shipWA.discount,
        total: currentTotal, abonos: []
    };
    const { message } = buildWhatsAppMessage(invoice, 'invoice');
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank');
}

// ==========================================
// MÓDULO: ÓRDENES DE COMPRA
// ==========================================
function initPurchaseModule() {
    const navBtn = document.querySelector('.nav-btn');
    const navContainer = navBtn ? navBtn.parentElement : null;
    if (navContainer && !document.getElementById('navPurchaseBtn')) {
        const btn = document.createElement('button');
        btn.id = 'navPurchaseBtn';
        btn.className = 'nav-btn';
        btn.style.cssText = 'background:#6d28d9;color:#fff;';
        btn.textContent = '📋 Órdenes';
        btn.onclick = (e) => switchView('purchase', e);
        navContainer.appendChild(btn);
    }
    if (navContainer && !document.getElementById('navConsentimientosBtn')) {
        const consentBtn = document.createElement('a');
        consentBtn.id = 'navConsentimientosBtn';
        consentBtn.href = 'consentimientos.html';
        consentBtn.className = 'nav-btn';
        consentBtn.style.cssText = 'background:#b45309;color:#fff;text-decoration:none;display:inline-flex;align-items:center;';
        consentBtn.textContent = '📋 Consentimientos';
        navContainer.appendChild(consentBtn);
    }
    if (document.getElementById('view-purchase')) return;
    const view = document.createElement('div');
    view.id = 'view-purchase';
    view.style.cssText = 'display:none;padding:15px;max-width:1100px;margin:0 auto;';
    view.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
            <h2 style="margin:0;color:var(--primary,#2e7d32);">📋 Órdenes de Compra</h2>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-success" onclick="generatePOFromWeek()">📅 Generar de pedidos de la semana</button>
                <button class="btn" onclick="newPurchaseOrder()">➕ Nueva orden</button>
            </div>
        </div>
        <div id="poEditor" style="display:none;background:#ffffff;border:1px solid var(--border,#dddddd);border-radius:10px;padding:14px;margin-bottom:15px;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin-bottom:12px;">
                <div><label style="font-size:0.75rem;color:var(--text-light,#888);">No. Orden</label><br><input id="poNumero" readonly style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;background:#f5f5f5;width:170px;"></div>
                <div><label style="font-size:0.75rem;color:var(--text-light,#888);">Proveedor *</label><br><input id="poProveedor" placeholder="Nombre del proveedor" style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:190px;"></div>
                <div style="flex:1;min-width:180px;"><label style="font-size:0.75rem;color:var(--text-light,#888);">Notas</label><br><input id="poNotas" placeholder="Notas de la compra" style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:100%;"></div>
                <div><label style="font-size:0.75rem;color:var(--text-light,#888);">Solicitado por</label><br><input id="poSolicitadoPor" value="M Elena Gutierrez S." style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:190px;"></div>
                <div><label style="font-size:0.75rem;color:var(--text-light,#888);">Autorizado por</label><br><input id="poAutorizadoPor" value="Wilber Calderon M." style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:190px;"></div>
                <div id="poEstadoBadge" style="font-weight:700;"></div>
            </div>
            <div style="display:grid;grid-template-columns:2fr 60px 90px 95px 95px 40px;gap:8px;font-size:0.75rem;color:var(--text-light,#888);padding:0 4px;">
                <div>Producto</div><div>Cant.</div><div>Unidad</div><div>Contenido/unid.</div><div>Costo unit. ₡</div><div></div>
            </div>
            <div id="poLines"></div>
            <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;align-items:center;">
                <input id="poQuickSearch" list="poProductDatalist" placeholder="🔍 Buscar producto..." style="flex:1;min-width:220px;padding:8px;border:1px solid var(--border,#ccc);border-radius:6px;">
                <datalist id="poProductDatalist"></datalist>
                <button class="btn btn-sm" onclick="addPOLineFromSearch()">➕ Agregar</button>
                <button class="btn btn-sm" onclick="addPOLine()">➕ Línea vacía</button>
            </div>
            <div id="poTotals" style="text-align:right;font-weight:700;margin:12px 0;font-size:1.05rem;"></div>
            <div id="poActions" style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn" onclick="savePurchaseOrder('borrador')">💾 Guardar borrador</button>
                <button class="btn btn-success" onclick="savePurchaseOrder('aprobada')">✅ Aprobar compra y actualizar inventario</button>
                <button class="btn" onclick="printPurchaseOrder()">🖨️ Imprimir orden</button>
                <button class="btn" onclick="closePOEditor()">Cerrar</button>
            </div>
            <div id="poApprovedMsg" style="display:none;color:var(--success);font-weight:600;margin-top:8px;">✅ Orden aprobada: el inventario ya fue actualizado. Vista de solo lectura.</div>
        </div>
        <div id="poList"></div>`;
    const receivablesView = document.getElementById('view-receivables');
    if (receivablesView && receivablesView.parentElement) receivablesView.parentElement.appendChild(view);
    else document.body.appendChild(view);
    refreshPODatalist();
}

function generatePONumber() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `OC-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function newPurchaseOrder() {
    currentPO = null; poLines = [];
    document.getElementById('poNumero').value = generatePONumber();
    document.getElementById('poProveedor').value = '';
    document.getElementById('poNotas').value = '';
    document.getElementById('poSolicitadoPor').value = 'M Elena Gutierrez S.';
    document.getElementById('poAutorizadoPor').value = 'Wilber Calderon M.';
    ['poProveedor', 'poNotas', 'poSolicitadoPor', 'poAutorizadoPor'].forEach(fid => { document.getElementById(fid).disabled = false; });
    document.getElementById('poEstadoBadge').textContent = '🟣 Borrador';
    document.getElementById('poEditor').style.display = 'block';
    document.getElementById('poApprovedMsg').style.display = 'none';
    document.getElementById('poActions').style.display = 'flex';
    renderPOLines();
    document.getElementById('poEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closePOEditor() { document.getElementById('poEditor').style.display = 'none'; }

function getClientRuta(clientId) {
    const c = allClients.find(x => x.id === clientId);
    return (c && c.ruta) ? c.ruta : 'Sin ruta';
}

// ==========================================
// EXPORTAR TICKET COMO IMAGEN (PNG / JPG)
// ==========================================
async function generateTicketImageBlob(mimeType = 'image/png', quality = 0.92) {
    const ticketEl = document.getElementById('ticket-print');
    if (!ticketEl) throw new Error('No se encontró el contenedor #ticket-print');

    const width = 420;
    const padding = 24;
    const lineHeight = 20;

    // Extraer líneas de texto visibles del ticket
    const lines = [];
    const headerTitle = ticketEl.querySelector('.ticket-header h2')?.textContent?.trim() || 'EWE ESENTIA';
    lines.push({ text: headerTitle, align: 'center', bold: true, size: 20 });

    const headerSubs = Array.from(ticketEl.querySelectorAll('.ticket-header > div'))
        .map(el => el.innerText.trim())
        .filter(Boolean);
    headerSubs.forEach(t => lines.push({ text: t, align: 'center', bold: false, size: 13 }));
    lines.push({ divider: true });

    const infoLines = Array.from(ticketEl.querySelectorAll('.ticket-info > div'))
        .filter(el => el.style.display !== 'none' && el.innerText.trim() !== '')
        .map(el => el.innerText.trim());
    infoLines.forEach(t => lines.push({ text: t, align: 'left', bold: false, size: 13 }));
    lines.push({ divider: true });

    const itemRows = Array.from(ticketEl.querySelectorAll('#ticketItems .ticket-item'));
    itemRows.forEach(row => {
        const left = row.children[0]?.innerText?.trim() || '';
        const right = row.children[1]?.innerText?.trim() || '';
        lines.push({ text: left, rightText: right, align: 'split', bold: false, size: 13 });
    });
    lines.push({ divider: true });

    const totalRows = Array.from(ticketEl.querySelectorAll('#ticket-print .ticket-total-line'))
        .filter(el => el.style.display !== 'none');
    totalRows.forEach(row => {
        const isFinal = row.classList.contains('final');
        const left = row.children[0]?.innerText?.trim() || '';
        const right = row.children[1]?.innerText?.trim() || '';
        lines.push({ text: left, rightText: right, align: 'split', bold: isFinal, size: isFinal ? 16 : 13 });
    });

    const extraMoraText = document.getElementById('ticketMoraLine')?.style.display !== 'none'
        ? (document.getElementById('ticketMoraLine')?.innerText || '').trim()
        : '';
    if (extraMoraText) {
        lines.push({ divider: true });
        extraMoraText.split('\n').map(s => s.trim()).filter(Boolean).forEach(t => {
            lines.push({ text: t, align: 'left', bold: false, size: 12 });
        });
    }

    const footerLines = Array.from(ticketEl.querySelectorAll('.ticket-footer > div'))
        .map(el => el.innerText.trim())
        .filter(Boolean);
    if (footerLines.length) {
        lines.push({ divider: true });
        footerLines.forEach(t => lines.push({ text: t, align: 'center', bold: false, size: 13 }));
    }

    // Calcular alto dinámico con ajuste de palabras
    const tempCanvas = document.createElement('canvas');
    const tempCtx = tempCanvas.getContext('2d');
    const maxTextWidth = width - padding * 2;

    function wrapText(ctx, text, maxW, font) {
        ctx.font = font;
        const words = String(text || '').split(/\s+/).filter(Boolean);
        if (!words.length) return [''];
        const wrapped = [];
        let current = words[0];
        for (let i = 1; i < words.length; i++) {
            const test = current + ' ' + words[i];
            if (ctx.measureText(test).width <= maxW) {
                current = test;
            } else {
                wrapped.push(current);
                current = words[i];
            }
        }
        wrapped.push(current);
        return wrapped;
    }

    const renderedItems = [];
    let totalHeight = padding * 2;

    for (const item of lines) {
        if (item.divider) {
            renderedItems.push({ type: 'divider', h: 16 });
            totalHeight += 16;
            continue;
        }
        const font = `${item.bold ? 'bold ' : ''}${item.size}px "Courier New", monospace`;
        if (item.align === 'split') {
            const rightWidth = tempCtx.measureText(item.rightText || '').width + 12;
            const leftWrapped = wrapText(tempCtx, item.text, Math.max(120, maxTextWidth - rightWidth), font);
            const h = leftWrapped.length * lineHeight + 4;
            renderedItems.push({ type: 'split', leftLines: leftWrapped, rightText: item.rightText || '', font, h });
            totalHeight += h;
        } else {
            const wrapped = wrapText(tempCtx, item.text, maxTextWidth, font);
            const h = wrapped.length * lineHeight + 4;
            renderedItems.push({ type: 'text', textLines: wrapped, align: item.align, font, h });
            totalHeight += h;
        }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.ceil(totalHeight);
    const ctx = canvas.getContext('2d');

    // Fondo blanco (necesario especialmente para JPG)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    let y = padding;
    for (const r of renderedItems) {
        if (r.type === 'divider') {
            ctx.strokeStyle = '#333333';
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(padding, y + r.h / 2);
            ctx.lineTo(width - padding, y + r.h / 2);
            ctx.stroke();
            ctx.setLineDash([]);
            y += r.h;
            continue;
        }
        ctx.fillStyle = '#000000';
        ctx.font = r.font;
        ctx.textBaseline = 'top';

        if (r.type === 'split') {
            ctx.textAlign = 'left';
            r.leftLines.forEach((ln, idx) => {
                ctx.fillText(ln, padding, y + idx * lineHeight);
            });
            ctx.textAlign = 'right';
            ctx.fillText(r.rightText, width - padding, y);
            y += r.h;
        } else {
            ctx.textAlign = r.align || 'left';
            const x = r.align === 'center' ? width / 2 : padding;
            r.textLines.forEach((ln, idx) => {
                ctx.fillText(ln, x, y + idx * lineHeight);
            });
            y += r.h;
        }
    }

    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('No se pudo generar la imagen del ticket'));
        }, mimeType, quality);
    });
}

async function openTicketImageModal(format = 'image/png') {
    if (cart.length === 0 || !currentClient) {
        alert('Carrito vacío o cliente no seleccionado');
        return;
    }
    // Reutiliza la población de datos del ticket sin lanzar window.print()
    document.getElementById('ticketDate').textContent = new Date().toLocaleString('es-CR');
    document.getElementById('ticketInvoiceNum').textContent = document.getElementById('invoiceNumber').textContent;
    document.getElementById('ticketClientName').textContent = currentClient.nombre || 'Cliente Contado';
    document.getElementById('ticketClientId').textContent = currentClient.cedula || currentClient.id || 'N/A';
    const imagePhoneLine = document.getElementById('ticketPhoneLine');
    const imagePhone = document.getElementById('ticketPhone');
    if (currentClient.telefono && imagePhoneLine && imagePhone) {
        imagePhone.textContent = currentClient.telefono;
        imagePhoneLine.style.display = 'block';
    } else if (imagePhoneLine) imagePhoneLine.style.display = 'none';
    const imageAddressLine = document.getElementById('ticketAddressLine');
    const imageAddress = document.getElementById('ticketAddress');
    if (requiresShipping && currentClient.direccion && imageAddressLine && imageAddress) {
        imageAddress.textContent = [currentClient.direccion, currentClient.distrito, currentClient.canton, currentClient.provincia]
            .filter(Boolean).join(', ');
        imageAddressLine.style.display = 'block';
    } else if (imageAddressLine) imageAddressLine.style.display = 'none';
    document.getElementById('ticketItems').innerHTML = cart.map(buildTicketItemHTML).join('');
    document.getElementById('ticketSubtotal').textContent = `₡${formatMoney(currentSubtotal)}`;
    document.getElementById('ticketTax').textContent = `₡${formatMoney(currentIva)}`;
    document.getElementById('ticketProductsTotal').textContent = `₡${formatMoney(currentSubtotal + currentIva)}`;
    document.getElementById('ticketTotal').textContent = `₡${formatMoney(currentTotal)}`;
    const imageShip = getShippingTotals();
    setTicketShippingLines(imageShip.gross, imageShip.discount, imageShip.net);
    setTicketDiscountLine(cart.reduce((sum, item) => sum + (parseFloat(item.descuentoColones) || 0), 0));
    setTicketPaidLine(0, false);

    const ext = format === 'image/jpeg' ? 'jpg' : 'png';
    const blob = await generateTicketImageBlob(format, 0.92);
    const url = URL.createObjectURL(blob);
    const fileName = `ticket-${document.getElementById('invoiceNumber').textContent}.${ext}`;

    // Compartir directo en móvil si el navegador soporta archivos
    const file = new File([blob], fileName, { type: format });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
            await navigator.share({
                title: `Ticket ${fileName}`,
                files: [file]
            });
            URL.revokeObjectURL(url);
            return;
        } catch (err) {
            if (err.name === 'AbortError') {
                URL.revokeObjectURL(url);
                return;
            }
        }
    }

    // Respaldo: descarga directa o copiar en escritorio
    if (navigator.clipboard && window.ClipboardItem && format === 'image/png') {
        try {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            alert(`✅ Imagen PNG copiada al portapapeles (${fileName}). Ya puedes pegarla en WhatsApp.`);
        } catch (_) {
            // Si no permite portapapeles, descarga el archivo
        }
    }

    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function exportDetailTicketImage(format = 'image/png') {
    if (!currentDetailInvoice) {
        alert('No hay factura seleccionada');
        return;
    }

    const invoice = currentDetailInvoice;
    const dateObj = invoice.fecha?.toDate ? invoice.fecha.toDate() : new Date(invoice.fecha || Date.now());
    const items = invoice.items || [];
    const totalFactura = parseFloat(invoice.total) || 0;

    document.getElementById('ticketDate').textContent = dateObj.toLocaleString('es-CR');
    document.getElementById('ticketInvoiceNum').textContent = invoice.numero || 'S/N';
    document.getElementById('ticketClientName').textContent = invoice.clienteNombre || 'Cliente Contado';
    document.getElementById('ticketClientId').textContent = invoice.clienteCedula || invoice.clienteId || 'N/A';

    const phoneLine = document.getElementById('ticketPhoneLine');
    const phoneSpan = document.getElementById('ticketPhone');
    if (invoice.clienteTelefono && invoice.clienteTelefono !== 'N/A') {
        phoneSpan.textContent = invoice.clienteTelefono;
        phoneLine.style.display = 'block';
    } else {
        phoneLine.style.display = 'none';
    }

    const addressLine = document.getElementById('ticketAddressLine');
    const addressSpan = document.getElementById('ticketAddress');
    if (invoice.requiereEnvio && invoice.clienteDireccion) {
        addressSpan.textContent = [invoice.clienteDireccion, invoice.clienteDistrito, invoice.clienteCanton, invoice.clienteProvincia]
            .filter(Boolean)
            .join(', ');
        addressLine.style.display = 'block';
    } else {
        addressLine.style.display = 'none';
    }

    document.getElementById('ticketItems').innerHTML = items.map(buildTicketItemHTML).join('');

    document.getElementById('ticketSubtotal').textContent = `₡${formatMoney(invoice.subtotal || 0)}`;
    document.getElementById('ticketTax').textContent = `₡${formatMoney(invoice.impuesto || 0)}`;
    document.getElementById('ticketProductsTotal').textContent = `₡${formatMoney((invoice.subtotal || 0) + (invoice.impuesto || 0))}`;
    setTicketDiscountLine(cart.reduce((sum, item) => sum + (parseFloat(item.descuentoColones) || 0), 0));
    setTicketPaidLine(0, false);

    const shippingNet = parseFloat(invoice.transporte) || 0;
    const shippingDiscount = parseFloat(invoice.descuentoEnvio) || 0;
    // En Firestore transporte se guarda como neto; reconstruimos el bruto para mostrarlo correctamente.
    setTicketShippingLines(shippingNet + shippingDiscount, shippingDiscount, shippingNet);

    document.getElementById('ticketTotal').textContent = `₡${formatMoney(totalFactura)}`;
    setTicketDiscountLine(getInvoiceDiscountTotal(invoice));
    setTicketPaidLine(getInvoicePaymentSummary(invoice).totalAbonado, getInvoicePaymentSummary(invoice).totalAbonado > 0);

    const ext = format === 'image/jpeg' ? 'jpg' : 'png';
    const blob = await generateTicketImageBlob(format, 0.92);
    const url = URL.createObjectURL(blob);
    const fileName = `ticket-${invoice.numero || 'factura'}.${ext}`;
    const file = new File([blob], fileName, { type: format });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
            await navigator.share({ title: `Ticket ${fileName}`, files: [file] });
            URL.revokeObjectURL(url);
            return;
        } catch (err) {
            if (err.name === 'AbortError') {
                URL.revokeObjectURL(url);
                return;
            }
        }
    }

    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function generatePOFromWeek() {
    if (!allProducts.length) { alert('Los productos aún no están cargados.'); return; }
    const since = new Date(); since.setDate(since.getDate() - 7); since.setHours(0, 0, 0, 0);
    try {
        const snapshot = await db.collection('facturas').where('fecha', '>=', since).get();
        const demand = new Map();
        snapshot.forEach(doc => {
            const f = doc.data();
            (f.items || []).forEach(item => {
                const key = String(item.id);
                if (!demand.has(key)) demand.set(key, { id: key, nombre: item.nombre || 'Producto', total: 0, detalle: [] });
                const d = demand.get(key);
                const qty = parseInt(item.cantidad) || 0;
                d.total += qty;
                const ruta = getClientRuta(f.clienteId);
                d.detalle.push(`${f.clienteNombre || 'Cliente'} · ${ruta}: ${qty}`);
            });
        });
        const lines = [];
        for (const d of demand.values()) {
            const product = allProducts.find(p => String(p.id) === d.id);
            const stock = product ? getStockForProduct(product) : null;
            const stockQty = stock ? (stock.cantidad || 0) : 0;
            const sugerido = d.total - stockQty;
            if (sugerido <= 0) continue;
            lines.push({
                productId: d.id, nombre: d.nombre, cantidad: sugerido,
                costoUnitario: stock ? (stock.costoUnitario || 0) : 0,
                detalle: `📦 Demanda semanal: ${d.total} | Stock: ${stockQty} | Pedidos: ${d.detalle.join(' | ')}`
            });
        }
        if (lines.length === 0) { alert('✅ No hay faltantes: el stock cubre todos los pedidos de la última semana.'); return; }
        newPurchaseOrder();
        poLines = lines;
        renderPOLines();
        alert(`📋 Orden sugerida generada con ${lines.length} producto(s) faltante(s).`);
    } catch (error) {
        console.error('Error generando orden de compra:', error);
        alert('Error al generar la orden: ' + error.message);
    }
}

function renderPOLines() {
    const container = document.getElementById('poLines');
    if (!container) return;
    const readOnly = currentPO && currentPO.estado === 'aprobada';
    const dis = readOnly ? 'disabled' : '';
    if (!poLines.length) {
        container.innerHTML = '<div style="color:var(--text-light,#999);padding:10px 4px;">Sin productos.</div>';
    } else {
        container.innerHTML = poLines.map((l, i) => `
            <div style="display:grid;grid-template-columns:2fr 60px 90px 95px 95px 40px;gap:8px;align-items:center;margin-bottom:4px;">
                <select onchange="updatePOLine(${i},'productId',this.value)" ${dis} style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;">
                    <option value="">— Seleccionar —</option>
                    ${allProducts.map(p => `<option value="${p.id}" ${String(p.id) === String(l.productId) ? 'selected' : ''}>${buildProductDescription(p.nombre, p.nombreOriginal)}</option>`).join('')}
                </select>
                <input type="number" min="1" value="${l.cantidad}" onchange="updatePOLine(${i},'cantidad',this.value)" ${dis} style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:100%;">
                <select onchange="updatePOLine(${i},'unidadBase',this.value)" ${dis} style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;">
                    <option value="unidad" ${(l.unidadBase || 'unidad') === 'unidad' ? 'selected' : ''}>unidad</option>
                    <option value="ml" ${l.unidadBase === 'ml' ? 'selected' : ''}>ml</option>
                </select>
                <input type="number" min="0" step="0.01" value="${l.contenidoPorUnidad || 0}" onchange="updatePOLine(${i},'contenidoPorUnidad',this.value)" ${dis} style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:100%;" title="Ejemplo: 120 ml por unidad comprada">
                <input type="number" min="0" step="0.01" value="${l.costoUnitario}" onchange="updatePOLine(${i},'costoUnitario',this.value)" ${dis} style="padding:6px;border:1px solid var(--border,#ccc);border-radius:6px;width:100%;">
                <button class="btn btn-sm" onclick="removePOLine(${i})" ${dis} style="color:var(--danger);">&times;</button>
                ${l.detalle ? `<div style="grid-column:1/-1;font-size:0.72rem;color:var(--text-light,#888);padding:0 4px 8px;">${l.detalle}</div>` : ''}
            </div>`).join('');
    }
    recalcPOTotals();
}

function addPOLine() { poLines.push({ productId: '', nombre: '', cantidad: 1, unidadBase: 'unidad', contenidoPorUnidad: 0, costoUnitario: 0, detalle: '' }); renderPOLines(); }

function refreshPODatalist() {
    const datalist = document.getElementById('poProductDatalist');
    if (!datalist) return;
    datalist.innerHTML = allProducts.map(p => `<option value="${p.nombre}" data-id="${p.id}"></option>`).join('');
}

function addPOLineFromSearch() {
    const input = document.getElementById('poQuickSearch');
    const q = (input?.value || '').trim().toLowerCase();
    if (!q) { alert('Escriba el nombre o ID del producto'); return; }
    const product = allProducts.find(p => p.nombre.toLowerCase() === q || p.nombre.toLowerCase().includes(q) || String(p.id).toLowerCase() === q || String(p.id).toLowerCase().includes(q));
    if (!product) { alert(`❌ Producto no encontrado: "${q}"`); return; }
    const already = poLines.findIndex(l => String(l.productId) === String(product.id));
    if (already !== -1) { poLines[already].cantidad = (parseInt(poLines[already].cantidad) || 0) + 1; }
    else {
        const stock = getStockForProduct(product);
        poLines.push({
            productId: product.id, nombre: product.nombre,
            nombreOriginal: product.nombreOriginal || product.nombre,
            descripcion: buildProductDescription(product.nombre, product.nombreOriginal),
            cantidad: 1,
            unidadBase: parseMilliliters(product.nombre) > 0 ? 'ml' : 'unidad',
            contenidoPorUnidad: parseMilliliters(product.nombre),
            costoUnitario: stock ? (stock.costoUnitario || 0) : (product.precioBase || 0),
            detalle: stock ? `Stock actual: ${stock.cantidad}` : ''
        });
    }
    if (input) input.value = '';
    renderPOLines();
}

function printPurchaseOrderData(o) {
    if (!o) return;
    const lineas = o.lineas || [];
    const fecha = o.fecha?.toDate ? o.fecha.toDate().toLocaleString('es-CR') : (o.ultimaActualizacion ? new Date(o.ultimaActualizacion).toLocaleString('es-CR') : new Date().toLocaleString('es-CR'));
    const estadoTxt = o.estado === 'aprobada' ? 'APROBADA' : 'BORRADOR';
    const solicitadoPor = o.solicitadoPor || 'M Elena Gutierrez S.';
    const autorizadoPor = o.autorizadoPor || 'Wilber Calderon M.';
    const rows = lineas.map((l, i) => `
        <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td>${getPOLineDescription(l)}<br><small style="color:#666;">ID: ${l.productId || '-'}</small></td>
            <td style="text-align:center;">${l.cantidad}</td>
            <td style="text-align:right;">₡${formatMoney(l.costoUnitario || 0)}</td>
            <td style="text-align:right;">₡${formatMoney((l.cantidad || 0) * (l.costoUnitario || 0))}</td>
        </tr>`).join('');
    const win = window.open('', '_blank');
    if (!win) { alert('Permita las ventanas emergentes para imprimir'); return; }
    win.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Orden de Compra ${o.numero || ''}</title>
        <style>body{font-family:Arial,sans-serif;margin:24px;color:#222;}h1{font-size:20px;margin:0 0 4px;color:#2e7d32;}.sub{color:#666;font-size:12px;margin-bottom:16px;}.info{display:flex;gap:24px;flex-wrap:wrap;margin-bottom:14px;font-size:13px;}.info div{min-width:150px;}.label{color:#888;font-size:11px;text-transform:uppercase;}table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px;}th,td{border:1px solid #ccc;padding:7px 8px;}th{background:#f0f0f0;}.total-row td{font-weight:bold;font-size:15px;background:#fafafa;}.firma{display:flex;justify-content:space-between;margin-top:70px;gap:30px;}.firma div{flex:1;text-align:center;border-top:1px solid #333;padding-top:6px;font-size:12px;color:#555;}.estado{display:inline-block;padding:3px 10px;border-radius:10px;font-size:11px;font-weight:bold;background:${o.estado === 'aprobada' ? '#e6f4ea' : '#f3e8ff'};color:${o.estado === 'aprobada' ? '#1e7e34' : '#6d28d9'};}@media print{body{margin:10mm;}}</style>
        </head><body>
        <h1>📋 ORDEN DE COMPRA</h1>
        <div class="sub">EWE Esentia · Documento generado desde el sistema</div>
        <div class="info">
            <div><div class="label">No. Orden</div><strong>${o.numero || 'S/N'}</strong></div>
            <div><div class="label">Fecha</div>${fecha}</div>
            <div><div class="label">Proveedor</div>${o.proveedor || '-'}</div>
            <div><div class="label">Estado</div><span class="estado">${estadoTxt}</span></div>
        </div>
        ${o.notas ? `<div style="font-size:12px;margin-bottom:8px;"><span class="label">Notas:</span> ${o.notas}</div>` : ''}
        <table><thead><tr><th>#</th><th style="text-align:left;">Producto</th><th>Cant.</th><th style="text-align:right;">Costo unit.</th><th style="text-align:right;">Subtotal</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" style="text-align:center;color:#888;">Sin productos</td></tr>'}
        <tr class="total-row"><td colspan="4" style="text-align:right;">TOTAL ORDEN</td><td style="text-align:right;">₡${formatMoney(o.total || 0)}</td></tr>
        </tbody></table>
        <div class="firma">
            <div>Solicitado por<br><strong>${solicitadoPor}</strong></div>
            <div>Autorizado por<br><strong>${autorizadoPor}</strong></div>
            <div>Recibido conforme</div>
        </div>
        <script>window.onload = function() { window.print(); }<\/script>
        </body></html>`);
    win.document.close();
}

function printPurchaseOrder() {
    const lineasValidas = poLines.filter(l => l.productId && (parseInt(l.cantidad) || 0) > 0);
    if (!lineasValidas.length) { alert('No hay productos para imprimir'); return; }
    printPurchaseOrderData({
        numero: document.getElementById('poNumero')?.value || generatePONumber(),
        proveedor: document.getElementById('poProveedor')?.value || '',
        notas: document.getElementById('poNotas')?.value || '',
        solicitadoPor: document.getElementById('poSolicitadoPor')?.value.trim() || 'M Elena Gutierrez S.',
        autorizadoPor: document.getElementById('poAutorizadoPor')?.value.trim() || 'Wilber Calderon M.',
        estado: currentPO?.estado || 'borrador',
        lineas: lineasValidas,
        total: recalcPOTotals(),
        ultimaActualizacion: new Date().toISOString()
    });
}

function printPurchaseOrderById(id) {
    const o = purchaseOrders.find(x => x.id === id);
    if (!o) { alert('Orden no encontrada'); return; }
    printPurchaseOrderData(o);
}

function updatePOLine(index, field, value) {
    const line = poLines[index]; if (!line) return;
    if (field === 'productId') {
        const product = allProducts.find(p => String(p.id) === String(value));
        line.productId = value;
        line.nombre = product ? product.nombre : '';
        line.nombreOriginal = product ? (product.nombreOriginal || product.nombre) : '';
        line.descripcion = product ? buildProductDescription(product.nombre, product.nombreOriginal) : '';
        if (product) {
            const stock = getStockForProduct(product);
            line.costoUnitario = stock ? (stock.costoUnitario || 0) : (product.precioBase || 0);
            line.contenidoPorUnidad = parseMilliliters(product.nombre);
            line.unidadBase = line.contenidoPorUnidad > 0 ? 'ml' : 'unidad';
        }
    } else if (field === 'cantidad') { line.cantidad = Math.max(1, parseInt(value) || 1); }
    else if (field === 'unidadBase') { line.unidadBase = value === 'ml' ? 'ml' : 'unidad'; }
    else if (field === 'contenidoPorUnidad') { line.contenidoPorUnidad = Math.max(0, parseFloat(value) || 0); if (line.contenidoPorUnidad > 0) line.unidadBase = 'ml'; }
    else if (field === 'costoUnitario') { line.costoUnitario = Math.max(0, parseFloat(value) || 0); }
    renderPOLines();
}

function removePOLine(index) { poLines.splice(index, 1); renderPOLines(); }

function recalcPOTotals() {
    const total = poLines.reduce((sum, l) => sum + ((parseInt(l.cantidad) || 0) * (parseFloat(l.costoUnitario) || 0)), 0);
    const el = document.getElementById('poTotals');
    if (el) el.innerHTML = `TOTAL ORDEN: <span style="color:var(--primary,#2e7d32);">₡${formatMoney(total)}</span>`;
    return total;
}

async function savePurchaseOrder(estado) {
    const proveedor = document.getElementById('poProveedor').value.trim();
    if (!proveedor) { alert('Ingrese el proveedor'); return; }
    const lineasValidas = poLines.filter(l => l.productId && (parseInt(l.cantidad) || 0) > 0);
    if (!lineasValidas.length) { alert('Agregue al menos un producto con cantidad válida'); return; }
    const numero = document.getElementById('poNumero').value || generatePONumber();
    const total = recalcPOTotals();
    const lineas = lineasValidas.map(l => ({
        productId: String(l.productId),
        nombre: l.nombre || (allProducts.find(p => String(p.id) === String(l.productId))?.nombre || ''),
        nombreOriginal: l.nombreOriginal || (allProducts.find(p => String(p.id) === String(l.productId))?.nombreOriginal || ''),
        descripcion: getPOLineDescription(l),
        cantidad: parseInt(l.cantidad) || 0,
        unidadBase: l.unidadBase === 'ml' ? 'ml' : 'unidad',
        contenidoPorUnidad: Math.max(0, parseFloat(l.contenidoPorUnidad) || 0),
        cantidadBase: l.unidadBase === 'ml' ? ((parseInt(l.cantidad) || 0) * (parseFloat(l.contenidoPorUnidad) || 0)) : (parseInt(l.cantidad) || 0),
        costoUnitario: parseFloat(l.costoUnitario) || 0,
        subtotal: (parseInt(l.cantidad) || 0) * (parseFloat(l.costoUnitario) || 0),
        detalle: l.detalle || ''
    }));
    
    try {
        if (estado === 'aprobada') {
            if (!confirm(`✅ ¿Aprobar la orden ${numero} por ₡${formatMoney(total)}?\n\nSe sumará al inventario cada producto de la orden.`)) return;
            
            await db.runTransaction(async (transaction) => {
                // ✅ PASO 1: Realizar TODAS las lecturas primero
                const stockReads = [];
                for (const l of lineas) {
                    const product = allProducts.find(p => String(p.id) === String(l.productId));
                    const stockId = product ? getStockDocId(product) : normalizeString(l.nombre);
                    const stockRef = db.collection('stock').doc(stockId);
                    const stockDoc = await transaction.get(stockRef);
                    
                    stockReads.push({
                        l,
                        product,
                        stockId,
                        stockRef,
                        stockDoc
                    });
                }
                
                // ✅ PASO 2: Realizar TODAS las escrituras después
                const today = new Date().toISOString().split('T')[0];
                for (const read of stockReads) {
                    const { l, product, stockId, stockRef, stockDoc } = read;
                    
                    let currentStock = 0, stockData = {};
                    if (stockDoc.exists) { 
                        currentStock = stockDoc.data().cantidad || 0;
                        stockData = stockDoc.data(); 
                    } else { 
                        stockData = { 
                            id: stockId, 
                            nombre: l.nombre, 
                            categoria: product ? product.categoria : 'General', 
                            precioVenta: product ? product.precioBase : 0, 
                            ultimaCompra: '-' 
                        }; 
                    }
                    
                    const incomingBase = l.unidadBase === 'ml' ? l.cantidadBase : l.cantidad;
                    const incomingCost = l.cantidad * l.costoUnitario;
                    const existingBase = l.unidadBase === 'ml' ? getStockBaseQuantity(stockData) : currentStock;
                    const existingCost = l.unidadBase === 'ml'
                        ? (parseFloat(stockData.costoTotalDisponible) || (existingBase * (parseFloat(stockData.costoPorUnidadBase) || 0)))
                        : 0;
                    const totalBase = existingBase + incomingBase;
                    const totalCost = existingCost + incomingCost;
                    const isMl = l.unidadBase === 'ml';
                    transaction.set(stockRef, {
                        ...stockData, 
                        id: stockId, 
                        nombre: stockData.nombre || l.nombre, 
                        cantidad: isMl ? totalBase : currentStock + l.cantidad,
                        ...(isMl ? {
                            cantidadBase: totalBase,
                            unidadBase: 'ml',
                            tipoInventario: 'materia_prima',
                            contenidoPorUnidad: l.contenidoPorUnidad,
                            costoTotalDisponible: totalCost,
                            costoPorUnidadBase: totalBase > 0 ? totalCost / totalBase : 0
                        } : {}),
                        costoUnitario: l.costoUnitario > 0 ? l.costoUnitario : (stockData.costoUnitario || 0), 
                        ultimaActualizacion: new Date().toISOString(), 
                        ultimaCompra: today 
                    }, { merge: true });
                    
                    const movementRef = db.collection('stock_movements').doc();
                    transaction.set(movementRef, {
                        productId: l.productId, 
                        productName: l.nombre, 
                        type: 'entrada', 
                        quantity: isMl ? l.cantidadBase : l.cantidad,
                        unidad: isMl ? 'ml' : 'unidad',
                        cantidadCompra: l.cantidad,
                        contenidoPorUnidad: l.contenidoPorUnidad || 0,
                        reference: numero, 
                        notes: `Compra aprobada - Proveedor: ${proveedor}`,
                        costoUnitario: l.costoUnitario,
                        fecha: firebase.firestore.FieldValue.serverTimestamp(), 
                        fechaLocal: new Date().toISOString()
                    });
                }
            });
        }
        
        const data = {
            numero, 
            proveedor,
            notas: document.getElementById('poNotas').value.trim(),
            solicitadoPor: document.getElementById('poSolicitadoPor')?.value.trim() || 'M Elena Gutierrez S.',
            autorizadoPor: document.getElementById('poAutorizadoPor')?.value.trim() || 'Wilber Calderon M.',
            lineas, 
            total, 
            estado,
            fecha: firebase.firestore.FieldValue.serverTimestamp(),
            ultimaActualizacion: new Date().toISOString()
        };
        
        if (currentPO && currentPO.id) 
            await db.collection('ordenes_compra').doc(currentPO.id).update(data);
        else { 
            const ref = await db.collection('ordenes_compra').add(data); 
            currentPO = { id: ref.id }; 
        }
        
        if (estado === 'aprobada') {
            await loadStock(); 
            checkLowStockAlerts();
            if (document.getElementById('view-inventory')?.style.display !== 'none') 
                renderInventoryTable(currentInventoryFilter, document.getElementById('inventorySearch')?.value || '');
            alert('✅ Compra aprobada e inventario actualizado');
        } else { 
            alert('💾 Orden guardada como borrador'); 
        }
        
        await loadPurchaseOrders();
        if (estado === 'aprobada') editPurchaseOrder(currentPO.id, true);
    } catch (error) {
        console.error('Error guardando orden de compra:', error);
        alert('Error: ' + error.message);
    }
}

async function loadPurchaseOrders() {
    const container = document.getElementById('poList');
    if (!container) return;
    container.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-light);">Cargando órdenes...</div>';
    try {
        const snapshot = await db.collection('ordenes_compra').orderBy('fecha', 'desc').limit(60).get();
        purchaseOrders = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        renderPurchaseOrdersList();
    } catch (error) {
        console.error('Error cargando órdenes de compra:', error);
        container.innerHTML = '<div style="text-align:center;padding:30px;color:var(--danger);">Error al cargar las órdenes.</div>';
    }
}

function renderPurchaseOrdersList() {
    const container = document.getElementById('poList');
    if (!container) return;
    if (!purchaseOrders.length) {
        container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-light);">No hay órdenes de compra registradas.</div>';
        return;
    }
    container.innerHTML = purchaseOrders.map(o => {
        const fecha = o.fecha?.toDate ? o.fecha.toDate().toLocaleString('es-CR') : (o.ultimaActualizacion ? new Date(o.ultimaActualizacion).toLocaleString('es-CR') : '-');
        const aprobada = o.estado === 'aprobada';
        return `
        <div style="background:#fff;border:1px solid var(--border,#ddd);border-radius:10px;padding:12px 14px;margin-bottom:10px;box-shadow:0 1px 4px rgba(0,0,0,0.05);">
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:center;">
                <div>
                    <div style="font-weight:700;">${o.numero || 'S/N'} ${aprobada ? '<span style="color:var(--success);">✅ Aprobada</span>' : '<span style="color:#6d28d9;">🟣 Borrador</span>'}</div>
                    <div style="font-size:0.8rem;color:var(--text-light);">Proveedor: ${o.proveedor || '-'} · ${fecha}</div>
                    <div style="font-size:0.78rem;color:var(--text-light);">${(o.lineas || []).length} producto(s)</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    <div style="font-weight:700;font-size:1.05rem;color:var(--primary,#2e7d32);">₡${formatMoney(o.total || 0)}</div>
                    <button class="btn btn-sm" onclick="editPurchaseOrder('${o.id}')">✏️ Editar</button>
                    <button class="btn btn-sm" onclick="printPurchaseOrderById('${o.id}')">🖨️</button>
                    ${!aprobada ? `<button class="btn btn-success btn-sm" onclick="quickApprovePO('${o.id}')">✅ Aprobar</button>` : ''}
                    <button class="btn btn-sm" style="color:var(--danger);" onclick="deletePurchaseOrder('${o.id}')">🗑️</button>
                </div>
            </div>
        </div>`;
    }).join('');
}

async function editPurchaseOrder(id, silent = false) {
    try {
        const doc = await db.collection('ordenes_compra').doc(id).get();
        if (!doc.exists) { alert('Orden no encontrada'); return; }
        currentPO = { id: doc.id, ...doc.data() };
        poLines = (currentPO.lineas || []).map(l => ({ ...l }));
        document.getElementById('poNumero').value = currentPO.numero || '';
        document.getElementById('poProveedor').value = currentPO.proveedor || '';
        document.getElementById('poNotas').value = currentPO.notas || '';
        document.getElementById('poSolicitadoPor').value = currentPO.solicitadoPor || 'M Elena Gutierrez S.';
        document.getElementById('poAutorizadoPor').value = currentPO.autorizadoPor || 'Wilber Calderon M.';
        document.getElementById('poEstadoBadge').innerHTML = currentPO.estado === 'aprobada' ? '<span style="color:var(--success);">✅ Aprobada</span>' : '<span style="color:#6d28d9;">🟣 Borrador</span>';
        document.getElementById('poEditor').style.display = 'block';
        const readOnly = currentPO.estado === 'aprobada';
        document.getElementById('poActions').style.display = readOnly ? 'none' : 'flex';
        document.getElementById('poApprovedMsg').style.display = readOnly ? 'block' : 'none';
        ['poProveedor', 'poNotas', 'poSolicitadoPor', 'poAutorizadoPor'].forEach(fid => { document.getElementById(fid).disabled = readOnly; });
        renderPOLines();
        if (!silent) document.getElementById('poEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
        console.error('Error cargando orden:', error);
        alert('Error al cargar la orden.');
    }
}

async function quickApprovePO(id) {
    await editPurchaseOrder(id, true);
    if (currentPO && currentPO.estado !== 'aprobada') savePurchaseOrder('aprobada');
}

async function deletePurchaseOrder(id) {
    const o = purchaseOrders.find(x => x.id === id);
    if (!confirm(`¿Eliminar la orden ${o?.numero || id}?${o?.estado === 'aprobada' ? '\n\n⚠️ Esta orden ya fue aprobada: el inventario NO se revertirá.' : ''}`)) return;
    try {
        await db.collection('ordenes_compra').doc(id).delete();
        if (currentPO && currentPO.id === id) closePOEditor();
        await loadPurchaseOrders();
    } catch (error) {
        console.error('Error eliminando orden:', error);
        alert('Error al eliminar la orden.');
    }
}

// Cerrar resultados de clientes al hacer clic fuera
document.addEventListener('click', function (e) {
    if (!e.target.closest('.search-box') && !e.target.closest('.modal-overlay')) {
        const results = document.getElementById('clientResults');
        if (results) results.style.display = 'none';
    }
});
